import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import type {
	AssistantMessage,
	FauxModelDefinition,
	FauxResponseStep,
	Message,
	SimpleStreamOptions,
	TranscriptContext,
} from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { z } from "zod";

import { formatLocalDate } from "../../../../../shared/local-date";
import { settleMicrotasks } from "../../../../../shared/testing/settle-microtasks";
import { createRecordingLogger } from "../../../../observability/testing/recording-logger";
import type { RecordingLogger } from "../../../../observability/testing/recording-logger";
import type {
	AgentSession,
	AgentSessionActivity,
	AgentSessionSpec,
	AgentTool,
	AgentToolResult,
} from "../../../ports/outbound/agent-session-port";
import type { PrepareRequest } from "./cli/provider";
import { PiAgentRuntime } from "./pi-agent-runtime";
import type { HarnessToolContext } from "./pi-agent-runtime";
import type { HarnessToolSet } from "./pi-agent-session";
import { SessionBusyError, SessionClosedError } from "./pi-agent-session";
import type { RunningSubagent } from "./subagent-pool";

const NOW = new Date("2026-11-14T12:00:00+09:00");
const temporaryDirectories: string[] = [];
const openedSessions: AgentSession[] = [];

beforeEach(() => {
	vi.stubEnv("TZ", "Asia/Tokyo");
});

afterEach(async () => {
	vi.unstubAllEnvs();
	// 記録の書き込みが残ったまま消すと ENOTEMPTY になるため、先に閉じて書き込みを待つ。
	await Promise.all(openedSessions.splice(0).map((session) => session.close()));
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

type Setup = Readonly<{
	runtime: PiAgentRuntime;
	faux: ReturnType<typeof fauxProvider>;
	transcriptDir: string;
	scratchRoot: string;
	harnessContexts: HarnessToolContext[];
	harnessDispose: ReturnType<typeof vi.fn>;
	backgroundCount: { value: number };
	hasCredentials: { value: boolean };
	logger: RecordingLogger;
	runningSubagents: { value: readonly RunningSubagent[] };
	sessionSettings: ReturnType<typeof vi.fn>;
	prepareRequest: Mock<PrepareRequest>;
}>;

async function setup(
	options: {
		models?: FauxModelDefinition[];
		retryDelaysMs?: number[];
		minReserveTokens?: number;
		keepRecentTokens?: number;
		summaryTokens?: number;
		harnessTools?: HarnessToolSet["tools"];
	} = {},
): Promise<Setup> {
	const faux = fauxProvider({
		models: options.models ?? [
			{ id: "faux-1", name: "Faux One", reasoning: true },
			{ id: "faux-2", name: "Faux Two" },
		],
	});
	const models = createModels();
	models.setProvider(faux.provider);
	const transcriptDir = await mkdtemp(path.join(tmpdir(), "pi-runtime-"));
	temporaryDirectories.push(transcriptDir);
	const harnessDispose = vi.fn(async () => undefined);
	const scratchRoot = path.join(transcriptDir, "scratch");
	const harnessContexts: HarnessToolContext[] = [];
	const backgroundCount = { value: 0 };
	const runningSubagents: Setup["runningSubagents"] = { value: [] };
	const harnessBackground = {
		count: () => backgroundCount.value,
		stopAll: async () => {
			backgroundCount.value = 0;
			harnessContexts.at(-1)?.background.stopped();
		},
	};
	const hasCredentials = { value: true };
	const logger = createRecordingLogger();
	const sessionSettings = vi.fn(() => ({
		requestTimeoutMs: 60_000,
		compaction: {
			minReserveTokens: options.minReserveTokens ?? 16_384,
			keepRecentTokens: options.keepRecentTokens ?? 20_000,
			summaryTokens: options.summaryTokens ?? 100,
		},
	}));
	const prepareRequest = vi.fn<PrepareRequest>();
	const runtime = new PiAgentRuntime({
		models,
		transcriptDir,
		scratchRoot,
		retryDelaysMs: options.retryDelaysMs ?? [1, 1],
		sessionSettings,
		createHarnessTools: (_spec, context) => {
			harnessContexts.push(context);
			return {
				tools: options.harnessTools ?? [],
				background: harnessBackground,
				runningSubagents: () => runningSubagents.value,
				dispose: harnessDispose,
			};
		},
		hasCredentials: () => hasCredentials.value,
		prepareRequest,
		logger,
		now: () => NOW,
	});
	const open = runtime.open.bind(runtime);
	runtime.open = (sessionSpec) => {
		const session = open(sessionSpec);
		openedSessions.push(session);
		return session;
	};
	const restore = runtime.restore.bind(runtime);
	runtime.restore = async (sessionSpec, sessionId) => {
		const session = await restore(sessionSpec, sessionId);
		if (session !== undefined) openedSessions.push(session);
		return session;
	};
	return {
		runtime,
		faux,
		transcriptDir,
		scratchRoot,
		harnessContexts,
		harnessDispose,
		backgroundCount,
		hasCredentials,
		logger,
		runningSubagents,
		sessionSettings,
		prepareRequest,
	};
}

function spec(overrides: Partial<AgentSessionSpec> = {}): AgentSessionSpec {
	return {
		kind: "conversation",
		label: "テスト会話",
		cwd: "/workspace",
		systemPrompt: "あなたはルナです。",
		promptSections: () => ({}),
		model: { provider: "faux", model: "faux-1", thinking: "off" },
		tools: [],
		harnessTools: [],
		subagentOrigin: undefined,
		createSubagentSpec: undefined,
		fastMode: () => false,
		...overrides,
	};
}

function tool(name: string, execute: AgentTool["execute"]): AgentTool {
	return {
		name,
		description: `${name} tool`,
		parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
		execute,
	};
}

function capture(
	requests: { context: TranscriptContext; model: string }[],
	response: Parameters<typeof fauxAssistantMessage>[0],
): FauxResponseStep {
	return (context, _options, _state, model) => {
		requests.push({ context, model: model.id });
		return fauxAssistantMessage(response);
	};
}

function errorStep(
	errorMessage: string,
	react?: (options: SimpleStreamOptions | undefined) => Promise<void>,
): FauxResponseStep {
	return async (_context, options) => {
		await react?.(options);
		return fauxAssistantMessage([], { stopReason: "error", errorMessage });
	};
}

function texts(messages: readonly Message[], role: Message["role"]): string[] {
	return messages.flatMap((message) => {
		if (message.role !== role || message.role === "assistant") {
			return [];
		}
		const content = message.content;
		if (typeof content === "string") {
			return [content];
		}
		return content.flatMap((block) => (block.type === "text" ? [block.text] : []));
	});
}

function input(text: string, kind = "discord_message") {
	return { kind, text };
}

function toolResults(messages: readonly Message[]) {
	return messages.flatMap((message) => (message.role === "toolResult" ? [message] : []));
}

async function waitForPhase(session: AgentSession, phase: string): Promise<void> {
	await settleMicrotasks();
	expect(session.status().phase).toBe(phase);
}

const transcriptLineSchema = z.looseObject({ type: z.string() });

async function readTranscript(transcriptDir: string, sessionId: string) {
	const raw = await readFile(
		path.join(transcriptDir, formatLocalDate(NOW), `${sessionId}.jsonl`),
		"utf8",
	);
	return raw
		.trim()
		.split("\n")
		.map((line) => transcriptLineSchema.parse(JSON.parse(line)));
}

describe("PiAgentRuntime の実行", () => {
	it("最終 assistant の本文を返し、入力を luna_input の user 文にして送る", async () => {
		const { runtime, faux } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([capture(requests, "こんにちは")]);
		const session = runtime.open(spec());

		const result = await session.run([input("やあ"), input("起きて", "wake")]);

		expect(result).toEqual({ status: "completed", finalText: "こんにちは" });
		expect(texts(requests[0]?.context.messages ?? [], "user")).toEqual([
			'<luna_input kind="discord_message">\n現在 2026-11-14 12:00 JST（土）\nやあ\n</luna_input>',
			'<luna_input kind="wake">\n現在 2026-11-14 12:00 JST（土）\n起きて\n</luna_input>',
		]);
		expect(session.status().phase).toBe("idle");
	});

	it("セッションを開くたびに、その時点のセッションの設定を読む", async () => {
		const { runtime, sessionSettings } = await setup();

		runtime.open(spec());
		expect(sessionSettings).toHaveBeenCalledOnce();
		runtime.open(spec());
		expect(sessionSettings).toHaveBeenCalledTimes(2);
	});

	it("入力に添える時刻は TZ の現地時刻にする", async () => {
		vi.stubEnv("TZ", "America/New_York");
		const { runtime, faux } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([capture(requests, "はい")]);

		await runtime.open(spec()).run([input("やあ")]);

		expect(texts(requests[0]?.context.messages ?? [], "user")).toEqual([
			'<luna_input kind="discord_message">\n現在 2026-11-13 22:00 GMT-5（金）\nやあ\n</luna_input>',
		]);
	});

	it("高速モードの間のリクエストだけ service_tier priority を付け、ほかの項目はそのまま送る", async () => {
		const { runtime, faux } = await setup();
		const payloads: unknown[] = [];
		const sendPayload: FauxResponseStep = async (_context, options, _state, model) => {
			payloads.push(await options?.onPayload?.({ model: "faux-1", input: [] }, model));
			return fauxAssistantMessage("はい");
		};
		faux.setResponses([sendPayload, sendPayload]);
		let fast = true;
		const session = runtime.open(spec({ fastMode: () => fast }));

		await session.run([input("やあ")]);
		fast = false;
		await session.run([input("また")]);

		expect(payloads).toEqual([
			{ model: "faux-1", input: [], service_tier: "priority" },
			{ model: "faux-1", input: [] },
		]);
	});

	it("本文がなければ finalText を null にする", async () => {
		const { runtime, faux } = await setup();
		faux.setResponses([fauxAssistantMessage([])]);

		const result = await runtime.open(spec()).run([input("やあ")]);

		expect(result).toEqual({ status: "completed", finalText: null });
	});

	it("実行中の run は例外にする", async () => {
		const { runtime, faux } = await setup();
		faux.setResponses([fauxAssistantMessage("ok")]);
		const session = runtime.open(spec());

		const first = session.run([input("1")]);
		await expect(session.run([input("2")])).rejects.toBeInstanceOf(SessionBusyError);
		await expect(first).resolves.toEqual({ status: "completed", finalText: "ok" });
	});
});

describe("ツール", () => {
	it("text・images・isError・例外を pi のツール結果に変換する", async () => {
		const { runtime, faux } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		const received: unknown[] = [];
		const ok = tool("ok_tool", async (args): Promise<AgentToolResult> => {
			received.push(args);
			return { text: "見た", images: [{ data: "aW1n", mimeType: "image/png" }], isError: false };
		});
		const imageOnly = tool("image_tool", async () => ({
			text: "",
			images: [{ data: "aW1n", mimeType: "image/png" }],
			isError: false,
		}));
		const failing = tool("failing_tool", async () => ({ text: "だめ", images: [], isError: true }));
		const throwing = tool("throwing_tool", async () => {
			throw new Error("壊れた");
		});
		faux.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("ok_tool", { value: "a" }, { id: "call-1" }),
					fauxToolCall("image_tool", { value: "b" }, { id: "call-2" }),
					fauxToolCall("failing_tool", { value: "c" }, { id: "call-3" }),
					fauxToolCall("throwing_tool", { value: "d" }, { id: "call-4" }),
				],
				{ stopReason: "toolUse" },
			),
			capture(requests, "完了"),
		]);
		const session = runtime.open(spec({ tools: [ok, imageOnly, failing, throwing] }));

		const result = await session.run([input("使って")]);

		expect(result).toEqual({ status: "completed", finalText: "完了" });
		expect(received).toEqual([{ value: "a" }]);
		const results = toolResults(requests[0]?.context.messages ?? []);
		expect(
			results.map(({ toolCallId, content, isError }) => ({ toolCallId, content, isError })),
		).toEqual([
			{
				toolCallId: "call-1",
				content: [
					{ type: "text", text: "見た" },
					{ type: "image", data: "aW1n", mimeType: "image/png" },
				],
				isError: false,
			},
			{
				toolCallId: "call-2",
				content: [{ type: "image", data: "aW1n", mimeType: "image/png" }],
				isError: false,
			},
			{ toolCallId: "call-3", content: [{ type: "text", text: "だめ" }], isError: true },
			{ toolCallId: "call-4", content: [{ type: "text", text: "壊れた" }], isError: true },
		]);
	});

	describe("JSON文字列で届いた引数", () => {
		const sendTool = (received: unknown[]): AgentTool => ({
			name: "send_tool",
			description: "send",
			parameters: {
				type: "object",
				properties: {
					target: {
						oneOf: [
							{
								type: "object",
								properties: { kind: { type: "string", const: "channel" } },
								required: ["kind"],
							},
							{
								type: "object",
								properties: { kind: { type: "string", const: "dm_user" } },
								required: ["kind"],
							},
						],
					},
					files: { type: "array", items: { type: "object" } },
					content: { type: "string" },
					note: { anyOf: [{ type: "string" }, { type: "null" }] },
				},
				required: ["target"],
			},
			execute: async (args) => {
				received.push(args);
				return { text: "送った", images: [], isError: false };
			},
		});

		it("文字列を受け付けない引数だけを戻し、文字列の引数はJSONの形でもそのまま渡す", async () => {
			const { runtime, faux } = await setup();
			const received: unknown[] = [];
			faux.setResponses([
				fauxAssistantMessage(
					[
						fauxToolCall("send_tool", {
							target: '{"kind": "channel"}',
							files: '[{"path":"/a.png"}]',
							content: '{"kind":"channel"}',
							note: "[1]",
						}),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("完了"),
			]);

			await runtime.open(spec({ tools: [sendTool(received)] })).run([input("送って")]);

			expect(received).toEqual([
				{
					target: { kind: "channel" },
					files: [{ path: "/a.png" }],
					content: '{"kind":"channel"}',
					note: "[1]",
				},
			]);
		});

		it("JSONとして読めない文字列は戻さず、検証エラーを返す", async () => {
			const { runtime, faux } = await setup();
			const requests: { context: TranscriptContext; model: string }[] = [];
			const received: unknown[] = [];
			faux.setResponses([
				fauxAssistantMessage([fauxToolCall("send_tool", { target: "{kind: channel" })], {
					stopReason: "toolUse",
				}),
				capture(requests, "失敗"),
			]);

			await runtime.open(spec({ tools: [sendTool(received)] })).run([input("送って")]);

			expect(received).toEqual([]);
			expect(toolResults(requests[0]?.context.messages ?? [])[0]?.isError).toBe(true);
		});
	});

	it("Luna のツールの長い結果だけをセッションの一時ディレクトリへ保存し、汎用ツールの結果は包まない", async () => {
		const long = "x".repeat(30_001);
		const harnessTool = {
			name: "read",
			label: "read",
			description: "read a file",
			parameters: { type: "object", properties: {} },
			execute: async () => ({ content: [fauxText(long)], details: undefined }),
		};
		const { runtime, faux, scratchRoot } = await setup({ harnessTools: [harnessTool] });
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("long_tool", { value: "a" }, { id: "call-1" }),
					fauxToolCall("read", {}, { id: "call-2" }),
				],
				{ stopReason: "toolUse" },
			),
			capture(requests, "完了"),
		]);
		const session = runtime.open(
			spec({
				tools: [tool("long_tool", async () => ({ text: long, images: [], isError: false }))],
				harnessTools: ["read"],
			}),
		);

		await session.run([input("使って")]);

		const [saved, harness] = toolResults(requests[0]?.context.messages ?? []);
		expect(saved?.content).toEqual([
			{
				type: "text",
				text: expect.stringContaining(
					`Full result saved to: ${path.join(scratchRoot, session.id, "tool-results", "long_tool-")}`,
				),
			},
		]);
		expect(harness?.content).toEqual([fauxText(long)]);
	});

	it("汎用ツールを Luna のツールと一緒に渡し、名前の重複は拒否する", async () => {
		const harnessTool = {
			name: "read",
			label: "read",
			description: "read a file",
			parameters: { type: "object", properties: {} },
			execute: async () => ({ content: [fauxText("中身")], details: undefined }),
		};
		const { runtime, faux, harnessDispose } = await setup({ harnessTools: [harnessTool] });
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("read", {}, { id: "call-1" })], { stopReason: "toolUse" }),
			capture(requests, "読んだ"),
		]);

		await runtime.open(spec({ harnessTools: ["read"] })).run([input("読んで")]);

		expect(toolResults(requests[0]?.context.messages ?? [])[0]?.content).toEqual([
			fauxText("中身"),
		]);
		expect(() =>
			runtime.open(
				spec({ tools: [tool("read", async () => ({ text: "", images: [], isError: false }))] }),
			),
		).toThrow("Duplicated agent tool name: read");
		await settleMicrotasks();
		expect(harnessDispose).toHaveBeenCalledTimes(1);
	});
});

describe("バックグラウンド実行", () => {
	const exitInput = input('{"id":"bg-1"}', "background_exit");

	it("実行していない間の完了通知は待ちを true で解き、次の run の入力の前に入れる", async () => {
		const { runtime, faux, harnessContexts, backgroundCount } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([fauxAssistantMessage("始めた"), capture(requests, "見た")]);
		const session = runtime.open(spec());
		await session.run([input("ビルドして")]);
		backgroundCount.value = 1;
		expect(session.hasBackground()).toBe(true);

		const waiting = session.waitForBackground();
		backgroundCount.value = 0;
		harnessContexts[0]?.background.exited(exitInput);

		await expect(waiting).resolves.toBe(true);
		expect(session.hasBackground()).toBe(true);
		await session.run([]);
		expect(texts(requests[0]?.context.messages ?? [], "user").at(-1)).toBe(
			'<luna_input kind="background_exit">\n現在 2026-11-14 12:00 JST（土）\n{"id":"bg-1"}\n</luna_input>',
		);
		expect(session.hasBackground()).toBe(false);
		await expect(session.waitForBackground()).resolves.toBe(false);
		await expect(session.run([])).rejects.toThrow("Agent run requires input");
	});

	it("実行中の完了通知は同じ実行の次のリクエストの前に入る", async () => {
		const { runtime, faux, harnessContexts } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		const finishing = tool("finish_tool", async () => {
			harnessContexts[0]?.background.exited(exitInput);
			return { text: "ok", images: [], isError: false };
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("finish_tool", { value: "x" })], {
				stopReason: "toolUse",
			}),
			capture(requests, "見た"),
		]);
		const session = runtime.open(spec({ tools: [finishing] }));

		await session.run([input("始めて")]);

		expect(texts(requests[0]?.context.messages ?? [], "user").at(-1)).toBe(
			'<luna_input kind="background_exit">\n現在 2026-11-14 12:00 JST（土）\n{"id":"bg-1"}\n</luna_input>',
		);
		expect(session.hasBackground()).toBe(false);
	});

	it("stopBackground はまだ run に入れていない完了通知も捨てる", async () => {
		const { runtime, harnessContexts } = await setup();
		const session = runtime.open(spec());
		harnessContexts[0]?.background.exited(exitInput);
		expect(session.hasBackground()).toBe(true);

		await session.stopBackground();

		expect(session.hasBackground()).toBe(false);
		await expect(session.waitForBackground()).resolves.toBe(false);
	});

	it("通知なしにすべて止まるか閉じたら待ちを false で解く", async () => {
		const { runtime, backgroundCount } = await setup();
		const stopped = runtime.open(spec());
		backgroundCount.value = 1;
		const waitingStop = stopped.waitForBackground();
		await stopped.stopBackground();
		await expect(waitingStop).resolves.toBe(false);

		const closed = runtime.open(spec());
		backgroundCount.value = 1;
		const waitingClose = closed.waitForBackground();
		await closed.close();
		await expect(waitingClose).resolves.toBe(false);
	});
});

describe("サブエージェントの状況", () => {
	const running: RunningSubagent = {
		id: "child-1",
		agent: "explore",
		title: "規格を比べる",
		startedAt: new Date(NOW.getTime() - 120_000).toISOString(),
		toolCalls: { web_run: 7 },
		lastTool: "web_run",
	};
	const statusOf = (messages: readonly Message[]) =>
		texts(messages, "user").filter((text) => text.includes('kind="subagent_status"'));

	it("動いている間の入力に、経過時間と呼び出し回数を1件だけ添える", async () => {
		const { runtime, faux, runningSubagents } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		const talk = tool("talk", async () => {
			session.steer(input("まだ？"));
			session.steer(input("おーい"));
			return { text: "ok", images: [], isError: false };
		});
		faux.setResponses([
			(context, _options, _state, model) => {
				requests.push({ context, model: model.id });
				return fauxAssistantMessage([fauxToolCall("talk", { value: "x" })], {
					stopReason: "toolUse",
				});
			},
			capture(requests, "調べてるよ"),
		]);
		const session = runtime.open(spec({ tools: [talk] }));
		runningSubagents.value = [running];

		await session.run([input("どう？")]);

		expect(statusOf(requests[0]?.context.messages ?? [])).toEqual([
			`<luna_input kind="subagent_status">\n現在 2026-11-14 12:00 JST（土）\n${JSON.stringify([
				{
					id: "child-1",
					agent: "explore",
					title: "規格を比べる",
					elapsedSeconds: 120,
					toolCalls: { web_run: 7 },
					lastTool: "web_run",
				},
			])}\n</luna_input>`,
		]);
		// 2つの割り込みは同じリクエストに入るので、増えるのは1件だけになる。
		expect(statusOf(requests[1]?.context.messages ?? [])).toHaveLength(2);
	});

	it("動いていなければ添えない", async () => {
		const { runtime, faux } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([capture(requests, "はい")]);

		await runtime.open(spec()).run([input("どう？")]);

		expect(statusOf(requests[0]?.context.messages ?? [])).toEqual([]);
	});

	it("始めた子のセッションを、親と結び付けて記録と状態に載せる", async () => {
		const { runtime, harnessContexts, runningSubagents, transcriptDir } = await setup();
		runtime.open(
			spec({
				createSubagentSpec: (agent, subagentOrigin) =>
					spec({ kind: "subagent", label: `subagent:${agent}`, subagentOrigin }),
			}),
		);
		const parentId = harnessContexts[0]?.sessionId;
		const child = harnessContexts[0]?.openSubagent("explore", "規格を比べる");
		if (child === undefined) throw new Error("No subagent");
		// 親と子で同じ汎用ツールの偽物を使うため、子の分は重ねて数えない。
		runningSubagents.value = [{ ...running, id: child.id }];

		expect(runtime.status().subagents[0]).toEqual({
			...running,
			id: child.id,
			parentLabel: "テスト会話",
			model: { provider: "faux", model: "faux-1", thinking: "off" },
		});

		runningSubagents.value = [];
		await child.close();
		const [opened] = await readTranscript(transcriptDir, child.id);
		expect(opened).toMatchObject({
			type: "session_open",
			kind: "subagent",
			label: "subagent:explore",
			parentSessionId: parentId,
			title: "規格を比べる",
		});
	});

	it("子を組み立てられないセッションからは始められない", async () => {
		const { runtime, harnessContexts } = await setup();
		runtime.open(spec());

		expect(() => harnessContexts[0]?.openSubagent("explore", "x")).toThrow(
			"Session cannot start subagents",
		);
	});
});

describe("動きの観測", () => {
	it("ツールの呼び出しとバックグラウンド実行の終了を、起きた順に知らせる", async () => {
		const { runtime, faux, harnessContexts } = await setup();
		const finishing = tool("finish_tool", async () => {
			harnessContexts[0]?.background.exited(input("{}", "background_exit"));
			return { text: "ok", images: [], isError: false };
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("finish_tool", { value: "x" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("見た"),
		]);
		const session = runtime.open(spec({ tools: [finishing] }));
		const activities: AgentSessionActivity[] = [];
		session.observe((activity) => activities.push(activity));

		await session.run([input("始めて")]);

		expect(activities).toEqual([
			{ kind: "tool_call", toolName: "finish_tool" },
			{ kind: "background_exit" },
		]);
	});
});

describe("steer", () => {
	it("実行中の steer は次のリクエストの前に入る", async () => {
		const { runtime, faux } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		const release = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const waiting = tool("wait_tool", async () => {
			started.resolve();
			await release.promise;
			return { text: "待った", images: [], isError: false };
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("wait_tool", { value: "x" })], { stopReason: "toolUse" }),
			capture(requests, "了解"),
		]);
		const session = runtime.open(spec({ tools: [waiting] }));

		const running = session.run([input("始めて")]);
		await started.promise;
		session.steer(input("追加の指示", "steer"));
		release.resolve();

		await expect(running).resolves.toEqual({ status: "completed", finalText: "了解" });
		expect(texts(requests[0]?.context.messages ?? [], "user").at(-1)).toBe(
			'<luna_input kind="steer">\n現在 2026-11-14 12:00 JST（土）\n追加の指示\n</luna_input>',
		);
	});

	it("アイドル時の steer は次の run の入力の後に入る", async () => {
		const { runtime, faux } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([capture(requests, "ok")]);
		const session = runtime.open(spec());

		session.steer(input("後から", "steer"));
		await session.run([input("先に")]);

		expect(texts(requests[0]?.context.messages ?? [], "user")).toEqual([
			'<luna_input kind="discord_message">\n現在 2026-11-14 12:00 JST（土）\n先に\n</luna_input>',
			'<luna_input kind="steer">\n現在 2026-11-14 12:00 JST（土）\n後から\n</luna_input>',
		]);
	});
});

describe("abort", () => {
	it("実行中に abort すると aborted を返す", async () => {
		const { runtime, faux } = await setup();
		const started = Promise.withResolvers<void>();
		const blocking = tool("block_tool", async (_args, signal) => {
			started.resolve();
			await new Promise<void>((resolve) => {
				signal.addEventListener("abort", () => {
					resolve();
				});
			});
			return { text: "止まった", images: [], isError: true };
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("block_tool", { value: "x" })], { stopReason: "toolUse" }),
		]);
		const session = runtime.open(spec({ tools: [blocking] }));

		const running = session.run([input("始めて")]);
		await started.promise;
		await session.abort();

		await expect(running).resolves.toEqual({ status: "aborted" });
		expect(session.status().phase).toBe("idle");
	});

	it("再試行の待機中に abort すると待機を打ち切って aborted を返す", async () => {
		const { runtime, faux } = await setup({ retryDelaysMs: [60_000] });
		faux.setResponses([errorStep("fetch failed")]);
		const session = runtime.open(spec());

		const running = session.run([input("始めて")]);
		await waitForPhase(session, "retry_wait");
		await session.abort();

		await expect(running).resolves.toEqual({ status: "aborted" });
		expect(faux.state.callCount).toBe(1);
	});
});

describe("エラーと再試行", () => {
	it("一時的なエラーは error を外して再開し、待機中の steer も入れる", async () => {
		const { runtime, faux } = await setup({ retryDelaysMs: [300] });
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([
			errorStep("upstream error", async (options) => {
				await options?.onResponse?.({ status: 503, headers: {} }, faux.getModel());
			}),
			capture(requests, "復帰した"),
		]);
		const session = runtime.open(spec());

		const running = session.run([input("始めて")]);
		await waitForPhase(session, "retry_wait");
		session.steer(input("待っている間の指示", "steer"));

		await expect(running).resolves.toEqual({ status: "completed", finalText: "復帰した" });
		expect(session.status().retries).toBe(1);
		expect(texts(requests[0]?.context.messages ?? [], "user")).toEqual([
			'<luna_input kind="discord_message">\n現在 2026-11-14 12:00 JST（土）\n始めて\n</luna_input>',
			'<luna_input kind="steer">\n現在 2026-11-14 12:00 JST（土）\n待っている間の指示\n</luna_input>',
		]);
	});

	it("待機時間の列を使い切ったら transient_exhausted を返す", async () => {
		const { runtime, faux } = await setup({ retryDelaysMs: [1, 1] });
		faux.setResponses([
			errorStep("fetch failed"),
			errorStep("socket hang up"),
			errorStep("fetch failed"),
		]);
		const session = runtime.open(spec());

		const result = await session.run([input("始めて")]);

		expect(result).toEqual({
			status: "failed",
			reason: "transient_exhausted",
			message: "fetch failed",
		});
		expect(session.status().retries).toBe(2);
		expect(faux.state.callCount).toBe(3);
		expect(runtime.status().lastFailure).toEqual({
			at: NOW.toISOString(),
			message: "fetch failed",
		});
	});

	it("成功した応答に付いた診断情報のうち障害を伴うものだけを warn で記録する", async () => {
		const { runtime, faux, logger } = await setup();
		const diagnostics: NonNullable<AssistantMessage["diagnostics"]> = [
			{
				type: "provider_transport_failure",
				timestamp: NOW.getTime(),
				error: { name: "Error", message: "WebSocket error", stack: "Error: WebSocket error" },
				details: { configuredTransport: "auto", fallbackTransport: "sse" },
			},
			{
				type: "claude-code.rate-limit",
				timestamp: NOW.getTime(),
				details: { status: "allowed" },
			},
		];
		faux.setResponses([() => ({ ...fauxAssistantMessage("ok"), diagnostics })]);
		const session = runtime.open(spec());

		await expect(session.run([input("始めて")])).resolves.toMatchObject({ status: "completed" });

		expect(logger.entries).toContainEqual({
			level: "warn",
			event: "agent.pi.provider_diagnostic",
			context: {},
			details: {
				details: { configuredTransport: "auto", fallbackTransport: "sse" },
				error: "WebSocket error",
				sessionId: session.id,
				type: "provider_transport_failure",
			},
		});
		expect(
			logger.entries.filter((entry) => entry.event === "agent.pi.provider_diagnostic"),
		).toHaveLength(1);
	});

	it("SSE の 429 は再試行せず usage_limit を返す", async () => {
		const { runtime, faux } = await setup();
		faux.setResponses([
			errorStep("You have hit your ChatGPT usage limit (plus plan).", async (options) => {
				await options?.onResponse?.({ status: 429, headers: {} }, faux.getModel());
			}),
		]);

		const result = await runtime.open(spec()).run([input("始めて")]);

		expect(result).toMatchObject({ status: "failed", reason: "usage_limit" });
		expect(faux.state.callCount).toBe(1);
	});

	it("WebSocket の生イベントの usage_limit_reached を使用上限とする", async () => {
		const { runtime, faux } = await setup();
		faux.setResponses([
			errorStep("Codex error: rate limited", async (options) => {
				await options?.onProviderStreamEvent?.(
					{
						type: "error",
						status: 429,
						error: { type: "usage_limit_reached", resets_at: 1_800_000_000 },
					},
					faux.getModel(),
				);
			}),
		]);

		const result = await runtime.open(spec()).run([input("始めて")]);

		expect(result).toMatchObject({ status: "failed", reason: "usage_limit" });
	});

	it("認証失敗は auth_required を返し、ランタイムの状態に残す", async () => {
		const { runtime, faux, hasCredentials } = await setup();
		faux.setResponses([
			errorStep("OAuth refresh failed for faux: invalid_grant"),
			fauxAssistantMessage("ok"),
		]);
		const session = runtime.open(spec());

		const result = await session.run([input("始めて")]);

		expect(result).toMatchObject({ status: "failed", reason: "auth_required" });
		expect(runtime.status().auth).toBe("auth_required");
		await session.run([input("もう一度")]);
		expect(runtime.status().auth).toBe("ready");
		hasCredentials.value = false;
		expect(runtime.status().auth).toBe("missing");
	});

	it("それ以外は fatal を返す", async () => {
		const { runtime, faux } = await setup();
		faux.setResponses([
			errorStep("Invalid schema for function", async (options) => {
				await options?.onResponse?.({ status: 400, headers: {} }, faux.getModel());
			}),
		]);

		const result = await runtime.open(spec()).run([input("始めて")]);

		expect(result).toEqual({
			status: "failed",
			reason: "fatal",
			message: "Invalid schema for function",
		});
		expect(faux.state.callCount).toBe(1);
	});
});

describe("圧縮", () => {
	// 10000トークンを超えたら圧縮する。bigText は約15000トークンで、引き継ぎに残る原文の上限より長い。
	const compactionOptions = {
		models: [{ id: "faux-1", contextWindow: 60_000 }],
		minReserveTokens: 50_000,
		keepRecentTokens: 1,
	};
	const bigText = (label: string) => `${label}:${"あいうえお".repeat(12_000)}`;

	it("基準を超えたら、送っていた会話の末尾に指示を足して要約させ、古い部分を引き継ぎへ置き換える", async () => {
		const { runtime, faux, transcriptDir } = await setup(compactionOptions);
		const requests: { context: TranscriptContext; model: string }[] = [];
		const session = runtime.open(spec());
		faux.setResponses([
			capture(requests, "了解1"),
			capture(requests, "これまでの要約"),
			capture(requests, "了解2"),
			capture(requests, "了解3"),
		]);

		await session.run([input(bigText("A"))]);
		await session.run([input("C")]);
		await session.run([input("D")]);
		await session.close();

		const [first, summary, second, third] = requests.map((request) => request.context.messages);
		expect(summary?.slice(0, first?.length)).toEqual(first);
		expect(summary?.map((message) => message.role)).toEqual([
			"system",
			"user",
			"assistant",
			"user",
		]);
		expect(texts(summary ?? [], "user").at(-1)).toContain("Reply with the summary only.");
		expect(second?.map((message) => message.role)).toEqual(["system", "user", "user"]);
		const [handoff, unread] = texts(second ?? [], "user");
		expect(handoff).toContain("<summary>\nこれまでの要約\n</summary>");
		expect(handoff).toContain("[discord_message 2026-11-14 12:00 JST（土）] A:あいう");
		expect(handoff).toContain(
			`Complete record: ${path.join(transcriptDir, formatLocalDate(NOW), `${session.id}.jsonl`)}\n`,
		);
		expect(unread).toContain("\nC\n");
		expect(texts(third ?? [], "user")[0]).toBe(handoff);

		const transcript = await readTranscript(transcriptDir, session.id);
		expect(transcript.filter((line) => line.type === "compaction")).toEqual([
			expect.objectContaining({
				firstKeptIndex: 3,
				summary: "これまでの要約",
				model: { provider: "faux", model: "faux-1" },
				usage: expect.objectContaining({ cacheRead: expect.any(Number) }),
			}),
		]);
		expect(JSON.stringify(transcript)).not.toContain("Reply with the summary only.");
	});

	it("ツールを呼びながら続ける作業の途中でも圧縮し、読んでいない結果を原文で残して続ける", async () => {
		const look = tool("look", async () => ({ text: "結果の原文", images: [], isError: false }));
		const { runtime, faux } = await setup(compactionOptions);
		const requests: { context: TranscriptContext; model: string }[] = [];
		const session = runtime.open(spec({ tools: [look] }));
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("look", { value: "1" }, { id: "call-1" })], {
				stopReason: "toolUse",
			}),
			capture(requests, "途中の要約"),
			capture(requests, "終わった"),
		]);

		await expect(session.run([input(bigText("A"))])).resolves.toEqual({
			status: "completed",
			finalText: "終わった",
		});

		const [summary, resumed] = requests.map((request) => request.context.messages);
		expect(summary?.map((message) => message.role)).toEqual(["system", "user", "user"]);
		expect(resumed?.map((message) => message.role)).toEqual([
			"system",
			"user",
			"assistant",
			"toolResult",
		]);
		expect(toolResults(resumed ?? [])[0]?.content).toEqual([{ type: "text", text: "結果の原文" }]);
	});

	it("2回目は前回の引き継ぎごと要約させ、入力の原文は元の入力から作り直す", async () => {
		const { runtime, faux } = await setup(compactionOptions);
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([
			fauxAssistantMessage("了解1"),
			fauxAssistantMessage("要約1"),
			fauxAssistantMessage("了解2"),
			capture(requests, "要約2"),
			capture(requests, "了解3"),
		]);
		const session = runtime.open(spec());

		await session.run([input(bigText("A"))]);
		await session.run([input(bigText("B"))]);
		await session.run([input("C")]);

		const [summary, resumed] = requests.map((request) => texts(request.context.messages, "user"));
		expect(summary?.[0]).toContain("<summary>\n要約1\n</summary>");
		const [handoff, ...rest] = resumed ?? [];
		expect(handoff).toContain("<summary>\n要約2\n</summary>");
		expect(handoff).not.toContain("要約1");
		expect(handoff).toContain("A:あいう");
		expect(handoff).toContain("B:あいう");
		expect(rest).toHaveLength(1);
	});

	it("まだ読んでいない入力は、要約にも引き継ぎにも回さず原文で送る", async () => {
		const { runtime, faux } = await setup(compactionOptions);
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([
			fauxAssistantMessage("了解1"),
			capture(requests, "要約"),
			capture(requests, "了解2"),
		]);
		const session = runtime.open(spec());

		await session.run([input(bigText("A"))]);
		await session.run([input(bigText("B")), input(bigText("C"))]);

		const [summary, resumed] = requests.map((request) => texts(request.context.messages, "user"));
		expect(summary?.join("")).not.toContain("B:あいう");
		const [handoff, ...rest] = resumed ?? [];
		expect(handoff).not.toContain("B:あいう");
		expect(rest.map((text) => text.split("\n").at(-2)?.slice(0, 2))).toEqual(["B:", "C:"]);
	});

	it("切れる位置がなければ警告を残し、要約させずに送る", async () => {
		const { runtime, faux, logger } = await setup({
			...compactionOptions,
			keepRecentTokens: 100_000,
		});
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([fauxAssistantMessage("了解1"), capture(requests, "了解2")]);
		const session = runtime.open(spec());

		await session.run([input(bigText("A"))]);
		await session.run([input("B")]);

		expect(texts(requests[0]?.context.messages ?? [], "user")[0]).toContain("\nA:あいう");
		expect(logger.entries.map((entry) => entry.event)).toContain("agent.pi.compaction_skipped");
	});

	it.each([
		["ツールを呼んだ", fauxAssistantMessage([fauxToolCall("look", { value: "1" })])],
		["本文のない", fauxAssistantMessage([])],
		["途中で切れた", fauxAssistantMessage("途中ま", { stopReason: "length" })],
	])("%s応答は要約に使わず、やり直す", async (_label, unusable) => {
		const { runtime, faux } = await setup(compactionOptions);
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([
			fauxAssistantMessage("了解1"),
			unusable,
			fauxAssistantMessage("やり直した要約"),
			capture(requests, "了解2"),
		]);
		const session = runtime.open(spec());

		await session.run([input(bigText("A"))]);
		await expect(session.run([input("B")])).resolves.toEqual({
			status: "completed",
			finalText: "了解2",
		});

		expect(texts(requests[0]?.context.messages ?? [], "user")[0]).toContain("やり直した要約");
	});

	it("要約をやり直しても作れなければ、実行を失敗にする", async () => {
		const { runtime, faux, transcriptDir } = await setup({
			...compactionOptions,
			retryDelaysMs: [1],
		});
		faux.setResponses([
			fauxAssistantMessage("了解1"),
			fauxAssistantMessage([]),
			fauxAssistantMessage([]),
		]);
		const session = runtime.open(spec());

		await session.run([input(bigText("A"))]);
		await expect(session.run([input("B")])).resolves.toEqual({
			status: "failed",
			reason: "transient_exhausted",
			message: "Unusable compaction summary: the reply has no text",
		});

		await session.close();
		const transcript = await readTranscript(transcriptDir, session.id);
		expect(transcript.map((line) => line.type)).not.toContain("compaction");
	});

	it("要約の依頼が一時的でない理由で失敗したら、やり直さずに実行を失敗にする", async () => {
		const { runtime, faux } = await setup(compactionOptions);
		faux.setResponses([fauxAssistantMessage("了解1"), errorStep("Invalid schema for function")]);
		const session = runtime.open(spec());

		await session.run([input(bigText("A"))]);

		await expect(session.run([input("B")])).resolves.toMatchObject({
			status: "failed",
			reason: "fatal",
			message: "Invalid schema for function",
		});
		expect(faux.state.callCount).toBe(2);
	});

	it("文脈長の超過で断られたら、基準に届いていなくても圧縮して送り直す", async () => {
		const { runtime, faux } = await setup({ ...compactionOptions, minReserveTokens: 100 });
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([
			fauxAssistantMessage("了解1"),
			errorStep("prompt is too long: 1004937 tokens > 1000000 maximum"),
			fauxAssistantMessage("要約"),
			capture(requests, "了解2"),
		]);
		const session = runtime.open(spec());

		await session.run([input(bigText("A"))]);
		await expect(session.run([input("B")])).resolves.toEqual({
			status: "completed",
			finalText: "了解2",
		});

		const [handoff, unread] = texts(requests[0]?.context.messages ?? [], "user");
		expect(handoff).toContain("<summary>\n要約\n</summary>");
		expect(unread).toContain("\nB\n");
	});

	it("圧縮しても文脈長の超過で断られたら、失敗にする", async () => {
		const { runtime, faux } = await setup({ ...compactionOptions, minReserveTokens: 100 });
		faux.setResponses([
			fauxAssistantMessage("了解1"),
			errorStep("prompt is too long"),
			fauxAssistantMessage("要約"),
			errorStep("prompt is too long"),
		]);
		const session = runtime.open(spec());

		await session.run([input(bigText("A"))]);

		await expect(session.run([input("B")])).resolves.toMatchObject({
			status: "failed",
			reason: "fatal",
		});
		expect(faux.state.callCount).toBe(4);
	});

	it("要約の依頼も文脈長の超過で断られ続けたら、失敗にする", async () => {
		const { runtime, faux } = await setup(compactionOptions);
		faux.setResponses([
			fauxAssistantMessage("了解1"),
			errorStep("prompt is too long"),
			errorStep("prompt is too long"),
		]);
		const session = runtime.open(spec());

		await session.run([input(bigText("A"))]);

		await expect(session.run([input("B")])).resolves.toMatchObject({
			status: "failed",
			reason: "fatal",
		});
		expect(faux.state.callCount).toBe(3);
	});

	it("要約を待つ間は圧縮中とし、届いた入力は圧縮の後に渡す", async () => {
		const { runtime, faux } = await setup(compactionOptions);
		const requests: { context: TranscriptContext; model: string }[] = [];
		const started = Promise.withResolvers<void>();
		const summary = Promise.withResolvers<void>();
		faux.setResponses([
			fauxAssistantMessage("了解1"),
			async () => {
				started.resolve();
				await summary.promise;
				return fauxAssistantMessage("要約");
			},
			capture(requests, "了解2"),
			capture(requests, "了解3"),
		]);
		const session = runtime.open(spec());
		await session.run([input(bigText("A"))]);

		const run = session.run([input("B")]);
		await started.promise;
		expect(session.status().phase).toBe("compacting");
		session.steer(input("割り込み"));
		summary.resolve();

		await expect(run).resolves.toEqual({ status: "completed", finalText: "了解3" });
		const sent = texts(requests.at(-1)?.context.messages ?? [], "user");
		expect(sent[0]).not.toContain("割り込み");
		expect(sent.at(-1)).toContain("\n割り込み\n");
	});

	it("要約を待つ間に中断したら、圧縮せずに終える", async () => {
		const { runtime, faux, transcriptDir } = await setup(compactionOptions);
		const started = Promise.withResolvers<void>();
		const summary = Promise.withResolvers<void>();
		faux.setResponses([
			fauxAssistantMessage("了解1"),
			async () => {
				started.resolve();
				await summary.promise;
				return fauxAssistantMessage("要約");
			},
		]);
		const session = runtime.open(spec());
		await session.run([input(bigText("A"))]);

		const run = session.run([input("B")]);
		await started.promise;
		const aborted = session.abort();
		summary.resolve();
		await aborted;

		await expect(run).resolves.toEqual({ status: "aborted" });
		await session.close();
		const transcript = await readTranscript(transcriptDir, session.id);
		expect(transcript.map((line) => line.type)).not.toContain("compaction");
	});
});

describe("記録", () => {
	it("開いた時点の system と spec の要約、以降のメッセージを JSONL で残す", async () => {
		const { runtime, faux, transcriptDir } = await setup();
		faux.setResponses([fauxAssistantMessage("こんにちは")]);
		const session = runtime.open(spec());

		await session.run([input("やあ")]);
		await session.close();

		const lines = await readTranscript(transcriptDir, session.id);
		expect(lines[0]).toEqual({
			type: "session_open",
			at: NOW.toISOString(),
			sessionId: session.id,
			kind: "conversation",
			label: "テスト会話",
			model: { provider: "faux", model: "faux-1", thinking: "off" },
		});
		expect(
			lines
				.slice(1)
				.map(
					(line) => z.object({ message: z.object({ role: z.string() }) }).parse(line).message.role,
				),
		).toEqual(["system", "luna_input", "assistant"]);
		expect(lines[1]).toMatchObject({
			message: { role: "system", content: "あなたはルナです。" },
		});
	});
});

describe("一時ディレクトリ", () => {
	it("セッションごとに所有者だけのディレクトリを作って汎用ツールへ渡し、システムプロンプトはセッションごとに変えない", async () => {
		const { runtime, faux, transcriptDir, scratchRoot, harnessContexts } = await setup();
		faux.setResponses([fauxAssistantMessage("はい")]);
		const session = runtime.open(spec({ harnessTools: ["read"] }));
		await session.run([input("やあ")]);
		await session.close();

		const scratchDir = path.join(scratchRoot, session.id);
		expect((await stat(scratchDir)).mode & 0o777).toBe(0o700);
		expect(harnessContexts.map((context) => context.scratchDir)).toEqual([scratchDir]);
		const lines = await readTranscript(transcriptDir, session.id);
		expect(lines[1]).toMatchObject({
			message: { role: "system", content: "あなたはルナです。" },
		});
	});
});

describe("次の実行の用意", () => {
	it("ここまでの会話と同じ条件を提供元へ渡し、実行中と閉じた後は頼まない", async () => {
		const { runtime, faux, prepareRequest } = await setup();
		const running = Promise.withResolvers<undefined>();
		const release = Promise.withResolvers<undefined>();
		faux.setResponses([
			async () => {
				running.resolve(undefined);
				await release.promise;
				return fauxAssistantMessage("はい");
			},
		]);
		const session = runtime.open(spec());

		session.prepare();
		const run = session.run([input("やあ")]);
		await running.promise;
		session.prepare();
		expect(prepareRequest).toHaveBeenCalledOnce();
		release.resolve(undefined);
		await run;
		session.prepare();
		await session.close();
		session.prepare();

		expect(prepareRequest).toHaveBeenCalledTimes(2);
		expect(
			prepareRequest.mock.calls.map(([model, context]) => [
				model.id,
				context.messages.map(({ role }) => role),
			]),
		).toEqual([
			["faux-1", ["system"]],
			["faux-1", ["system", "user", "assistant"]],
		]);
		expect(prepareRequest.mock.calls[0]?.[2]).toMatchObject({
			sessionId: session.id,
			timeoutMs: 60_000,
		});
	});
});

describe("モデルと状態", () => {
	it("setModel は次のリクエストから効き、未知のモデルは拒否する", async () => {
		const { runtime, faux } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([capture(requests, "1"), capture(requests, "2")]);
		const session = runtime.open(spec());

		await session.run([input("1")]);
		session.setModel({ provider: "faux", model: "faux-2", thinking: "off" });
		await session.run([input("2")]);

		expect(requests.map((request) => request.model)).toEqual(["faux-1", "faux-2"]);
		expect(session.status().model).toEqual({ provider: "faux", model: "faux-2", thinking: "off" });
		expect(() => {
			session.setModel({ provider: "faux", model: "missing", thinking: "off" });
		}).toThrow("Unknown model: faux/missing");
	});

	it("listModels はカタログを AgentModel にし、open は未知のモデルを拒否する", async () => {
		const { runtime } = await setup();

		expect(runtime.listModels()).toEqual([
			{
				provider: "faux",
				model: "faux-1",
				displayName: "Faux One",
				supportedThinkingLevels: expect.arrayContaining(["off", "high"]),
			},
			{
				provider: "faux",
				model: "faux-2",
				displayName: "Faux Two",
				supportedThinkingLevels: ["off"],
			},
		]);
		expect(() =>
			runtime.open(spec({ model: { provider: "faux", model: "missing", thinking: "off" } })),
		).toThrow("Unknown model: faux/missing");
	});

	it("status は使用枠と開いているセッションを返す", async () => {
		const { runtime } = await setup();
		const session = runtime.open(spec());
		const usage = {
			status: "available",
			fetchedAt: NOW.toISOString(),
			planType: "plus",
			limits: [],
		} as const;

		runtime.setUsage("openai-codex", usage);

		expect(runtime.status()).toEqual({
			auth: "ready",
			subagents: [],
			usage: [
				{ provider: "claude-code", usage: null, lastError: null },
				{ provider: "openai-codex", usage, lastError: null },
				{ provider: "antigravity", usage: null, lastError: null },
			],
			lastFailure: null,
			sessions: [
				{
					id: session.id,
					kind: "conversation",
					label: "テスト会話",
					model: { provider: "faux", model: "faux-1", thinking: "off" },
					phase: "idle",
					phaseSince: NOW.toISOString(),
					retries: 0,
				},
			],
		});
	});

	it("使用枠の取得に失敗したら前の結果を残して失敗を添え、次に取得できたら消す", async () => {
		const { runtime } = await setup();
		const usage = { status: "unavailable", reason: "logged_out" } as const;
		const claude = () => runtime.status().usage.find((status) => status.provider === "claude-code");

		runtime.setUsage("claude-code", usage);
		runtime.setUsageError("claude-code", "timed out");

		expect(claude()).toEqual({
			provider: "claude-code",
			usage,
			lastError: { at: NOW.toISOString(), message: "timed out" },
		});

		runtime.setUsage("claude-code", usage);

		expect(claude()).toEqual({ provider: "claude-code", usage, lastError: null });
	});

	it("close 後は操作を拒否し、汎用ツールを片付けてセッション一覧から外す", async () => {
		const { runtime, harnessDispose } = await setup();
		const session = runtime.open(spec());

		await session.close();
		await session.close();

		expect(harnessDispose).toHaveBeenCalledTimes(1);
		expect(session.status().phase).toBe("closed");
		expect(runtime.status().sessions).toEqual([]);
		await expect(session.run([input("x")])).rejects.toBeInstanceOf(SessionClosedError);
		expect(() => {
			session.steer(input("x"));
		}).toThrow(SessionClosedError);
		expect(() => {
			session.setModel({ provider: "faux", model: "faux-2", thinking: "off" });
		}).toThrow(SessionClosedError);
	});

	it("実行中の close は中断してから閉じる", async () => {
		const { runtime, faux } = await setup({ retryDelaysMs: [60_000] });
		faux.setResponses([errorStep("fetch failed")]);
		const session = runtime.open(spec());

		const running = session.run([input("始めて")]);
		await waitForPhase(session, "retry_wait");
		await session.close();

		await expect(running).resolves.toEqual({ status: "aborted" });
		expect(session.status().phase).toBe("closed");
	});
});

describe("システムプロンプトの区画", () => {
	function sections(messages: readonly Message[]) {
		return messages.flatMap((message) => (message.role === "system" ? [message.sections] : []));
	}

	it("開いた時の区画を先頭に入れ、変わった区画だけを次の run の入力の前に差し替える", async () => {
		const { runtime, faux, transcriptDir } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([
			capture(requests, "1"),
			capture(requests, "2"),
			capture(requests, "3"),
			capture(requests, "4"),
		]);
		let current: Record<string, string> = { skills: "cron", luna: "ルナ" };
		const session = runtime.open(spec({ promptSections: () => current }));

		await session.run([input("A")]);
		await session.run([input("B")]);
		current = { skills: "cron, new", luna: "ルナ" };
		await session.run([input("C")]);
		current = { luna: "ルナ" };
		await session.run([input("D")]);

		const opened = { skills: "cron", luna: "ルナ" };
		expect(requests.map(({ context }) => sections(context.messages))).toEqual([
			[opened],
			[opened],
			[opened, { skills: "cron, new" }],
			[opened, { skills: "cron, new" }, { skills: null }],
		]);
		expect(requests[2]?.context.messages.map((message) => message.role)).toEqual([
			"system",
			"user",
			"assistant",
			"user",
			"assistant",
			"system",
			"user",
		]);
		await session.close();
		expect(
			(await readTranscript(transcriptDir, session.id)).filter((line) =>
				JSON.stringify(line).includes('"role":"system"'),
			),
		).toHaveLength(3);
	});

	it("実行の途中で変わった区画は、同じ実行の次のリクエストから届く", async () => {
		const { runtime, faux } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("create_skill", { value: "x" })], {
				stopReason: "toolUse",
			}),
			capture(requests, "できた"),
		]);
		let skills = "cron";
		const createSkill = tool("create_skill", async () => {
			skills = "cron, new";
			return { text: "ok", images: [], isError: false };
		});
		const session = runtime.open(
			spec({ tools: [createSkill], promptSections: () => ({ skills }) }),
		);

		await session.run([input("作って")]);

		const sent = requests[0]?.context.messages ?? [];
		expect(sent.map((message) => message.role)).toEqual([
			"system",
			"user",
			"assistant",
			"toolResult",
			"system",
		]);
		expect(sections(sent)).toEqual([{ skills: "cron" }, { skills: "cron, new" }]);
	});

	it("開き直すと、記録に残る古い差し替えより今の区画を優先する", async () => {
		const { runtime, faux } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([
			fauxAssistantMessage("1"),
			fauxAssistantMessage("2"),
			capture(requests, "3"),
		]);
		let skills = "v1";
		const live = () => spec({ promptSections: () => ({ skills }) });
		const first = runtime.open(live());
		await first.run([input("A")]);
		skills = "v2";
		await first.run([input("B")]);
		await first.close();

		skills = "v3";
		const restored = await runtime.restore(live(), first.id);
		await restored?.run([input("C")]);

		expect(sections(requests[0]?.context.messages ?? [])).toEqual([
			{ skills: "v3" },
			{ skills: "v2" },
			{ skills: "v3" },
		]);
	});
});

describe("記録からの再開", () => {
	function transcriptPath(transcriptDir: string, sessionId: string): string {
		return path.join(transcriptDir, formatLocalDate(NOW), `${sessionId}.jsonl`);
	}

	async function writeTranscript(
		transcriptDir: string,
		sessionId: string,
		records: readonly unknown[],
	): Promise<void> {
		const filePath = transcriptPath(transcriptDir, sessionId);
		await mkdir(path.dirname(filePath), { recursive: true });
		await writeFile(filePath, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
	}

	function messageRecord(message: unknown) {
		return { type: "message", at: NOW.toISOString(), message };
	}

	const openRecord = {
		type: "session_open",
		at: NOW.toISOString(),
		sessionId: "old",
		kind: "worker",
		label: "worker:1",
		model: { provider: "faux", model: "faux-1", thinking: "off" },
	};
	const oldSystem = { role: "system", content: "古い指示", timestamp: 1 };
	const lunaInput = (text: string) => ({
		role: "luna_input",
		kind: "worker_assignment",
		text,
		timestamp: 2,
	});

	it("閉じたセッションを同じIDで開き直し、今の指示と記録の会話で続け、同じ記録に追記する", async () => {
		const { runtime, faux, transcriptDir } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([fauxAssistantMessage("前半の返事"), capture(requests, "後半の返事")]);
		const first = runtime.open(spec());
		await first.run([input("前半")]);
		await first.close();

		const restored = await runtime.restore(spec({ systemPrompt: "新しい指示" }), first.id);
		const result = await restored?.run([input("後半")]);
		await restored?.close();

		expect(restored?.id).toBe(first.id);
		expect(result).toEqual({ status: "completed", finalText: "後半の返事" });
		const sent = requests[0]?.context.messages ?? [];
		expect(texts(sent, "system")).toEqual(["新しい指示"]);
		expect(texts(sent, "user").map((text) => text.split("\n").at(-2))).toEqual(["前半", "後半"]);
		expect(sent.map((message) => message.role)).toEqual(["system", "user", "assistant", "user"]);
		const lines = await readTranscript(transcriptDir, first.id);
		expect(lines.map((line) => line.type)).toEqual([
			"session_open",
			"message",
			"message",
			"message",
			"session_restore",
			"message",
			"message",
			"message",
		]);
	});

	it("別ファイルに保存した画像と、記録に直接書かれた以前の画像を戻す", async () => {
		const { runtime, faux, transcriptDir } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		const jpeg = { type: "image", data: "anBlZw==", mimeType: "image/jpeg" } as const;
		const look = tool("look", async () => ({ text: "", images: [jpeg], isError: false }));
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("look", { value: "a" }, { id: "call-1" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("見た"),
			capture(requests, "思い出した"),
			capture(requests, "これも思い出した"),
		]);
		const first = runtime.open(spec({ tools: [look] }));
		await first.run([input("見て")]);
		await first.close();
		const lines = await readTranscript(transcriptDir, first.id);
		await writeTranscript(transcriptDir, "inline", [
			openRecord,
			messageRecord(oldSystem),
			messageRecord(lunaInput("依頼")),
			messageRecord(
				fauxAssistantMessage([fauxToolCall("look", { value: "a" }, { id: "call-1" })], {
					stopReason: "toolUse",
				}),
			),
			messageRecord({
				role: "toolResult",
				toolCallId: "call-1",
				toolName: "look",
				content: [jpeg],
				isError: false,
				timestamp: 3,
			}),
		]);

		const restored = await runtime.restore(spec({ tools: [look] }), first.id);
		await restored?.run([input("何だった？")]);
		const inline = await runtime.restore(spec({ tools: [look] }), "inline");
		await inline?.run([input("何だった？")]);

		expect(JSON.stringify(lines)).not.toContain(jpeg.data);
		expect(
			requests.map((request) => toolResults(request.context.messages).map((m) => m.content)),
		).toEqual([[[jpeg]], [[jpeg]]]);
	});

	it("記録がなければ undefined を返し、開いたままのセッションは例外にする", async () => {
		const { runtime } = await setup();
		const session = runtime.open(spec());

		await expect(runtime.restore(spec(), "missing")).resolves.toBeUndefined();
		await expect(runtime.restore(spec(), session.id)).rejects.toThrow(
			`Agent session is still open: ${session.id}`,
		);
	});

	it("エラーで終わった応答と、末尾の結果のないツール呼び出しを戻さない", async () => {
		const { runtime, faux, transcriptDir } = await setup();
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([capture(requests, "続けます")]);
		const answered = fauxAssistantMessage(
			[fauxToolCall("look", { value: "a" }, { id: "call-1" })],
			{ stopReason: "toolUse" },
		);
		const unanswered = fauxAssistantMessage(
			[
				fauxToolCall("look", { value: "b" }, { id: "call-2" }),
				fauxToolCall("look", { value: "c" }, { id: "call-3" }),
			],
			{ stopReason: "toolUse" },
		);
		const result = (id: string) => ({
			role: "toolResult",
			toolCallId: id,
			toolName: "look",
			content: [{ type: "text", text: `結果${id}` }],
			isError: false,
			timestamp: 3,
		});
		await writeTranscript(transcriptDir, "old", [
			openRecord,
			messageRecord(oldSystem),
			messageRecord(lunaInput("依頼")),
			messageRecord(
				fauxAssistantMessage([], { stopReason: "error", errorMessage: "fetch failed" }),
			),
			messageRecord(answered),
			messageRecord(result("call-1")),
			messageRecord(unanswered),
			messageRecord(result("call-2")),
		]);

		const session = await runtime.restore(spec(), "old");
		await session?.run([input("再開", "worker_resume")]);

		const sent = requests[0]?.context.messages ?? [];
		expect(sent.map((message) => message.role)).toEqual([
			"system",
			"user",
			"assistant",
			"toolResult",
			"user",
		]);
		expect(toolResults(sent).map((message) => message.toolCallId)).toEqual(["call-1"]);
	});

	it("圧縮の引き継ぎを記録の要約から作り直し、開き直しを重ねても要約し直さない", async () => {
		const bigText = (label: string) => `${label}:${"あいうえお".repeat(12_000)}`;
		const { runtime, faux } = await setup({
			models: [{ id: "faux-1", contextWindow: 60_000 }],
			minReserveTokens: 50_000,
			keepRecentTokens: 1,
		});
		const requests: { context: TranscriptContext; model: string }[] = [];
		faux.setResponses([
			fauxAssistantMessage("了解1"),
			fauxAssistantMessage("要約"),
			errorStep("Invalid schema for function"),
			capture(requests, "了解2"),
			capture(requests, "了解3"),
		]);
		const first = runtime.open(spec());
		await first.run([input(bigText("A"))]);
		await first.run([input("C")]);
		await first.close();
		const second = await runtime.restore(spec(), first.id);
		await second?.run([input("D")]);
		await second?.close();

		const third = await runtime.restore(spec(), first.id);
		await third?.run([input("E")]);

		const beforeRestore = texts(requests[0]?.context.messages ?? [], "user");
		const [handoff, ...rest] = texts(requests[1]?.context.messages ?? [], "user");
		expect(handoff).toContain("<summary>\n要約\n</summary>");
		expect(handoff).toContain(`${first.id}.jsonl\n`);
		expect(handoff).toBe(beforeRestore[0]);
		expect(rest.map((text) => text.split("\n").at(-2))).toEqual(["C", "D", "E"]);
	});

	it("形式に合わない記録は例外にする", async () => {
		const { runtime, transcriptDir } = await setup();
		await writeTranscript(transcriptDir, "old", [
			openRecord,
			messageRecord(oldSystem),
			messageRecord({ role: "assistant", content: "壊れた" }),
		]);
		await writeTranscript(transcriptDir, "no-system", [
			openRecord,
			messageRecord(lunaInput("依頼")),
		]);
		await writeTranscript(transcriptDir, "unknown", [openRecord, { type: "mystery" }]);
		await writeTranscript(transcriptDir, "no-summary", [
			openRecord,
			messageRecord(oldSystem),
			messageRecord(lunaInput("依頼")),
			{ type: "compaction", at: NOW.toISOString(), firstKeptIndex: 1 },
		]);
		await appendFile(transcriptPath(transcriptDir, "unknown"), "");

		await expect(runtime.restore(spec(), "old")).rejects.toThrow("Invalid transcript message");
		await expect(runtime.restore(spec(), "no-system")).rejects.toThrow(
			"Transcript does not start with a system message",
		);
		await expect(runtime.restore(spec(), "no-summary")).rejects.toThrow(
			"Invalid transcript record at line 4",
		);
		await expect(runtime.restore(spec(), "unknown")).rejects.toThrow(
			"Invalid transcript record at line 2",
		);
	});
});
