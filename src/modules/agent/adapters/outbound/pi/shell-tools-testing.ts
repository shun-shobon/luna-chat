import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test } from "vitest";
import { z } from "zod";

import { waitFor } from "../../../../../shared/testing/wait-for";
import type {
	AgentInputMessage,
	AgentTool,
	AgentToolResult,
} from "../../../ports/outbound/agent-session-port";
import { createShellTools } from "./shell-tools";
import type { ShellTools, ShellToolsOptions } from "./shell-tools";

export const HEADER_PATTERN = /^Chunk ID: [0-9a-f]{6}\nWall time: \d+\.\d{4} seconds\n/u;

const startedSchema = z.object({ id: z.string(), output_path: z.string() });
const exitSchema = z.object({
	id: z.string(),
	command: z.string(),
	reason: z.enum(["exited", "timed_out"]),
	exit_code: z.number(),
	started_at: z.string(),
	ended_at: z.string(),
	output_path: z.string(),
	output_tail: z.string(),
});

type ExecuteTool = (
	argumentsValue: unknown,
	signal?: AbortSignal,
	tools?: ShellTools,
) => Promise<AgentToolResult>;

// SIGTERM を無視するプロセスを片付けるテストは、この猶予を実際に待つ。
export const TERMINATE_GRACE_MS = 1_000;

async function createShellToolsHarness() {
	const workspace = await realpath(await mkdtemp(path.join(tmpdir(), "shell-tools-")));
	const scratchDir = path.join(workspace, "scratch");
	await mkdir(scratchDir);
	const exits: AgentInputMessage[] = [];
	// vi.fn の記録は、同時に走る別のテストの開始時に clearMocks で消える。
	let stops = 0;
	const createTools = (options: Partial<ShellToolsOptions> = {}): ShellTools =>
		createShellTools({
			cwd: workspace,
			env: process.env,
			scratchDir,
			background: {
				exited: (message) => exits.push(message),
				stopped: () => {
					stops += 1;
				},
			},
			terminateGraceMs: TERMINATE_GRACE_MS,
			...options,
		});
	const defaultTools = createTools();
	const dispose = async () => {
		await defaultTools.dispose();
		await rm(workspace, { recursive: true, force: true });
	};
	const executeWith =
		(name: string): ExecuteTool =>
		(argumentsValue, signal = new AbortController().signal, tools = defaultTools) =>
			tool(tools, name).execute(argumentsValue, signal);
	const execCommand = executeWith("exec_command");
	const stopBackground = executeWith("stop_background");

	const harness = {
		workspace,
		tools: defaultTools,
		exits,
		get stops() {
			return stops;
		},
		createTools,
		execCommand,
		writeStdin: executeWith("write_stdin"),
		stopBackground: (id: string) => stopBackground({ id }),
		startBackground: async (argumentsValue: Record<string, unknown>, tools?: ShellTools) => {
			const result = await execCommand(
				{ login: false, ...argumentsValue, run_in_background: true },
				undefined,
				tools,
			);
			expect(result.isError).toBe(false);
			return startedSchema.parse(JSON.parse(result.text));
		},
		nextExit: async () => {
			await waitFor(() => expect(exits).toHaveLength(1));
			const [message] = exits;
			expect(message?.kind).toBe("background_exit");
			return exitSchema.parse(JSON.parse(message?.text ?? ""));
		},
		// コマンドが作業ディレクトリの file へ書いた PID を待って読む。負荷が高いと、bash の出力が yield_time_ms に間に合わない。
		readPids: async (file: string): Promise<number[]> => {
			const text = await waitFor(async () => {
				const content = await readFile(path.join(workspace, file), "utf8").catch(() => "");
				expect(content).toMatch(/^\d+( \d+)*\n$/u);
				return content;
			});
			return text.trim().split(" ").map(Number);
		},
	};
	return { harness, dispose };
}

// 同時に走るテストが互いのプロセスや通知を見ないよう、作業ディレクトリとシェルツールをテストごとに持つ。
// oxlint-disable-next-line eslint/no-empty-pattern -- vitest は fixture の第1引数に分割代入を求める。
export const it = test.extend("shell", async ({}, { onCleanup }) => {
	const { harness, dispose } = await createShellToolsHarness();
	onCleanup(dispose);
	return harness;
});

function tool(tools: ShellTools, name: string): AgentTool {
	const found = tools.tools.find((candidate) => candidate.name === name);
	if (found == null) {
		throw new Error(`tool ${name} is missing`);
	}
	return found;
}

export function sessionIdOf(result: AgentToolResult): number {
	const match = /Process running with session ID (\d+)/u.exec(result.text);
	if (match?.[1] == null) {
		throw new Error(`session id is missing: ${result.text}`);
	}
	return Number(match[1]);
}

export function outputOf(result: AgentToolResult): string {
	const index = result.text.indexOf("\nOutput:\n");
	if (index === -1) {
		throw new Error(`output is missing: ${result.text}`);
	}
	return result.text.slice(index + "\nOutput:\n".length);
}

export function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

export async function waitForExit(pid: number, timeoutMs = 3_000): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (!isAlive(pid)) {
			return true;
		}
		await delay(20);
	}
	return !isAlive(pid);
}

export function parsePids(result: AgentToolResult): number[] {
	return outputOf(result).trim().split(/\s+/u).map(Number);
}
