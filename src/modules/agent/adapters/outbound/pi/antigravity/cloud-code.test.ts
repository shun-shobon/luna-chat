import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { describe, expect, it } from "vitest";

import { buildGeminiRequest, buildUpstreamBody, upstreamErrorText } from "./cloud-code";
import { ANTIGRAVITY_MODELS, antigravitySelection } from "./model-catalog";

function findHydrogen() {
	const model = ANTIGRAVITY_MODELS.find((candidate) => candidate.id === "gemini-4-hydrogen");
	if (model === undefined) throw new Error("missing gemini-4-hydrogen");
	return model;
}
const hydrogen = findHydrogen();
const selection = antigravitySelection("gemini-4-hydrogen", "low");

function assistant(overrides: Partial<AssistantMessage>): AssistantMessage {
	return {
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "plan", thinkingSignature: "dGhpbms=" },
			{ type: "text", text: "done", textSignature: "dGV4dA==" },
		],
		api: "antigravity-cloud-code",
		provider: "antigravity",
		model: "gemini-4-hydrogen",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 0,
		...overrides,
	};
}

function modelParts(message: AssistantMessage) {
	const messages: Message[] = [{ role: "user", content: "hi", timestamp: 0 }, message];
	const request = buildGeminiRequest(
		hydrogen,
		normalizeContext({ systemPrompt: "s", messages }),
		selection,
		undefined,
	);
	return request.contents[1]?.parts;
}

describe("buildGeminiRequest", () => {
	it("このプロバイダの同じモデルの応答は、独自の API の名前でも思考と署名を残す", () => {
		expect(modelParts(assistant({}))).toEqual([
			{ thought: true, text: "plan", thoughtSignature: "dGhpbms=" },
			{ text: "done", thoughtSignature: "dGV4dA==" },
		]);
	});

	it("別の提供元の応答は思考と署名を落とす", () => {
		expect(modelParts(assistant({ api: "anthropic-messages", provider: "claude-code" }))).toEqual([
			{ text: "done" },
		]);
	});

	it("ツールが無ければ tools と toolConfig を送らず、温度は指定があるときだけ送る", () => {
		const request = buildGeminiRequest(
			hydrogen,
			normalizeContext({
				systemPrompt: "s",
				messages: [{ role: "user", content: "hi", timestamp: 0 }],
			}),
			selection,
			{ temperature: 0.5, maxTokens: 1000 },
		);

		expect(request).toEqual({
			contents: [{ role: "user", parts: [{ text: "hi" }] }],
			systemInstruction: { role: "user", parts: [{ text: "s" }] },
			generationConfig: {
				maxOutputTokens: 1000,
				temperature: 0.5,
				thinkingConfig: { includeThoughts: true, thinkingLevel: "LOW" },
			},
		});
	});
});

describe("buildUpstreamBody", () => {
	it("元の要求からは包みと会計の項目だけを残す", () => {
		const body: unknown = JSON.parse(
			buildUpstreamBody(
				{
					project: "p",
					requestId: "r",
					model: "gemini-4-hydrogen-low",
					userAgent: "antigravity",
					requestType: "agent",
					request: { sessionId: "1", labels: { cascade_id: "s" } },
				},
				{
					contents: [],
					generationConfig: {
						maxOutputTokens: 1,
						thinkingConfig: { includeThoughts: true, thinkingLevel: "LOW" },
					},
				},
			),
		);

		expect(body).toEqual({
			project: "p",
			requestId: "r",
			model: "gemini-4-hydrogen-low",
			userAgent: "antigravity",
			requestType: "agent",
			request: {
				contents: [],
				generationConfig: {
					maxOutputTokens: 1,
					thinkingConfig: { includeThoughts: true, thinkingLevel: "LOW" },
				},
				sessionId: "1",
				labels: { cascade_id: "s" },
			},
		});
	});
});

describe("upstreamErrorText", () => {
	it.each([
		{
			body: JSON.stringify({
				error: { code: 401, message: "bad token", status: "UNAUTHENTICATED" },
			}),
			text: "Antigravity upstream HTTP 401 UNAUTHENTICATED: bad token",
		},
		{ body: "upstream exploded", text: "Antigravity upstream HTTP 401: upstream exploded" },
		{ body: "", text: "Antigravity upstream HTTP 401" },
	])("エラーの本文を読める形にする", ({ body, text }) => {
		expect(upstreamErrorText(401, body)).toBe(text);
	});
});
