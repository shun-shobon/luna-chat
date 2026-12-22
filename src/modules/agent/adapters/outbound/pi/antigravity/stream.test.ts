import { existsSync } from "node:fs";
import type * as http from "node:http";

import { describe, expect } from "vitest";
import { z } from "zod";

import { waitFor } from "../../../../../../shared/testing/wait-for";
import {
	PNG,
	TEXT_REPLY,
	TOOL_CALL_REPLY,
	acpMethods,
	cliResponses,
	contextOf,
	firstTurn,
	it,
	launch,
	neon,
	processAlive,
	run,
	upstreamBody,
	writeAgyFile,
} from "./stream-testing";
import { respondSse } from "./testing";
import type { UpstreamRequest } from "./testing";

describe.concurrent("streamAntigravity", () => {
	it("本文・思考・使用量・停止理由を pi のイベントにし、agy には固定の応答だけを返す", async ({
		setup,
	}) => {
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

	it("上流へは agy の認証と包みだけを残し、履歴・システムプロンプト・ツール・生成設定を Luna のものにする", async ({
		setup,
	}) => {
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

	it("xhigh は CLI のスラッグと数値の thinkingLevel 100 で送る", async ({ setup }) => {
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

	it("ツール呼び出しを署名付きで pi へ返し、agy には関数呼び出しを一切渡さない", async ({
		setup,
	}) => {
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

	it("ツールの結果（画像を含む）と署名を次の要求の Gemini の履歴に戻す", async ({ setup }) => {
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

	it("別のモデルの応答の署名は次の要求に載せない", async ({ setup }) => {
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

	it("agy の作業ディレクトリは空の一時ディレクトリで、常駐を止めたら消す", async ({ setup }) => {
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

	it.for([
		{ name: "AGY_LLM_GATEWAY_URL", value: "http://127.0.0.1:9" },
		{ name: "AGY_LLM_GATEWAY_API_KEY", value: "gateway-key" },
		{ name: "AGY_LLM_GATEWAY_MODELS", value: "gemini-4-hydrogen" },
		{ name: "AGY_ACP_ENABLE_GATEWAY_AUTH", value: "1" },
		{ name: "AGY_ADC_AUTH", value: "1" },
		{ name: "GEMINI_API_KEY", value: "api-key" },
		{ name: "GOOGLE_GEMINI_BASE_URL", value: "http://127.0.0.1:9" },
	])(
		"生成の経路を変える環境変数 $name があれば agy を起動せずに失敗にする",
		async ({ name, value }, { setup }) => {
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

	it("空の値の経路の環境変数は設定されていないものとして扱う", async ({ setup }) => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		const { message } = await run(env, {
			env: { AGY_LLM_GATEWAY_URL: "", AGY_ACP_ENABLE_GATEWAY_AUTH: "" },
		});

		expect(message.stopReason).toBe("stop");
	});

	it.for([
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
		async ({ file, content, conflict }, { setup }) => {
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

	it("経路に関係しない設定と、agy 自身のログインを選んだ認証方法は受け付ける", async ({
		setup,
	}) => {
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

	it("agy が生成を二度頼んでも上流へは一度だけ送る", async ({ setup }) => {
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

	it.for([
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
	])("$name", async ({ generate, error }, { setup }) => {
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

	it.for([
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
	])(
		"agy の異常（$scenario）は上流へ生成を送らずに失敗にする",
		async ({ scenario, error }, { setup }) => {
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
		},
	);

	it("agy が PATH に無ければ導入を促して失敗にする", async ({ setup }) => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		const { message } = await run(env, { env: { PATH: "/nonexistent" } });

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toBe(
			"Antigravity CLI is not installed. Install it so that `agy` is on PATH.",
		);
	});

	it("agy が PATH に無くても、経路を変える設定があれば設定の拒否を先に報告する", async ({
		setup,
	}) => {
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

	it("中断したら agy を止めて aborted で終える", async ({ setup }) => {
		const env = await setup(
			(_, response) => {
				respondSse(response, TEXT_REPLY);
			},
			["hang"],
		);
		const controller = new AbortController();
		const running = run(env, { signal: controller.signal });
		await waitFor(async () => expect(await acpMethods(env.agy)).toContain("session/prompt"));
		controller.abort();

		const { message } = await running;

		expect(message.stopReason).toBe("aborted");
		const launched = await launch(env.agy);
		expect(processAlive(launched.pid)).toBe(false);
		expect(existsSync(launched.cwd)).toBe(false);
	});

	it("進みが無いまま時間が過ぎたら失敗にする", async ({ setup }) => {
		const env = await setup(
			(_, response) => {
				respondSse(response, TEXT_REPLY);
			},
			["hang"],
		);

		const { message } = await run(env, { timeoutMs: 1_000 });

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toBe(
			"Antigravity request timed out after 1000 ms without progress",
		);
		expect(processAlive((await launch(env.agy)).pid)).toBe(false);
	});

	it("推論強度の無い要求は agy を起動せずに失敗にする", async ({ setup }) => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		const { message } = await run(env, { reasoning: "minimal" });

		expect(message.errorMessage).toContain("needs a thinking level of low, medium, high, or xhigh");
		expect(await env.agy.readRecord("acp-in.jsonl")).toEqual([]);
	});
});
