import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { jsonObjectSchema } from "../../../../../shared/json";
import { settleMicrotasks } from "../../../../../shared/testing/settle-microtasks";
import { createRecordingLogger } from "../../../../observability/testing/recording-logger";
import type {
	AgentInputMessage,
	AgentRunResult,
	AgentSessionActivity,
	AgentTool,
} from "../../../ports/outbound/agent-session-port";
import { SubagentPool } from "./subagent-pool";
import type { SubagentSession } from "./subagent-pool";

const COMPLETED: AgentRunResult = { status: "completed", finalText: null };
const signal = new AbortController().signal;

describe("SubagentPool", () => {
	it("始めたらすぐ id を返し、終わったら閉じてから最後の発言を渡す", async () => {
		const { pool, sessions, exits } = await setup();

		const started = await start(pool, { agent: "explore", title: "規格", prompt: "比べて" });

		expect(started).toEqual({
			text: '{"id":"child-1","agent":"explore"}',
			images: [],
			isError: false,
		});
		expect(pool.background.count()).toBe(1);
		const child = sessionAt(sessions, 0);
		expect(child.inputs).toEqual([
			[{ kind: "subagent_task", text: '{"title":"規格","prompt":"比べて"}' }],
		]);

		child.text = "Aが新しい";
		child.finish(COMPLETED);
		await settleMicrotasks();

		expect(child.closed).toBe(true);
		expect(pool.background.count()).toBe(0);
		expect(exits.map(({ kind }, index) => [kind, resultAt(exits, index)])).toEqual([
			[
				"subagent_result",
				{
					id: "child-1",
					agent: "explore",
					title: "規格",
					status: "completed",
					text: "Aが新しい",
					error: null,
					startedAt: "2027-01-01T00:00:00.000Z",
					endedAt: "2027-01-01T00:00:00.000Z",
				},
			],
		]);
	});

	it.each([
		["知らない種類", { agent: "review", title: "x", prompt: "x" }],
		["空白だけの依頼", { agent: "explore", title: "x", prompt: "  " }],
		["長すぎる題名", { agent: "explore", title: "あ".repeat(121), prompt: "x" }],
	])("%sはツールの失敗にして、始めない", async (_label, value) => {
		const { pool, sessions } = await setup();

		const result = await start(pool, value);

		expect(result.isError).toBe(true);
		expect(sessions).toEqual([]);
	});

	it("子のセッションを開けなければ、その失敗を返して何も残さない", async () => {
		const { pool } = await setup({
			open: () => {
				throw new Error("model is not available");
			},
		});

		await expect(start(pool)).rejects.toThrow("model is not available");
		expect(pool.background.count()).toBe(0);
	});

	it.each<[string, AgentRunResult, string]>([
		[
			"実行の失敗",
			{ status: "failed", reason: "usage_limit", message: "limit" },
			"usage_limit: limit",
		],
		["中断", { status: "aborted" }, "The run was aborted"],
	])("%sは failed にし、それまでの発言も渡す", async (_label, result, error) => {
		const { pool, sessions, exits } = await setup();
		await start(pool);
		const child = sessionAt(sessions, 0);

		child.text = "途中まで";
		child.finish(result);
		await settleMicrotasks();

		expect(resultAt(exits, 0)).toMatchObject({ status: "failed", text: "途中まで", error });
	});

	it("実行が例外で終わっても結果を渡す", async () => {
		const { pool, sessions, exits } = await setup();
		await start(pool);

		sessionAt(sessions, 0).fail(new Error("broken"));
		await settleMicrotasks();

		expect(resultAt(exits, 0)).toMatchObject({ status: "failed", text: null, error: "broken" });
	});

	it("閉じるのに失敗しても結果は変えず、ログに残す", async () => {
		const { pool, sessions, exits, logger } = await setup();
		await start(pool);
		const child = sessionAt(sessions, 0);

		child.closeError = new Error("stuck");
		child.text = "答え";
		child.finish(COMPLETED);
		await settleMicrotasks();

		expect(resultAt(exits, 0)).toMatchObject({ status: "completed", text: "答え" });
		expect(logger.entries).toEqual([
			{
				level: "error",
				event: "agent.pi.subagent_close_failed",
				context: {},
				details: { error: "stuck", sessionId: "child-1" },
			},
		]);
	});

	it("子のバックグラウンド実行が残っていれば、その完了を受けて続けてから結果を渡す", async () => {
		const { pool, sessions, exits } = await setup();
		await start(pool);
		const child = sessionAt(sessions, 0);

		child.background = [true, false];
		child.finish(COMPLETED);
		await settleMicrotasks();

		expect(child.inputs).toHaveLength(2);
		expect(child.inputs[1]).toEqual([]);
		expect(exits).toEqual([]);

		child.finish(COMPLETED);
		await settleMicrotasks();

		expect(exits).toHaveLength(1);
	});

	it("動いているものの状況に、ツールごとの呼び出し回数を数える", async () => {
		const { pool, sessions } = await setup();
		await start(pool, { agent: "general", title: "集計", prompt: "表にして" });
		const child = sessionAt(sessions, 0);

		child.notify({ kind: "tool_call", toolName: "web_run" });
		child.notify({ kind: "tool_call", toolName: "web_run" });
		child.notify({ kind: "background_exit" });
		child.notify({ kind: "tool_call", toolName: "write" });

		expect(pool.running()).toEqual([
			{
				id: "child-1",
				agent: "general",
				title: "集計",
				startedAt: "2027-01-01T00:00:00.000Z",
				toolCalls: { web_run: 2, write: 1 },
				lastTool: "write",
			},
		]);
	});

	it("stop_background に id を渡すとその1つだけを止め、結果を渡さない", async () => {
		const { pool, sessions, exits, stops } = await setup();
		await start(pool);
		await start(pool);
		const stopTool = pool.extendStopTool(shellStopTool);

		const result = await stopTool.execute({ id: "child-1" }, signal);

		expect(result).toEqual({ text: "Stopped subagent child-1", images: [], isError: false });
		expect(sessions.map(({ closed }) => closed)).toEqual([true, false]);
		expect(pool.running().map(({ id }) => id)).toEqual(["child-2"]);
		expect(exits).toEqual([]);
		expect(stops.count).toBe(1);
	});

	it("サブエージェントでない id は、シェルの stop_background に任せる", async () => {
		const { pool } = await setup();
		const stopTool = pool.extendStopTool(shellStopTool);

		await expect(stopTool.execute({ id: "bg-1" }, signal)).resolves.toMatchObject({
			text: 'shell {"id":"bg-1"}',
		});
	});

	it("すべて止めると、どれの結果も渡さない", async () => {
		const { pool, sessions, exits, stops } = await setup();
		await start(pool);
		await start(pool);

		await pool.background.stopAll();

		expect(sessions.every(({ closed }) => closed)).toBe(true);
		expect(pool.background.count()).toBe(0);
		expect(exits).toEqual([]);
		expect(stops.count).toBe(2);
	});

	it("長い答えは全文を親の一時ディレクトリに保存し、場所と先頭を渡す", async () => {
		const { pool, sessions, exits, exited, resultDir } = await setup();
		await start(pool);
		const child = sessionAt(sessions, 0);
		const answer = "長".repeat(30_001);

		child.text = answer;
		child.finish(COMPLETED);
		await exited.promise;

		const text = String(resultAt(exits, 0)["text"]);
		const saved = /saved to: (?<file>.+)/u.exec(text)?.groups?.["file"] ?? "";
		expect(path.dirname(saved)).toBe(resultDir);
		await expect(readFile(saved, "utf8")).resolves.toBe(answer);
		expect(text.endsWith(`\n${"長".repeat(2_000)}`)).toBe(true);
	});

	it("長い答えを保存できなければ failed にし、先頭だけを渡す", async () => {
		const { pool, sessions, exits, exited, resultDir } = await setup();
		await writeFile(resultDir, "ディレクトリを作れなくする");
		await start(pool);
		const child = sessionAt(sessions, 0);

		child.text = "長".repeat(30_001);
		child.finish(COMPLETED);
		await exited.promise;

		const result = resultAt(exits, 0);
		expect(result).toMatchObject({ status: "failed", text: "長".repeat(2_000) });
		expect(result["error"]).toContain("Failed to save the full answer");
	});
});

const shellStopTool: AgentTool = {
	name: "stop_background",
	description: "shell",
	parameters: {},
	execute: async (value) => ({
		text: `shell ${JSON.stringify(value)}`,
		images: [],
		isError: false,
	}),
};

async function setup(overrides: { open?: () => SubagentSession } = {}) {
	const directory = await mkdtemp(path.join(tmpdir(), "subagent-pool-"));
	onTestFinished(async () => {
		await rm(directory, { recursive: true, force: true });
	});
	const sessions: FakeSession[] = [];
	const exits: AgentInputMessage[] = [];
	const exited = Promise.withResolvers<undefined>();
	const stops = { count: 0 };
	const logger = createRecordingLogger();
	const resultDir = path.join(directory, "tool-results");
	const pool = new SubagentPool({
		open:
			overrides.open ??
			(() => {
				const session = new FakeSession(`child-${String(sessions.length + 1)}`);
				sessions.push(session);
				return session;
			}),
		listener: {
			exited: (message) => {
				exits.push(message);
				exited.resolve(undefined);
			},
			stopped: () => {
				stops.count += 1;
			},
		},
		resultDir,
		logger,
		now: () => new Date("2027-01-01T00:00:00Z"),
	});
	return { pool, sessions, exits, exited, stops, logger, resultDir };
}

async function start(
	pool: SubagentPool,
	value?: Readonly<{ agent: string; title: string; prompt: string }>,
) {
	return await pool.tool.execute(
		value ?? { agent: "explore", title: "調べ物", prompt: "調べて" },
		signal,
	);
}

function sessionAt(sessions: readonly FakeSession[], index: number): FakeSession {
	const session = sessions[index];
	if (session === undefined) throw new Error(`No session at ${String(index)}`);
	return session;
}

function resultAt(exits: readonly AgentInputMessage[], index: number): Record<string, unknown> {
	return jsonObjectSchema.parse(JSON.parse(exits[index]?.text ?? "null"));
}

// 実行の終わりをテストから決められる、子のセッション。
class FakeSession implements SubagentSession {
	readonly inputs: Array<readonly AgentInputMessage[]> = [];
	text: string | null = null;
	background: boolean[] = [];
	closed = false;
	closeError: Error | undefined;
	#listener: ((activity: AgentSessionActivity) => void) | undefined;
	#run = Promise.withResolvers<AgentRunResult>();

	constructor(readonly id: string) {}

	run(messages: readonly AgentInputMessage[]): Promise<AgentRunResult> {
		this.inputs.push(messages);
		this.#run = Promise.withResolvers();
		return this.#run.promise;
	}

	finish(result: AgentRunResult): void {
		this.#run.resolve(result);
	}

	fail(error: Error): void {
		this.#run.reject(error);
	}

	waitForBackground(): Promise<boolean> {
		return Promise.resolve(this.background.shift() ?? false);
	}

	observe(listener: (activity: AgentSessionActivity) => void): void {
		this.#listener = listener;
	}

	notify(activity: AgentSessionActivity): void {
		this.#listener?.(activity);
	}

	lastText(): string | null {
		return this.text;
	}

	close(): Promise<void> {
		this.closed = true;
		this.finish({ status: "aborted" });
		return this.closeError === undefined ? Promise.resolve() : Promise.reject(this.closeError);
	}
}
