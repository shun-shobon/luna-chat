import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Context } from "@deepseek-ai/cordis";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	getCurrentTools,
} from "@earendil-works/pi-ai";
import type { FauxResponseStep, TranscriptContext } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { PiAgentRuntime } from "../modules/agent/adapters/outbound/pi/pi-agent-runtime";
import type { HarnessToolContext } from "../modules/agent/adapters/outbound/pi/pi-agent-runtime";
import type { AnyPiAgentTool } from "../modules/agent/adapters/outbound/pi/pi-agent-session";
import type { AgentSession } from "../modules/agent/ports/outbound/agent-session-port";
import { createRecordingLogger } from "../modules/observability/testing/recording-logger";
import { createActivityTable } from "../modules/tool/application/activity-table";
import type { ToolOrigin } from "../modules/tool/domain/tool";
import { defineTool } from "../modules/tool/ports/tool-provider";
import type { ToolDefinition, ToolProvider } from "../modules/tool/ports/tool-provider";
import { createLunaContext } from "./context";

const NOW = new Date("2026-12-09T12:00:00+09:00");
const origin: ToolOrigin = { kind: "event", eventId: "event-1", eventType: "test.v1" };
const temporaryDirectories: string[] = [];
const openedSessions: AgentSession[] = [];

afterEach(async () => {
	await Promise.all(openedSessions.splice(0).map(async (session) => await session.close()));
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map(async (directory) => await rm(directory, { recursive: true, force: true })),
	);
});

type Request = Readonly<{ context: TranscriptContext }>;

describe("セッションのツールと登録所", () => {
	it("run の途中で読み込んだプラグインのツールは、その run では見せず、次の run で後ろに宣言する", async () => {
		const harness = await createHarness();
		const requests: Request[] = [];
		let loaded = false;
		harness.root.tools.register(
			provider([
				echoTool("load_tool", async () => {
					await harness.root.plugin(toolPlugin("late", provider([echoTool("late_tool")])));
					loaded = true;
					return null;
				}),
			]),
			{ profiles: ["event"] },
		);
		harness.faux.setResponses([
			callTool("load_tool"),
			capture(requests, "読み込んだ"),
			capture(requests, "使える"),
		]);
		const session = harness.open();

		await session.run([{ kind: "test", text: "読み込んで" }]);
		await session.run([{ kind: "test", text: "次" }]);

		expect(loaded).toBe(true);
		const [duringRun, nextRun] = requests.map((request) => request.context);
		expect(toolNames(duringRun)).toEqual(["load_tool", "harness_tool"]);
		expect(toolNames(nextRun)).toEqual(["load_tool", "harness_tool", "late_tool"]);
		const [head, update] = systemMessages(nextRun);
		expect(JSON.stringify(head)).toBe(JSON.stringify(systemMessages(duringRun)[0]));
		expect(update?.toolsAdded?.map((declared) => declared.name)).toEqual(["late_tool"]);
	});

	it("run の途中で外したプラグインのツールは、古い一覧から呼ばれるとエラー結果を返し、次の run で toolsRemoved になる", async () => {
		const harness = await createHarness();
		const requests: Request[] = [];
		const executed: string[] = [];
		const fiber = await harness.root.plugin(
			toolPlugin(
				"removable",
				provider([
					echoTool("gone_tool", async () => {
						executed.push("gone_tool");
						return null;
					}),
				]),
			),
		);
		harness.root.tools.register(
			provider([
				echoTool("unload_tool", async () => {
					await fiber.dispose();
					return null;
				}),
			]),
			{ profiles: ["event"] },
		);
		harness.faux.setResponses([
			callTool("unload_tool"),
			callTool("gone_tool"),
			capture(requests, "外れた"),
			capture(requests, "次"),
		]);
		const session = harness.open();

		await session.run([{ kind: "test", text: "外して" }]);
		await session.run([{ kind: "test", text: "次" }]);

		const [duringRun, nextRun] = requests.map((request) => request.context);
		expect(executed).toEqual([]);
		expect(toolNames(duringRun)).toEqual(["gone_tool", "unload_tool", "harness_tool"]);
		expect(
			(duringRun?.messages ?? []).flatMap((message) =>
				message.role === "toolResult" && message.toolName === "gone_tool"
					? [{ content: message.content, isError: message.isError }]
					: [],
			),
		).toEqual([
			{
				content: [{ type: "text", text: "Tool gone_tool is no longer available." }],
				isError: true,
			},
		]);
		expect(toolNames(nextRun)).toEqual(["unload_tool", "harness_tool"]);
		expect(systemMessages(nextRun).at(-1)?.toolsRemoved).toEqual([{ name: "gone_tool" }]);
	});

	it("同じ構成なら登録順や遅延ツールの有無によらず、セッション冒頭の system とツールが同じバイト列になる", async () => {
		const alpha = provider([echoTool("alpha"), echoTool("delta")]);
		const beta = provider([echoTool("charlie"), echoTool("bravo")]);
		const lazy = provider([echoTool("lazy")]);

		const heads = [
			await openingSystem([alpha, beta], []),
			await openingSystem([beta, alpha], []),
			await openingSystem([beta, alpha], [lazy]),
		];

		expect(new Set(heads).size).toBe(1);
		expect(JSON.parse(heads[0] ?? "{}")).toMatchObject({
			toolsAdded: [
				{ name: "alpha" },
				{ name: "bravo" },
				{ name: "charlie" },
				{ name: "delta" },
				{ name: "harness_tool" },
			],
		});
	});
});

// 登録してからセッションを開き、最初のリクエストの先頭の system を JSON にして返す。
async function openingSystem(
	providers: readonly ToolProvider[],
	deferred: readonly ToolProvider[],
): Promise<string> {
	const harness = await createHarness();
	for (const registered of providers) {
		harness.root.tools.register(registered, { profiles: ["event"] });
	}
	for (const registered of deferred) {
		harness.root.tools.register(registered, { profiles: ["event"], deferred: true });
	}
	const requests: Request[] = [];
	harness.faux.setResponses([capture(requests, "ok")]);

	await harness.open().run([{ kind: "test", text: "やあ" }]);

	// 一時ディレクトリはセッションごとに違うため、そこだけを揃えて比べる。
	const [scratchDir] = harness.scratchDirs;
	if (scratchDir === undefined) throw new Error("scratch directory was not created");
	return JSON.stringify(systemMessages(requests[0]?.context)[0]).replaceAll(
		scratchDir,
		"<scratch>",
	);
}

async function createHarness() {
	const root = await createLunaContext({
		log: { level: "info", now: () => NOW, destination: { write: () => undefined } },
	});
	const faux = fauxProvider({ models: [{ id: "faux-1", name: "Faux One" }] });
	const models = createModels();
	models.setProvider(faux.provider);
	const transcriptDir = await mkdtemp(path.join(tmpdir(), "luna-session-tools-"));
	temporaryDirectories.push(transcriptDir);
	const scratchDirs: string[] = [];
	const harnessTool: AnyPiAgentTool = {
		name: "harness_tool",
		label: "harness_tool",
		description: "A harness tool.",
		parameters: { type: "object", properties: {} },
		execute: async () => ({ content: [], details: undefined }),
	};
	const runtime = new PiAgentRuntime({
		models,
		transcriptDir,
		scratchRoot: path.join(transcriptDir, "scratch"),
		retryDelaysMs: [],
		requestTimeoutMs: 60_000,
		compaction: {
			model: { provider: "faux", model: "faux-1", thinking: "off" },
			reserveTokens: 16_384,
			keepRecentTokens: 20_000,
		},
		createHarnessTools: (_spec, context: HarnessToolContext) => {
			scratchDirs.push(context.scratchDir);
			return {
				tools: [harnessTool],
				background: { count: () => 0, stopAll: async () => undefined },
				dispose: async () => undefined,
			};
		},
		hasCredentials: () => true,
		logger: createRecordingLogger(),
		now: () => NOW,
	});

	const open = (): AgentSession => {
		const activities = createActivityTable();
		const bound = root.tools.bind("event", { ownerId: "owner-1", origin, activities });
		const session = runtime.open({
			kind: "event",
			label: "test",
			cwd: transcriptDir,
			systemPrompt: "あなたはルナです。",
			model: { provider: "faux", model: "faux-1", thinking: "off" },
			tools: () => bound.current(),
			harnessTools: [],
			fastMode: () => false,
			activities,
		});
		openedSessions.push(session);
		return session;
	};

	return { root, faux, open, scratchDirs };
}

function capture(requests: Request[], text: string): FauxResponseStep {
	return (context) => {
		requests.push({ context });
		return fauxAssistantMessage(text);
	};
}

function callTool(name: string): FauxResponseStep {
	return fauxAssistantMessage([fauxToolCall(name, { value: "x" })], { stopReason: "toolUse" });
}

function toolNames(context: TranscriptContext | undefined): string[] {
	return getCurrentTools(context?.messages ?? []).map((declared) => declared.name);
}

function systemMessages(context: TranscriptContext | undefined) {
	return (context?.messages ?? []).flatMap((message) =>
		message.role === "system" ? [message] : [],
	);
}

function toolPlugin(name: string, toolProvider: ToolProvider) {
	return {
		name,
		inject: ["tools"],
		apply: (ctx: Context) => {
			ctx.tools.register(toolProvider, { profiles: ["event"] });
		},
	};
}

function echoTool(
	name: string,
	execute: (input: { value: string }) => Promise<unknown> = async () => null,
): ToolDefinition {
	return defineTool({
		name,
		description: `Echo by ${name}.`,
		inputSchema: z.strictObject({ value: z.string().min(1) }),
		parseInput: (input) => input,
		execute,
		describeTarget: (input) => ({ value: input.value }),
	});
}

function provider(definitions: readonly ToolDefinition[]): ToolProvider {
	return { definitions, release: async () => {} };
}
