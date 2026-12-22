import * as http from "node:http";

import { fauxAssistantMessage, isRetryableAssistantError } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";

import { runClaudeRequest } from "./claude-cli";
import { AUTH_STATUS_OK, fakeClaude, userFrame } from "./testing";

// 本物と同じく、中継された応答を読んでから一度だけ自前で再試行する偽の Claude Code で1ターンを流す。
async function failingUpstreamTurn(
	upstream?: http.RequestListener,
): Promise<{ message: string; retryable: boolean }> {
	let server: http.Server | undefined;
	let port: number;
	const listen = async (target: http.Server) => {
		await new Promise<void>((resolve) => {
			target.listen(0, "127.0.0.1", resolve);
		});
		const address = target.address();
		if (address == null || typeof address === "string") throw new Error("missing address");
		return address.port;
	};
	if (upstream) {
		server = http.createServer(upstream);
		port = await listen(server);
	} else {
		// 空いたポートを取ってから閉じ、接続を拒ませる。
		const probe = http.createServer();
		port = await listen(probe);
		await new Promise<void>((resolve) => {
			probe.close(() => {
				resolve();
			});
		});
	}

	const fake = await fakeClaude(`import readline from "node:readline";
${AUTH_STATUS_OK}
const input = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
for await (const line of input) {
  const frame = JSON.parse(line);
  if (frame.type !== "user") continue;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(\`\${process.env.ANTHROPIC_BASE_URL}/v1/messages\`, {
        method: "POST",
        body: JSON.stringify({messages: [frame.message]}),
      });
      await response.text();
    } catch {}
  }
  console.log(JSON.stringify({type: "result", subtype: "error_during_execution", is_error: true}));
}
`);

	try {
		const error = await runClaudeRequest({
			model: "claude-sonnet-5-5",
			cwd: fake.root,
			frames: [userFrame("hi")],
			systemPrompt: "system",
			manifest: [],
			extraBody: { tools: [] },
			env: fake.env,
			upstreamUrl: `http://127.0.0.1:${port}`,
			timeoutMs: 5000,
		}).then(
			() => {
				throw new Error("expected the upstream failure to fail the turn");
			},
			(failure: unknown) => (failure instanceof Error ? failure : new Error(String(failure))),
		);
		const failed = fauxAssistantMessage([], { stopReason: "error", errorMessage: error.message });
		return { message: error.message, retryable: isRetryableAssistantError(failed) };
	} finally {
		const target = server;
		if (target) {
			await new Promise<void>((resolve) => {
				target.close(() => {
					resolve();
				});
			});
		}
	}
}

async function drain(request: http.IncomingMessage): Promise<void> {
	for await (const _chunk of request) {
		// 本文を読み切ってから応答する。
	}
}

describe("上流の失敗", () => {
	it("途中で切れたストリームは再試行できるエラーにする", async () => {
		const { message, retryable } = await failingUpstreamTurn((request, response) => {
			void drain(request).then(() => {
				response.writeHead(200, { "content-type": "text/event-stream" });
				const usage = { input_tokens: 2, output_tokens: 0 };
				response.write(
					`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "m1", role: "assistant", content: [], usage } })}\n\n`,
				);
				setTimeout(() => response.socket?.destroy(), 20);
			});
		});
		expect(message).toMatch(/status 200, capture incomplete/u);
		expect(message).toMatch(/native retries denied 1/u);
		expect(retryable).toBe(true);
	}, 10_000);

	it("応答前に切れた接続は再試行できるエラーにする", async () => {
		const hangUp = await failingUpstreamTurn((request) => {
			void drain(request).then(() => request.socket.destroy());
		});
		expect(hangUp.message).toMatch(/connection lost before a response \(status unknown/u);
		expect(hangUp.message).toMatch(/relay failure Error: socket hang up/u);
		expect(hangUp.retryable).toBe(true);

		const refused = await failingUpstreamTurn();
		expect(refused.message).toMatch(/connection lost before a response \(status unknown/u);
		expect(refused.message).toMatch(/ECONNREFUSED/u);
		expect(refused.retryable).toBe(true);
	}, 10_000);

	it("5xx は再試行でき、4xx は再試行しない", async () => {
		const overloaded = await failingUpstreamTurn((request, response) => {
			void drain(request).then(() => response.writeHead(529).end());
		});
		expect(overloaded.message).toMatch(/upstream server error \(status 529/u);
		expect(overloaded.retryable).toBe(true);

		const invalid = await failingUpstreamTurn((request, response) => {
			void drain(request).then(() =>
				response.writeHead(400, { "content-type": "application/json" }).end(
					JSON.stringify({
						type: "error",
						error: { type: "invalid_request_error", message: "bad request" },
					}),
				),
			);
		});
		expect(invalid.message).toMatch(
			/Incomplete Claude Code upstream response \(status 400.*upstream said: bad request/u,
		);
		expect(invalid.retryable).toBe(false);
	}, 10_000);
});
