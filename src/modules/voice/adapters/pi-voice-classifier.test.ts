import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PiVoiceClassifier } from "./pi-voice-classifier";

const CONVERSATION = ["[09:05:03] ハル: 明日の天気は？", "[09:05:08] You: うん。"];
const QUESTION = {
	speaker: "ユウ",
	heard: "ちょっと待って",
	lunaSaying: "明日は晴れるみたいだよ。",
	answeringTo: "ハル",
	conversation: CONVERSATION,
};
const TURN = { speaker: "ハル", heard: "あの", conversation: CONVERSATION, peopleInCall: 2 };

type Handler = (body: unknown, signal: AbortSignal | undefined) => Promise<Response> | Response;

function fetchWith(handler: Handler) {
	const requests: { url: string; headers: Headers; body: unknown }[] = [];
	const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		if (typeof init?.body !== "string") throw new TypeError("expected a JSON body");
		const body: unknown = JSON.parse(init.body);
		const url = input instanceof Request ? input.url : input.toString();
		requests.push({ url, headers: new Headers(init.headers), body });
		return await handler(body, init.signal ?? undefined);
	});
	return { fetch, requests };
}

function decision(choice: unknown): Response {
	return Response.json({
		model: "gpt-6-luna",
		answers: [
			{
				type: "choice",
				name: "turn",
				choice,
				confidence: 0.9,
				probabilities: [{ value: choice, probability: 0.9 }],
			},
		],
		usage: { input_tokens: 80, output_tokens: 0, total_tokens: 80 },
	});
}

function turnAnswer(probability: number, opener: string): Response {
	return Response.json({
		model: "gpt-6-luna",
		answers: [
			{ type: "predicate", name: "finished", probability },
			{
				type: "choice",
				name: "opener",
				choice: opener,
				confidence: 0.9,
				probabilities: [{ value: opener, probability: 0.9 }],
			},
		],
		usage: { input_tokens: 80, output_tokens: 0, total_tokens: 80 },
	});
}

async function classifier(fetch: typeof globalThis.fetch, timeoutMs = 2000) {
	return await PiVoiceClassifier.create({
		provider: "openai",
		model: "gpt-6-luna",
		timeoutMs,
		fetch,
	});
}

beforeEach(() => {
	vi.stubEnv("OPENAI_API_KEY", "sk-test");
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("PiVoiceClassifier", () => {
	it("聞こえた声を会話の流れと一緒に Decisions API の3択で尋ね、選ばれた判定を返す", async () => {
		const { fetch, requests } = fetchWith(() => decision("interruption"));

		const verdict = await (
			await classifier(fetch)
		).classify(QUESTION, new AbortController().signal);

		expect(verdict).toBe("interruption");
		expect(requests[0]?.url).toBe("https://api.openai.com/v1/decisions");
		expect(requests[0]?.headers.get("authorization")).toBe("Bearer sk-test");
		expect(requests[0]?.body).toMatchObject({
			model: "gpt-6-luna",
			input: JSON.stringify({
				recent_conversation: CONVERSATION,
				answering_to: "ハル",
				luna_is_saying: "明日は晴れるみたいだよ。",
				speaker: "ユウ",
				heard: "ちょっと待って",
			}),
			questions: [
				{
					type: "choice",
					name: "turn",
					choices: [{ value: "interruption" }, { value: "backchannel" }, { value: "not_to_luna" }],
				},
			],
		});
	});

	it.each([
		["hee", "hee"],
		["none", null],
	])("言い終えた確率と最初のひとことを1回で尋ね、%s を %s として返す", async (choice, opener) => {
		const { fetch, requests } = fetchWith(() => turnAnswer(0.8, choice));

		const verdict = await (
			await classifier(fetch)
		).judgeTurn({ ...TURN, heard: "友達と。それから。" }, new AbortController().signal);

		expect(verdict).toEqual({ finished: 0.8, opener });
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(requests[0]?.body).toMatchObject({
			input: JSON.stringify({
				people_in_call: 2,
				recent_conversation: CONVERSATION,
				speaker: "ハル",
				heard: "友達と。それから",
			}),
			questions: [
				{ type: "predicate", name: "finished" },
				{ type: "choice", name: "opener" },
			],
		});
	});

	it("ターンの判定で答えが足りないか、知らないひとことが返ったら例外にする", async () => {
		const missing = fetchWith(() => decision("interruption"));
		await expect(
			(await classifier(missing.fetch)).judgeTurn(TURN, new AbortController().signal),
		).rejects.toThrow(/did not return/u);

		const unknown = fetchWith(() => turnAnswer(0.8, "wow"));
		await expect(
			(await classifier(unknown.fetch)).judgeTurn(TURN, new AbortController().signal),
		).rejects.toThrow(/invalid_value/u);
	});

	it("HTTP の失敗は再試行せずに例外にする", async () => {
		const { fetch } = fetchWith(() => new Response("overloaded", { status: 503 }));

		await expect(
			(await classifier(fetch)).classify(QUESTION, new AbortController().signal),
		).rejects.toThrow(/503/u);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("答えのない応答や知らない選択肢は例外にする", async () => {
		const empty = fetchWith(() => Response.json({ model: "gpt-6-luna", answers: [] }));
		await expect(
			(await classifier(empty.fetch)).classify(QUESTION, new AbortController().signal),
		).rejects.toThrow(/did not return an answer/u);

		const unknown = fetchWith(() => decision("maybe"));
		await expect(
			(await classifier(unknown.fetch)).classify(QUESTION, new AbortController().signal),
		).rejects.toThrow(/invalid_value/u);
	});

	it("時間内に返らなければ例外にする", async () => {
		const { fetch } = fetchWith(
			async (_body, signal) =>
				await new Promise<Response>((_resolve, reject) => {
					signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
				}),
		);

		await expect(
			(await classifier(fetch, 50)).classify(QUESTION, new AbortController().signal),
		).rejects.toThrow(/timed out/u);
	});

	it("カタログにない判定モデルと鍵のない提供元は作る時に断る", async () => {
		const { fetch } = fetchWith(() => decision("backchannel"));
		await expect(
			PiVoiceClassifier.create({ provider: "openai", model: "missing", timeoutMs: 1, fetch }),
		).rejects.toThrow("Unknown classifier model: openai/missing");

		vi.stubEnv("OPENAI_API_KEY", undefined);
		await expect(classifier(fetch)).rejects.toThrow("No API key for classifier provider: openai");
	});
});
