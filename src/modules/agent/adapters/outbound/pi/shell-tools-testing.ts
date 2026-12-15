import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, beforeEach, expect, vi } from "vitest";
import { z } from "zod";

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

type Recorder = {
	workspace: string;
	exits: AgentInputMessage[];
	stops: number;
};
type State = Recorder & { tools: ShellTools };

export type ShellToolsHarness = Readonly<{
	// テストごとの作業ディレクトリと既定のツール。beforeEach で作り直す。
	workspace: string;
	tools: ShellTools;
	exits: AgentInputMessage[];
	stops: number;
	createTools(options?: Partial<ShellToolsOptions>): ShellTools;
	execCommand(
		argumentsValue: unknown,
		signal?: AbortSignal,
		tools?: ShellTools,
	): Promise<AgentToolResult>;
	writeStdin(
		argumentsValue: unknown,
		signal?: AbortSignal,
		tools?: ShellTools,
	): Promise<AgentToolResult>;
	startBackground(
		argumentsValue: Record<string, unknown>,
		tools?: ShellTools,
	): Promise<z.infer<typeof startedSchema>>;
	nextExit(index?: number): Promise<z.infer<typeof exitSchema>>;
	// コマンドが作業ディレクトリの file へ書いた PID を待って読む。負荷が高いと、bash の出力が yield_time_ms に間に合わない。
	readPids(file: string): Promise<number[]>;
	stopBackground(id: string): Promise<AgentToolResult>;
}>;

// テストごとに作業ディレクトリとシェルツールを用意し、終わったら止めて消す。
export function useShellTools(): ShellToolsHarness {
	let state: State | undefined;
	const current = (): State => {
		if (state === undefined) throw new Error("shell tools are used outside a test");
		return state;
	};
	const build = (active: Recorder, options: Partial<ShellToolsOptions> = {}): ShellTools =>
		createShellTools({
			cwd: active.workspace,
			env: process.env,
			scratchDir: path.join(active.workspace, "scratch"),
			background: {
				exited: (message) => active.exits.push(message),
				stopped: () => {
					active.stops += 1;
				},
			},
			...options,
		});
	const execCommand = (
		argumentsValue: unknown,
		signal = new AbortController().signal,
		tools = current().tools,
	): Promise<AgentToolResult> => tool(tools, "exec_command").execute(argumentsValue, signal);

	beforeEach(async () => {
		const workspace = await realpath(await mkdtemp(path.join(tmpdir(), "shell-tools-")));
		const recorder: Recorder = { workspace, exits: [], stops: 0 };
		state = Object.assign(recorder, { tools: build(recorder) });
	});

	afterEach(async () => {
		const active = current();
		state = undefined;
		await active.tools.dispose();
		await rm(active.workspace, { recursive: true, force: true });
	});

	return {
		get workspace() {
			return current().workspace;
		},
		get tools() {
			return current().tools;
		},
		get exits() {
			return current().exits;
		},
		get stops() {
			return current().stops;
		},
		createTools: (options) => build(current(), options),
		execCommand,
		writeStdin: (argumentsValue, signal = new AbortController().signal, tools = current().tools) =>
			tool(tools, "write_stdin").execute(argumentsValue, signal),
		startBackground: async (argumentsValue, tools) => {
			const result = await execCommand(
				{ login: false, ...argumentsValue, run_in_background: true },
				undefined,
				tools,
			);
			expect(result.isError).toBe(false);
			return startedSchema.parse(JSON.parse(result.text));
		},
		nextExit: async (index = 0) => {
			await vi.waitFor(() => expect(current().exits).toHaveLength(index + 1), { timeout: 5_000 });
			const message = current().exits[index];
			expect(message?.kind).toBe("background_exit");
			return exitSchema.parse(JSON.parse(message?.text ?? ""));
		},
		readPids: async (file) => {
			const pidPath = path.join(current().workspace, file);
			const text = await vi.waitFor(
				async () => {
					const content = await readFile(pidPath, "utf8").catch(() => "");
					expect(content).toMatch(/^\d+( \d+)*\n$/u);
					return content;
				},
				{ timeout: 5_000 },
			);
			return text.trim().split(" ").map(Number);
		},
		stopBackground: (id) =>
			tool(current().tools, "stop_background").execute({ id }, new AbortController().signal),
	};
}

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
