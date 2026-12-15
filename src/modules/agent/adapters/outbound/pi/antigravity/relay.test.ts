import { connect } from "node:net";
import { gzipSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import { SYNTHETIC_STREAM } from "./cloud-code";
import { AntigravityRelay } from "./relay";
import { createFakeUpstream } from "./testing";
import type { FakeUpstream } from "./testing";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	await Promise.all(cleanups.splice(0).map(async (cleanup) => await cleanup()));
});

async function start(
	upstream?: FakeUpstream,
): Promise<{ relay: AntigravityRelay; base: string; failures: string[] }> {
	const target =
		upstream ??
		(await createFakeUpstream((_, response) => {
			response.writeHead(500).end();
		}));
	const relay = new AntigravityRelay(target.url);
	const failures: string[] = [];
	relay.onFailure((error) => failures.push(error.message));
	const base = await relay.start();
	cleanups.push(async () => {
		await relay.close();
		await target.close();
	});
	return { relay, base, failures };
}

describe("AntigravityRelay", () => {
	it.each(["http://example.com", "https://user:pass@example.com", "https://example.com/?x=1"])(
		"HTTPS かループバックの HTTP 以外の上流（%s）を拒む",
		(upstream) => {
			expect(() => new AntigravityRelay(upstream)).toThrow(
				"Antigravity upstream must be HTTPS or a loopback HTTP fixture",
			);
		},
	);

	it("Origin の付いた要求・接頭辞の違う要求・POST 以外は 404 で断り、失敗にはしない", async () => {
		const { base, failures } = await start();
		const origin = new URL(base).origin;

		const responses = await Promise.all([
			fetch(`${base}/v1internal:loadCodeAssist`, {
				method: "POST",
				headers: { origin: "https://evil.example" },
				body: "{}",
			}),
			fetch(`${origin}/agy/wrong/v1internal:loadCodeAssist`, { method: "POST", body: "{}" }),
			fetch(`${base}/v1internal:loadCodeAssist`),
		]);

		expect(responses.map((response) => response.status)).toEqual([404, 404, 404]);
		expect(failures).toEqual([]);
	});

	it("許可していないメソッドは断って失敗にする", async () => {
		const { base, failures } = await start();

		const response = await fetch(`${base}/v1internal:generateContent`, {
			method: "POST",
			body: "{}",
		});

		expect(response.status).toBe(404);
		expect(failures).toEqual([
			"Antigravity CLI called an unexpected endpoint: v1internal:generateContent",
		]);
	});

	it("圧縮された要求の本文は断って失敗にする", async () => {
		const { base, failures } = await start();

		const response = await fetch(`${base}/v1internal:loadCodeAssist`, {
			method: "POST",
			headers: { "content-encoding": "gzip" },
			body: gzipSync("{}"),
		});

		expect(response.status).toBe(415);
		expect(failures).toEqual(["Antigravity CLI sent an encoded request body (gzip)"]);
	});

	it("大きすぎる要求の本文は読まずに失敗にする", async () => {
		const { base, failures } = await start();
		const url = new URL(`${base}/v1internal:loadCodeAssist`);

		const status = await new Promise<string>((resolve) => {
			const socket = connect(Number(url.port), url.hostname, () => {
				socket.write(
					`POST ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\nContent-Length: 999999999\r\n\r\n`,
				);
			});
			socket.once("data", (chunk: Buffer) => {
				resolve(chunk.toString("utf8").split("\r\n")[0] ?? "");
				socket.destroy();
			});
		});

		expect(status).toBe("HTTP/1.1 502 Bad Gateway");
		expect(failures).toEqual(["Antigravity CLI request body is too large"]);
	});

	it("起動時の呼び出しは許可したヘッダーだけで上流へ送り、応答の圧縮はそのまま返す", async () => {
		const compressed = gzipSync(JSON.stringify({ models: {} }));
		const upstream = await createFakeUpstream(
			(_, response) => {
				response.writeHead(500).end();
			},
			(_, response) => {
				response
					.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" })
					.end(compressed);
			},
		);
		const { base, failures } = await start(upstream);
		upstream.requests.length = 0;

		const response = await fetch(`${base}/v1internal:fetchAvailableModels`, {
			method: "POST",
			headers: {
				authorization: "Bearer cli-token",
				"content-type": "application/json",
				"user-agent": "antigravity",
				"accept-encoding": "gzip",
				cookie: "session=1",
				"x-extra": "drop",
			},
			body: "{}",
		});

		expect(response.status).toBe(200);
		expect(response.headers.get("content-encoding")).toBe("gzip");
		expect(await response.json()).toEqual({ models: {} });
		const [forwarded] = upstream.requests;
		expect(forwarded?.path).toBe("/v1internal:fetchAvailableModels");
		expect(forwarded?.headers.authorization).toBe("Bearer cli-token");
		expect(forwarded?.headers["accept-encoding"]).toBe("gzip");
		expect(forwarded?.headers.cookie).toBeUndefined();
		expect(forwarded?.headers["x-extra"]).toBeUndefined();
		expect(failures).toEqual([]);
	});

	it("補助の生成は上流へ送らずに固定の応答を返す", async () => {
		const upstream = await createFakeUpstream((_, response) => {
			response.writeHead(500).end();
		});
		const { relay, base, failures } = await start(upstream);
		const turn = relay.beginTurn({ timeoutMs: 5000, onActivity: () => {} });

		const response = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
			method: "POST",
			body: JSON.stringify(cliRequest("checkpoint")),
		});

		expect(await response.text()).toBe(SYNTHETIC_STREAM);
		expect(upstream.generations()).toEqual([]);
		expect(turn.checkpoints).toBe(1);
		expect(failures).toEqual([]);
	});

	it("要求ごとの数と生成の状態は次の要求へ持ち越さない", async () => {
		const upstream = await createFakeUpstream((_, response) => {
			response.writeHead(500).end();
		});
		const { relay, base } = await start(upstream);
		const first = relay.beginTurn({ timeoutMs: 5000, onActivity: () => {} });
		await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
			method: "POST",
			body: JSON.stringify(cliRequest("checkpoint")),
		});
		relay.endTurn(first);

		const second = relay.beginTurn({ timeoutMs: 5000, onActivity: () => {} });

		expect(first.checkpoints).toBe(1);
		expect(second.checkpoints).toBe(0);
		expect(second.generationStarted).toBe(false);
		expect(second.handler).toBeUndefined();
	});

	it("別のセッションの生成は、今の要求の生成が始まった後でも重複と数えずに失敗にする", async () => {
		const upstream = await createFakeUpstream((_, response) => {
			response.writeHead(500).end();
		});
		const { relay, base, failures } = await start(upstream);
		const turn = relay.beginTurn({ timeoutMs: 5000, onActivity: () => {} });
		turn.expectGeneration({
			sessionId: "s",
			slug: "gemini-4-hydrogen-high",
			buildBody: () => "{}",
			onResponse: () => {},
			onEnvelope: () => {},
		});
		turn.generationStarted = true;

		const response = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
			method: "POST",
			body: JSON.stringify({
				...cliRequest("agent"),
				request: { sessionId: "1", labels: { cascade_id: "previous" } },
			}),
		});

		expect(await response.text()).toBe(SYNTHETIC_STREAM);
		expect(turn.duplicateGenerations).toBe(0);
		expect(upstream.generations()).toEqual([]);
		expect(failures).toEqual(["Antigravity CLI generation request belongs to another session"]);
		await expect(turn.generation).rejects.toThrow("belongs to another session");
	});

	it("要求の合間に届いた本体の生成は上流へ送らずに失敗にする", async () => {
		const upstream = await createFakeUpstream((_, response) => {
			response.writeHead(500).end();
		});
		const { relay, base, failures } = await start(upstream);
		const turn = relay.beginTurn({ timeoutMs: 5000, onActivity: () => {} });
		turn.expectGeneration({
			sessionId: "s",
			slug: "gemini-4-hydrogen-high",
			buildBody: () => "{}",
			onResponse: () => {},
			onEnvelope: () => {},
		});
		relay.endTurn(turn);

		const response = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
			method: "POST",
			body: JSON.stringify(cliRequest("agent")),
		});

		expect(await response.text()).toBe(SYNTHETIC_STREAM);
		expect(upstream.generations()).toEqual([]);
		expect(failures).toEqual(["Antigravity CLI started a generation that luna did not request"]);
	});

	it("頼んでいない生成は固定の応答だけを返して失敗にする", async () => {
		const upstream = await createFakeUpstream((_, response) => {
			response.writeHead(500).end();
		});
		const { base, failures } = await start(upstream);

		const response = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
			method: "POST",
			body: JSON.stringify(cliRequest("agent")),
		});

		expect(await response.text()).toBe(SYNTHETIC_STREAM);
		expect(upstream.generations()).toEqual([]);
		expect(failures).toEqual(["Antigravity CLI started a generation that luna did not request"]);
	});

	it("labels の無い本体の生成の要求は上流へ送らずに失敗にする", async () => {
		const upstream = await createFakeUpstream((_, response) => {
			response.writeHead(500).end();
		});
		const { base, failures } = await start(upstream);

		const response = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
			method: "POST",
			body: JSON.stringify({ ...cliRequest("agent"), request: { sessionId: "1" } }),
		});

		expect(await response.text()).toBe(SYNTHETIC_STREAM);
		expect(upstream.generations()).toEqual([]);
		expect(failures[0]).toContain("Antigravity CLI sent an unexpected generation request");
	});

	it("形の違う生成の要求は失敗にする", async () => {
		const { base, failures } = await start();

		const response = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
			method: "POST",
			body: JSON.stringify({ model: "gemini-4-hydrogen-high" }),
		});

		expect(await response.text()).toBe(SYNTHETIC_STREAM);
		expect(failures[0]).toContain("Antigravity CLI sent an unexpected generation request");
	});
});

function cliRequest(requestType: string) {
	return {
		project: "p",
		requestId: "r",
		model: "gemini-4-hydrogen-high",
		userAgent: "antigravity",
		requestType,
		// 本物の agy は checkpoint の要求に labels を付けない。
		request:
			requestType === "agent"
				? { sessionId: "1", labels: { cascade_id: "s" } }
				: { sessionId: "1" },
	};
}
