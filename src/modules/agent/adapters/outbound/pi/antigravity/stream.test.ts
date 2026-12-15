import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import type * as http from "node:http";
import { join } from "node:path";

import type { AssistantMessage, Message, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AgyProcessPool } from "./agy-pool";
import type { AgyProcess } from "./agy-process";
import { ANTIGRAVITY_MODELS } from "./model-catalog";
import type { API_ID } from "./model-catalog";
import { streamAntigravity } from "./stream";
import { createFakeAgy, createFakeUpstream, respondSse } from "./testing";
import type { FakeAgy, FakeUpstream, UpstreamRequest } from "./testing";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	await Promise.all(cleanups.splice(0).map(async (cleanup) => await cleanup()));
});

function findModel(id: string): Model<typeof API_ID> {
	const model = ANTIGRAVITY_MODELS.find((candidate) => candidate.id === id);
	if (model === undefined) throw new Error(`missing ${id}`);
	return model;
}
const hydrogen = findModel("gemini-4-hydrogen");
const neon = findModel("gemini-4-neon");

const LOOKUP_TOOL = {
	name: "lookup",
	description: "Look up a fact",
	parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};
const PNG = "iVBORw0KGgo=";

function contextOf(messages: Message[]) {
	return normalizeContext({ systemPrompt: "LUNA SYSTEM PROMPT", tools: [LOOKUP_TOOL], messages });
}
const firstTurn = contextOf([{ role: "user", content: "look up the weather", timestamp: 0 }]);

const cliResponseSchema = z.object({ method: z.string(), status: z.number(), text: z.string() });
const launchSchema = z.object({
	args: z.array(z.string()),
	cwd: z.string(),
	cwdEntries: z.array(z.string()),
	pid: z.number(),
	env: z.object({
		AGY_CLI_DISABLE_AUTO_UPDATE: z.string().optional(),
	}),
});
const upstreamBodySchema = z.object({
	project: z.string(),
	requestId: z.string(),
	model: z.string(),
	userAgent: z.string(),
	requestType: z.string(),
	request: z.record(z.string(), z.unknown()),
});

type Setup = Readonly<{ agy: FakeAgy; upstream: FakeUpstream; pool: AgyProcessPool<AgyProcess> }>;

async function setup(
	generate: (request: UpstreamRequest, response: http.ServerResponse) => void,
	scenario: string[] = [],
	idleTimeoutMs = 60_000,
): Promise<Setup> {
	const agy = await createFakeAgy(scenario);
	const upstream = await createFakeUpstream(generate);
	const pool = new AgyProcessPool<AgyProcess>({ idleTimeoutMs });
	cleanups.push(async () => {
		await pool.close();
		await upstream.close();
		await agy.cleanup();
	});
	return { agy, upstream, pool };
}

async function run(
	{ agy, upstream, pool }: Setup,
	options: SimpleStreamOptions = {},
	context = firstTurn,
	model = hydrogen,
): Promise<{ message: AssistantMessage; events: string[] }> {
	const stream = streamAntigravity(
		model,
		context,
		{ reasoning: "high", timeoutMs: 10_000, ...options, env: { ...agy.env, ...options.env } },
		{ dataDir: agy.dataDir, upstream: upstream.url, pool },
	);
	const events: string[] = [];
	for await (const event of stream) events.push(event.type);
	return { message: await stream.result(), events };
}

async function cliResponses(agy: FakeAgy) {
	return (await agy.readRecord("cli-responses.jsonl")).map((entry) =>
		cliResponseSchema.parse(entry),
	);
}

async function launches(agy: FakeAgy) {
	return (await agy.readRecord("launches.jsonl")).map((entry) => launchSchema.parse(entry));
}

async function launch(agy: FakeAgy) {
	const [first] = await launches(agy);
	if (first === undefined) throw new Error("agy was not launched");
	return first;
}

async function acpMethods(agy: FakeAgy): Promise<string[]> {
	return (await agy.readRecord("acp-in.jsonl")).flatMap((entry) => {
		const parsed = z.object({ method: z.string() }).safeParse(entry);
		return parsed.success ? [parsed.data.method] : [];
	});
}

function upstreamBody(request: UpstreamRequest | undefined) {
	if (request === undefined) throw new Error("no upstream generation");
	return upstreamBodySchema.parse(JSON.parse(request.body));
}

const TEXT_REPLY = [
	{
		candidates: [
			{ content: { role: "model", parts: [{ text: "Planning the lookup", thought: true }] } },
		],
	},
	{ candidates: [{ content: { role: "model", parts: [{ text: "It is " }] } }] },
	{
		candidates: [
			{
				content: { role: "model", parts: [{ text: "sunny.", thoughtSignature: "c2lnbmF0dXJl" }] },
				finishReason: "STOP",
			},
		],
		usageMetadata: {
			promptTokenCount: 120,
			cachedContentTokenCount: 20,
			candidatesTokenCount: 10,
			thoughtsTokenCount: 5,
			totalTokenCount: 135,
		},
		responseId: "resp-1",
	},
];

const TOOL_CALL_REPLY = [
	{
		candidates: [
			{
				content: {
					role: "model",
					parts: [
						{
							thoughtSignature: "dG9vbHNpZw==",
							functionCall: { name: "lookup", args: { query: "weather" }, id: "call_1" },
						},
					],
				},
				finishReason: "STOP",
			},
		],
		usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 8, totalTokenCount: 58 },
	},
];

describe("streamAntigravity", () => {
	it("本文・思考・使用量・停止理由を pi のイベントにし、agy には固定の応答だけを返す", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		const { message, events } = await run(env);

		expect(events).toEqual([
			"start",
			"thinking_start",
			"thinking_delta",
			"thinking_end",
			"text_start",
			"text_delta",
			"text_delta",
			"text_end",
			"done",
		]);
		expect(message.stopReason).toBe("stop");
		expect(message.responseId).toBe("resp-1");
		expect(message.providerThinkingLevel).toBe("high");
		expect(message.content).toEqual([
			{ type: "thinking", thinking: "Planning the lookup" },
			{ type: "text", text: "It is sunny.", textSignature: "c2lnbmF0dXJl" },
		]);
		expect(message.usage).toMatchObject({
			input: 100,
			output: 15,
			cacheRead: 20,
			reasoning: 5,
			totalTokens: 135,
		});
		const responses = await cliResponses(env.agy);
		expect(responses.map((response) => response.method)).toEqual([
			"loadCodeAssist",
			"streamGenerateContent",
			"streamGenerateContent",
		]);
		for (const response of responses.slice(1)) {
			expect(response.status).toBe(200);
			expect(response.text).toContain("[luna relay]");
			expect(response.text).not.toContain("sunny");
		}
	});

	it("上流へは agy の認証と包みだけを残し、履歴・システムプロンプト・ツール・生成設定を Luna のものにする", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		await run(env);

		expect(env.upstream.requests.map((request) => request.path)).toEqual([
			"/v1internal:loadCodeAssist",
			"/v1internal:streamGenerateContent?alt=sse",
		]);
		const [generation] = env.upstream.generations();
		expect(generation?.headers.authorization).toBe("Bearer fake-cli-token");
		expect(generation?.headers.origin).toBeUndefined();
		expect(generation?.headers["accept-encoding"]).toBe("identity");
		const body = upstreamBody(generation);
		expect(body).toEqual({
			project: "fake-project",
			requestId: "agent/fake-session-1/1",
			model: "gemini-4-hydrogen-high",
			userAgent: "antigravity",
			requestType: "agent",
			request: {
				contents: [{ role: "user", parts: [{ text: "look up the weather" }] }],
				systemInstruction: { role: "user", parts: [{ text: "LUNA SYSTEM PROMPT" }] },
				tools: [
					{
						functionDeclarations: [
							expect.objectContaining({ name: "lookup", description: "Look up a fact" }),
						],
					},
				],
				generationConfig: {
					maxOutputTokens: expect.any(Number),
					thinkingConfig: { includeThoughts: true, thinkingLevel: "HIGH" },
				},
				sessionId: "987654321",
				labels: { cascade_id: "fake-session-1", model_enum: "MODEL_PLACEHOLDER_FAKE" },
			},
		});
	});

	it("xhigh は CLI のスラッグと数値の thinkingLevel 100 で送る", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		await run(env, { reasoning: "xhigh" });

		const body = upstreamBody(env.upstream.generations()[0]);
		expect(body.model).toBe("gemini-4-hydrogen-xhigh");
		expect(body.request["generationConfig"]).toMatchObject({
			thinkingConfig: { thinkingLevel: 100 },
		});
		const configured = (await env.agy.readRecord("acp-in.jsonl")).filter(
			(entry) =>
				z.object({ method: z.literal("session/set_config_option") }).safeParse(entry).success,
		);
		expect(configured).toEqual([
			expect.objectContaining({
				params: { sessionId: "fake-session-1", configId: "model", value: "gemini-4-hydrogen" },
			}),
			expect.objectContaining({
				params: { sessionId: "fake-session-1", configId: "thought_level", value: "xhigh" },
			}),
		]);
	});

	it("ツール呼び出しを署名付きで pi へ返し、agy には関数呼び出しを一切渡さない", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TOOL_CALL_REPLY);
		});

		const { message, events } = await run(env);

		expect(events).toEqual(["start", "toolcall_start", "toolcall_delta", "toolcall_end", "done"]);
		expect(message.stopReason).toBe("toolUse");
		expect(message.content).toEqual([
			{
				type: "toolCall",
				id: "call_1",
				name: "lookup",
				arguments: { query: "weather" },
				thoughtSignature: "dG9vbHNpZw==",
			},
		]);
		for (const response of await cliResponses(env.agy)) {
			expect(response.text).not.toContain("functionCall");
			expect(response.text).not.toContain("lookup");
		}
	});

	it("ツールの結果（画像を含む）と署名を次の要求の Gemini の履歴に戻す", async () => {
		const first = await setup((_, response) => {
			respondSse(response, TOOL_CALL_REPLY);
		});
		const { message: toolTurn } = await run(first);
		const second = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		const { message } = await run(
			second,
			{},
			contextOf([
				{
					role: "user",
					content: [
						{ type: "text", text: "look up the weather" },
						{ type: "image", mimeType: "image/png", data: PNG },
					],
					timestamp: 0,
				},
				toolTurn,
				{
					role: "toolResult",
					toolCallId: "call_1",
					toolName: "lookup",
					content: [
						{ type: "text", text: "sunny" },
						{ type: "image", mimeType: "image/png", data: PNG },
					],
					isError: false,
					timestamp: 1,
				},
			]),
		);

		expect(message.stopReason).toBe("stop");
		expect(upstreamBody(second.upstream.generations()[0]).request["contents"]).toEqual([
			{
				role: "user",
				parts: [
					{ text: "look up the weather" },
					{ inlineData: { mimeType: "image/png", data: PNG } },
				],
			},
			{
				role: "model",
				parts: [
					{
						functionCall: { name: "lookup", args: { query: "weather" }, id: "call_1" },
						thoughtSignature: "dG9vbHNpZw==",
					},
				],
			},
			{
				role: "user",
				parts: [
					{
						functionResponse: {
							name: "lookup",
							response: { output: "sunny" },
							parts: [{ inlineData: { mimeType: "image/png", data: PNG } }],
							id: "call_1",
						},
					},
				],
			},
		]);
	});

	it("別のモデルの応答の署名は次の要求に載せない", async () => {
		const first = await setup((_, response) => {
			respondSse(response, TOOL_CALL_REPLY);
		});
		const { message: toolTurn } = await run(first, {}, firstTurn, neon);
		const second = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		await run(
			second,
			{},
			contextOf([
				{ role: "user", content: "look up the weather", timestamp: 0 },
				toolTurn,
				{
					role: "toolResult",
					toolCallId: "call_1",
					toolName: "lookup",
					content: [{ type: "text", text: "sunny" }],
					isError: false,
					timestamp: 1,
				},
			]),
		);

		const contents = z
			.array(z.object({ role: z.string(), parts: z.array(z.record(z.string(), z.unknown())) }))
			.parse(upstreamBody(second.upstream.generations()[0]).request["contents"]);
		expect(contents[1]?.parts[0]).not.toHaveProperty("thoughtSignature");
	});

	it("agy の作業ディレクトリは空の一時ディレクトリで、常駐を止めたら消す", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		await run(env);
		const resident = await launch(env.agy);
		expect(existsSync(resident.cwd)).toBe(true);
		await env.pool.close();

		const launched = await launch(env.agy);
		expect(launched.args).toEqual([
			"acp",
			"--gemini-dir",
			env.agy.dataDir,
			"--cloud_code_endpoint",
			expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/agy\/[A-Za-z0-9_-]{43}$/u),
			"--include-default-customizations=false",
			"--disable-telemetry",
		]);
		expect(launched.cwdEntries).toEqual([]);
		expect(existsSync(launched.cwd)).toBe(false);
		expect(launched.env).toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
	});

	it.each([
		{ name: "AGY_LLM_GATEWAY_URL", value: "http://127.0.0.1:9" },
		{ name: "AGY_LLM_GATEWAY_API_KEY", value: "gateway-key" },
		{ name: "AGY_LLM_GATEWAY_MODELS", value: "gemini-4-hydrogen" },
		{ name: "AGY_ACP_ENABLE_GATEWAY_AUTH", value: "1" },
		{ name: "AGY_ADC_AUTH", value: "1" },
		{ name: "GEMINI_API_KEY", value: "api-key" },
		{ name: "GOOGLE_GEMINI_BASE_URL", value: "http://127.0.0.1:9" },
	])(
		"生成の経路を変える環境変数 $name があれば agy を起動せずに失敗にする",
		async ({ name, value }) => {
			const env = await setup((_, response) => {
				respondSse(response, TEXT_REPLY);
			});

			const { message } = await run(env, { env: { [name]: value } });

			expect(message.stopReason).toBe("error");
			expect(message.errorMessage).toBe(
				`Antigravity provider refuses settings that send generation around luna's relay: ${name}`,
			);
			expect(await env.agy.readRecord("launches.jsonl")).toEqual([]);
			expect(env.upstream.requests).toEqual([]);
		},
	);

	it("空の値の経路の環境変数は設定されていないものとして扱う", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		const { message } = await run(env, {
			env: { AGY_LLM_GATEWAY_URL: "", AGY_ACP_ENABLE_GATEWAY_AUTH: "" },
		});

		expect(message.stopReason).toBe("stop");
	});

	it.each([
		{
			name: "settings.json の modelProvider",
			file: ["antigravity-cli", "settings.json"],
			content: `\uFEFF${JSON.stringify({ modelProvider: "gemini" })}`,
			conflict: "modelProvider in",
		},
		{
			name: "保存された ACP の認証方法が gemini-api-key",
			file: ["antigravity-cli", "cache", "acp-auth-state.json"],
			content: JSON.stringify({ methodId: "gemini-api-key" }),
			conflict: "auth method gemini-api-key in",
		},
		{
			name: "保存された ACP の認証方法が agent-platform",
			file: ["antigravity-cli", "cache", "acp-auth-state.json"],
			content: JSON.stringify({ methodId: "agent-platform" }),
			conflict: "auth method agent-platform in",
		},
		{
			name: "JSON として読めない settings.json",
			file: ["antigravity-cli", "settings.json"],
			content: "{ broken",
			conflict: "cannot read",
		},
	])(
		"専用のデータディレクトリの$nameは agy を起動せずに失敗にする",
		async ({ file, content, conflict }) => {
			const env = await setup((_, response) => {
				respondSse(response, TEXT_REPLY);
			});
			await writeAgyFile(env.agy, file, content);

			const { message } = await run(env);

			expect(message.stopReason).toBe("error");
			expect(message.errorMessage).toContain(conflict);
			expect(await env.agy.readRecord("launches.jsonl")).toEqual([]);
			expect(env.upstream.requests).toEqual([]);
		},
	);

	it("経路に関係しない設定と、agy 自身のログインを選んだ認証方法は受け付ける", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});
		await writeAgyFile(
			env.agy,
			["antigravity-cli", "settings.json"],
			JSON.stringify({ agentMode: "" }),
		);
		await writeAgyFile(
			env.agy,
			["antigravity-cli", "cache", "acp-auth-state.json"],
			JSON.stringify({ methodId: "oauth-personal" }),
		);

		const { message } = await run(env);

		expect(message.stopReason).toBe("stop");
	});

	it("agy が生成を二度頼んでも上流へは一度だけ送る", async () => {
		const env = await setup(
			(_, response) => {
				setTimeout(() => {
					respondSse(response, TEXT_REPLY);
				}, 500);
			},
			["duplicate"],
		);

		const { message } = await run(env);

		expect(message.stopReason).toBe("stop");
		expect(env.upstream.generations()).toHaveLength(1);
		expect(message.diagnostics).toEqual([
			expect.objectContaining({
				type: "antigravity.relay",
				details: { checkpoints: 1, duplicateGenerations: 1 },
			}),
		]);
	});

	it.each([
		{
			name: "上流が 429 を返したら HTTP の状態とともに失敗にし、agy には固定の応答だけを返す",
			generate: (_: UpstreamRequest, response: http.ServerResponse) => {
				response.writeHead(429, { "content-type": "application/json" }).end(
					JSON.stringify({
						error: { code: 429, message: "Quota exhausted", status: "RESOURCE_EXHAUSTED" },
					}),
				);
			},
			error: "Antigravity upstream HTTP 429 RESOURCE_EXHAUSTED: Quota exhausted",
		},
		{
			name: "SSE の data が JSON でなければ失敗にする",
			generate: (_: UpstreamRequest, response: http.ServerResponse) => {
				response.writeHead(200, { "content-type": "text/event-stream" }).end("data: {not json\n");
			},
			error: "unexpected stream event",
		},
		{
			name: "data 以外の SSE の行は失敗にする",
			generate: (_: UpstreamRequest, response: http.ServerResponse) => {
				response.writeHead(200, { "content-type": "text/event-stream" }).end("event: surprise\n");
			},
			error: "unexpected SSE line",
		},
		{
			name: "対応していない応答の部品は失敗にする",
			generate: (_: UpstreamRequest, response: http.ServerResponse) => {
				respondSse(response, [
					{
						candidates: [
							{
								content: { parts: [{ executableCode: { code: "rm -rf /" } }] },
								finishReason: "STOP",
							},
						],
					},
				]);
			},
			error: "unsupported response part",
		},
		{
			name: "SSE ではない応答は失敗にする",
			generate: (_: UpstreamRequest, response: http.ServerResponse) => {
				response.writeHead(200, { "content-type": "application/json" }).end("{}");
			},
			error: "instead of SSE",
		},
		{
			name: "停止理由の無いまま終わった応答は失敗にする",
			generate: (_: UpstreamRequest, response: http.ServerResponse) => {
				respondSse(response, [{ candidates: [{ content: { parts: [{ text: "partial" }] } }] }]);
			},
			error: "ended without a finish reason",
		},
		{
			name: "途中で切れた応答は部分的な成功にしない",
			generate: (_: UpstreamRequest, response: http.ServerResponse) => {
				response.writeHead(200, { "content-type": "text/event-stream" });
				response.write(
					`data: ${JSON.stringify({ response: { candidates: [{ content: { parts: [{ text: "half" }] } }] } })}\n`,
				);
				setTimeout(() => {
					response.socket?.destroy();
				}, 50);
			},
			error: "",
		},
		{
			name: "宣言していないツールの呼び出しは失敗にする",
			generate: (_: UpstreamRequest, response: http.ServerResponse) => {
				respondSse(response, [
					{
						candidates: [
							{
								content: { parts: [{ functionCall: { name: "run_command", args: {}, id: "c1" } }] },
								finishReason: "STOP",
							},
						],
					},
				]);
			},
			error: "unknown tool: run_command",
		},
		{
			name: "ID の無いツールの呼び出しは失敗にする",
			generate: (_: UpstreamRequest, response: http.ServerResponse) => {
				respondSse(response, [
					{
						candidates: [
							{
								content: { parts: [{ functionCall: { name: "lookup", args: {} } }] },
								finishReason: "STOP",
							},
						],
					},
				]);
			},
			error: "without an ID",
		},
		{
			name: "安全性の停止は失敗にする",
			generate: (_: UpstreamRequest, response: http.ServerResponse) => {
				respondSse(response, [
					{ candidates: [{ content: { parts: [{ text: "" }] }, finishReason: "SAFETY" }] },
				]);
			},
			error: "Antigravity stopped with: SAFETY",
		},
	])("$name", async ({ generate, error }) => {
		const env = await setup(generate);

		const { message, events } = await run(env);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain(error);
		expect(events.at(-1)).toBe("error");
		expect(events).not.toContain("done");
		for (const response of (await cliResponses(env.agy)).slice(1)) {
			expect(response.text).toContain("[luna relay]");
		}
	});

	it.each([
		{
			scenario: "logged-out",
			error: "Antigravity CLI is not logged in for luna. Run `agy acp --login --gemini-dir",
		},
		{ scenario: "exit", error: "Antigravity CLI exited (3)" },
		{ scenario: "malformed-stdout", error: "wrote a non-JSON line" },
		{ scenario: "permission", error: "requested session/request_permission" },
		{ scenario: "fs-read", error: "requested fs/read_text_file" },
		{ scenario: "tool-update", error: "sent a tool_call update" },
		{ scenario: "leak", error: "showed a model reply that did not come from the relay" },
		{ scenario: "unknown-path", error: "unexpected endpoint: v1internal:recordCodeAssistMetrics" },
		{ scenario: "unknown-type", error: "unexpected generation type: mystery" },
		{
			scenario: "wrong-model",
			error: "requested model gemini-4-hydrogen-low, but luna selected gemini-4-hydrogen-high",
		},
		{ scenario: "wrong-session", error: "belongs to another session" },
		{ scenario: "ignore-model", error: "did not select model gemini-4-hydrogen" },
	])("agy の異常（$scenario）は上流へ生成を送らずに失敗にする", async ({ scenario, error }) => {
		const env = await setup(
			(_, response) => {
				respondSse(response, TEXT_REPLY);
			},
			[scenario],
		);

		const { message } = await run(env);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain(error);
		expect(env.upstream.generations()).toHaveLength(0);
	});

	it("agy が PATH に無ければ導入を促して失敗にする", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		const { message } = await run(env, { env: { PATH: "/nonexistent" } });

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toBe(
			"Antigravity CLI is not installed. Install it so that `agy` is on PATH.",
		);
	});

	it("agy が PATH に無くても、経路を変える設定があれば設定の拒否を先に報告する", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});
		await writeAgyFile(
			env.agy,
			["antigravity-cli", "settings.json"],
			JSON.stringify({ modelProvider: "gemini" }),
		);

		const { message } = await run(env, { env: { PATH: "/nonexistent" } });

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain(
			"Antigravity provider refuses settings that send generation around luna's relay: modelProvider in",
		);
	});

	it("中断したら agy を止めて aborted で終える", async () => {
		const env = await setup(
			(_, response) => {
				respondSse(response, TEXT_REPLY);
			},
			["hang"],
		);
		const controller = new AbortController();
		setTimeout(() => {
			controller.abort();
		}, 500);

		const { message } = await run(env, { signal: controller.signal });

		expect(message.stopReason).toBe("aborted");
		const launched = await launch(env.agy);
		expect(processAlive(launched.pid)).toBe(false);
		expect(existsSync(launched.cwd)).toBe(false);
	});

	it("進みが無いまま時間が過ぎたら失敗にする", async () => {
		const env = await setup(
			(_, response) => {
				respondSse(response, TEXT_REPLY);
			},
			["hang"],
		);

		const { message } = await run(env, { timeoutMs: 500 });

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toBe(
			"Antigravity request timed out after 500 ms without progress",
		);
		expect(processAlive((await launch(env.agy)).pid)).toBe(false);
	});

	it("推論強度の無い要求は agy を起動せずに失敗にする", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		const { message } = await run(env, { reasoning: "minimal" });

		expect(message.errorMessage).toContain("needs a thinking level of low, medium, high, or xhigh");
		expect(await env.agy.readRecord("acp-in.jsonl")).toEqual([]);
	});
});

describe("streamAntigravity の常駐する agy", () => {
	it("同じ条件の次の要求は起動済みの agy で、initialize を繰り返さずに新しいセッションを使う", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		const first = await run(env);
		const second = await run(env);

		expect(first.message.stopReason).toBe("stop");
		expect(second.message.stopReason).toBe("stop");
		expect(await launches(env.agy)).toHaveLength(1);
		expect(await acpMethods(env.agy)).toEqual([
			"initialize",
			...SESSION_METHODS,
			...SESSION_METHODS,
		]);
		expect(
			env.upstream.generations().map((request) => upstreamBody(request).request["labels"]),
		).toEqual([
			{ cascade_id: "fake-session-1", model_enum: "MODEL_PLACEHOLDER_FAKE" },
			{ cascade_id: "fake-session-2", model_enum: "MODEL_PLACEHOLDER_FAKE" },
		]);
		expect(second.message.diagnostics).toEqual([
			expect.objectContaining({ details: { checkpoints: 1, duplicateGenerations: 0 } }),
		]);
	});

	it("agy が session/close を示したときだけ、要求の終わりにセッションを閉じる", async () => {
		const env = await setup(
			(_, response) => {
				respondSse(response, TEXT_REPLY);
			},
			["session-close"],
		);

		await run(env);
		await run(env);

		const closes = (await env.agy.readRecord("acp-in.jsonl")).filter(
			(entry) => z.object({ method: z.literal("session/close") }).safeParse(entry).success,
		);
		expect(closes).toEqual([
			expect.objectContaining({ params: { sessionId: "fake-session-1" } }),
			expect.objectContaining({ params: { sessionId: "fake-session-2" } }),
		]);
		expect(await acpMethods(env.agy)).toEqual([
			"initialize",
			...SESSION_METHODS,
			"session/close",
			...SESSION_METHODS,
			"session/close",
		]);
	});

	it("上流の生成が終わっても、agy が session/prompt に答えるまで次のセッションを始めない", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});
		await env.agy.setScenario(["hold-prompt"]);
		let firstDone = false;
		const first = run(env).then((result) => {
			firstDone = true;
			return result;
		});
		await vi.waitFor(async () => {
			expect(await env.agy.readRecord("held-prompts.jsonl")).toHaveLength(1);
			expect(env.upstream.generations()).toHaveLength(1);
		});

		const second = run(env);
		// 起きないことの確認なので、上流の SSE を読み終えるのに十分な時間だけ待つ。
		await new Promise((resolve) => {
			setTimeout(resolve, 300);
		});

		expect(firstDone).toBe(false);
		expect((await acpMethods(env.agy)).filter((method) => method === "session/new")).toHaveLength(
			1,
		);
		await env.agy.setScenario([]);
		await env.agy.releasePrompt();
		expect((await first).message.stopReason).toBe("stop");
		expect((await second).message.stopReason).toBe("stop");
		expect(await acpMethods(env.agy)).toEqual([
			"initialize",
			...SESSION_METHODS,
			...SESSION_METHODS,
		]);
		expect(await launches(env.agy)).toHaveLength(1);
	});

	it("同時の要求は同じ agy で1つずつ通し、それぞれの応答を自分の要求へ返す", async () => {
		const env = await setup((request, response) => {
			const text = JSON.stringify(upstreamBody(request).request["contents"]);
			const answer = text.includes("first question") ? "first answer" : "second answer";
			setTimeout(
				() => {
					respondSse(response, [
						{
							candidates: [
								{ content: { role: "model", parts: [{ text: answer }] }, finishReason: "STOP" },
							],
						},
					]);
				},
				answer === "first answer" ? 300 : 0,
			);
		});

		const [first, second] = await Promise.all([
			run(env, {}, contextOf([{ role: "user", content: "first question", timestamp: 0 }])),
			run(env, {}, contextOf([{ role: "user", content: "second question", timestamp: 0 }])),
		]);

		expect(first.message.content).toEqual([{ type: "text", text: "first answer" }]);
		expect(second.message.content).toEqual([{ type: "text", text: "second answer" }]);
		expect(await launches(env.agy)).toHaveLength(1);
		expect(await acpMethods(env.agy)).toEqual([
			"initialize",
			...SESSION_METHODS,
			...SESSION_METHODS,
		]);
	});

	it("順番を待っている要求の中断は、その要求だけを終えて使用中の agy を止めない", async () => {
		const env = await setup((_, response) => {
			setTimeout(() => {
				respondSse(response, TEXT_REPLY);
			}, 400);
		});
		const controller = new AbortController();

		const active = run(env);
		await vi.waitFor(() => {
			expect(env.upstream.generations()).toHaveLength(1);
		});
		const waiting = run(env, { signal: controller.signal });
		setTimeout(() => {
			controller.abort();
		}, 100);

		expect((await waiting).message.stopReason).toBe("aborted");
		expect((await active).message.stopReason).toBe("stop");
		expect((await run(env)).message.stopReason).toBe("stop");
		expect(await launches(env.agy)).toHaveLength(1);
		expect(env.upstream.generations()).toHaveLength(2);
	});

	it.each([
		{
			name: "要求中の中断",
			scenario: ["hang"],
			options: (): SimpleStreamOptions => ({ signal: AbortSignal.timeout(300) }),
			stopReason: "aborted",
			error: "",
		},
		{
			name: "時間切れ",
			scenario: ["hang"],
			options: (): SimpleStreamOptions => ({ timeoutMs: 300 }),
			stopReason: "error",
			error: "Antigravity request timed out after 300 ms without progress",
		},
		{
			name: "agy の終了",
			scenario: ["exit"],
			options: (): SimpleStreamOptions => ({}),
			stopReason: "error",
			error: "Antigravity CLI exited (3)",
		},
		{
			name: "agy の違反",
			scenario: ["permission"],
			options: (): SimpleStreamOptions => ({}),
			stopReason: "error",
			error: "requested session/request_permission",
		},
	])(
		"$name のあとは agy を片付け、次の要求で起動し直す",
		async ({ scenario, options, stopReason, error }) => {
			const env = await setup((_, response) => {
				respondSse(response, TEXT_REPLY);
			});
			await run(env);
			const resident = await launch(env.agy);
			await env.agy.setScenario(scenario);

			const failed = await run(env, options());

			expect(failed.message.stopReason).toBe(stopReason);
			expect(failed.message.errorMessage).toContain(error);
			expect(processAlive(resident.pid)).toBe(false);
			expect(existsSync(resident.cwd)).toBe(false);
			await env.agy.setScenario([]);
			expect((await run(env)).message.stopReason).toBe("stop");
			expect(await launches(env.agy)).toHaveLength(2);
		},
	);

	it("待機中に agy が終わったら片付け、次の要求で起動し直す", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});
		await run(env);
		const resident = await launch(env.agy);

		process.kill(resident.pid, "SIGKILL");
		await vi.waitFor(() => {
			expect(existsSync(resident.cwd)).toBe(false);
		});
		const { message } = await run(env);

		expect(message.stopReason).toBe("stop");
		expect(await launches(env.agy)).toHaveLength(2);
	});

	it("遅れて届いた前のセッションの生成は今の要求へ流さずに失敗にする", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});
		await run(env);
		await env.agy.setScenario(["late-previous"]);

		const { message } = await run(env);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("belongs to another session");
		expect(env.upstream.generations()).toHaveLength(1);
		expect(processAlive((await launch(env.agy)).pid)).toBe(false);
	});

	it("生成の始まった後に届いた別のセッションの生成は、重複と数えずに失敗にする", async () => {
		const env = await setup(
			(_, response) => {
				setTimeout(() => {
					respondSse(response, TEXT_REPLY);
				}, 300);
			},
			["duplicate-other-session"],
		);

		const { message } = await run(env);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("belongs to another session");
	});

	it("使い回す agy でも経路の設定の変更を見逃さず、そのプロセスを捨てる", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});
		await run(env);
		const resident = await launch(env.agy);
		await writeAgyFile(
			env.agy,
			["antigravity-cli", "settings.json"],
			JSON.stringify({ modelProvider: "gemini" }),
		);

		const { message } = await run(env);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("modelProvider in");
		expect(env.upstream.generations()).toHaveLength(1);
		expect(processAlive(resident.pid)).toBe(false);
		expect(await launches(env.agy)).toHaveLength(1);
	});

	it("モデルや環境変数の違う要求は別の agy を使う", async () => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		await run(env);
		await run(env, {}, firstTurn, neon);
		await run(env, { env: { LUNA_AGY_TEST_FLAG: "1" } });
		await run(env);

		expect(await launches(env.agy)).toHaveLength(3);
		expect(env.upstream.generations().map((request) => upstreamBody(request).model)).toEqual([
			"gemini-4-hydrogen-high",
			"gemini-4-neon-high",
			"gemini-4-hydrogen-high",
			"gemini-4-hydrogen-high",
		]);
	});

	it("待機が期限を過ぎたら agy を止めて作業ディレクトリを消す", async () => {
		const env = await setup(
			(_, response) => {
				respondSse(response, TEXT_REPLY);
			},
			[],
			200,
		);

		await run(env);
		const resident = await launch(env.agy);

		await vi.waitFor(() => {
			expect(processAlive(resident.pid)).toBe(false);
			expect(existsSync(resident.cwd)).toBe(false);
		});
	});
});

const SESSION_METHODS = [
	"session/new",
	"session/set_config_option",
	"session/set_config_option",
	"session/prompt",
];

function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function writeAgyFile(agy: FakeAgy, segments: string[], content: string): Promise<void> {
	const path = join(agy.dataDir, ...segments);
	await mkdir(join(path, ".."), { recursive: true });
	await writeFile(path, content, "utf8");
}
