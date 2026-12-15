import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

import { afterEach, describe, expect, it } from "vitest";

import { AcpConnection, AcpError } from "./acp";

const children: ChildProcessWithoutNullStreams[] = [];

afterEach(() => {
	for (const child of children.splice(0)) child.kill("SIGKILL");
});

// stdin に来た行を stdout の script へ渡すだけの子プロセス。
function echoChild(script: string): ChildProcessWithoutNullStreams {
	const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"] });
	children.push(child);
	return child;
}

// 違反の知らせだけを見るテストでは、接続そのものは使わない。
function attach(
	child: ChildProcessWithoutNullStreams,
	onViolation: (error: Error) => void,
): AcpConnection {
	return new AcpConnection(child, onViolation);
}

describe("AcpConnection", () => {
	it("要求の結果とエラーを ID で対応づける", async () => {
		const child = echoChild(`
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "ok") console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { value: 1 } }));
  else console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } }));
});`);
		const connection = new AcpConnection(child, () => {});

		await expect(connection.request("ok", {})).resolves.toEqual({ value: 1 });
		const failure = connection.request("session/new", {});
		await expect(failure).rejects.toBeInstanceOf(AcpError);
		await expect(failure).rejects.toMatchObject({ code: -32000 });
	});

	it("権限の要求には許可せずに cancelled で答え、違反として知らせる", async () => {
		const child = echoChild(`
console.log(JSON.stringify({ jsonrpc: "2.0", id: "p1", method: "session/request_permission", params: {} }));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => console.log(line));`);
		const violations: string[] = [];
		attach(child, (error) => violations.push(error.message));
		const reply = createInterface({ input: child.stdout });

		const answer = await new Promise<unknown>((resolve) => {
			reply.on("line", (line) => {
				const message: unknown = JSON.parse(line);
				if (typeof message === "object" && message != null && "result" in message) resolve(message);
			});
		});

		expect(answer).toEqual({
			jsonrpc: "2.0",
			id: "p1",
			result: { outcome: { outcome: "cancelled" } },
		});
		expect(violations).toEqual([
			"Antigravity CLI requested session/request_permission; luna stopped it",
		]);
	});

	it("ファイルや端末の要求はメソッドが無いと答えて違反として知らせる", async () => {
		const child = echoChild(`
console.log(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "terminal/create", params: { command: "sh" } }));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => console.error(line));`);
		const violations: string[] = [];
		attach(child, (error) => violations.push(error.message));
		const stderr = createInterface({ input: child.stderr });

		const answer = await new Promise<unknown>((resolve) => {
			stderr.on("line", (line) => {
				resolve(JSON.parse(line));
			});
		});

		expect(answer).toEqual({
			jsonrpc: "2.0",
			id: 7,
			error: { code: -32601, message: "Method not found: terminal/create" },
		});
		expect(violations).toEqual(["Antigravity CLI requested terminal/create; luna stopped it"]);
	});

	it("固定の応答の本文と状態の通知は許し、思考の通知は違反にする", async () => {
		const updates = [
			{ sessionUpdate: "usage_update", used: 1, size: 2 },
			{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "[luna " } },
			{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "relay]\n" } },
			{ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } },
		].map((update) =>
			JSON.stringify({
				jsonrpc: "2.0",
				method: "session/update",
				params: { sessionId: "s", update },
			}),
		);
		const child =
			echoChild(`${updates.map((line) => `console.log(${JSON.stringify(line)});`).join("\n")}
setTimeout(() => {}, 10000);`);
		const violations: string[] = [];

		await new Promise<void>((resolve) => {
			const connection = attach(child, (error) => {
				violations.push(error.message);
				resolve();
			});
			connection.beginSession("s");
		});

		expect(violations).toEqual([
			"Antigravity CLI sent a agent_thought_chunk update; luna stopped it",
		]);
	});

	it("固定の応答の本文はセッションごとに照合し、別のセッションの通知を混ぜない", async () => {
		const chunk = (sessionId: string, text: string) => ({
			sessionId,
			update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
		});
		const updates = [
			chunk("a", "[luna "),
			chunk("b", "[luna relay]"),
			chunk("a", "relay]"),
			chunk("b", "[luna relay]"),
		].map((params) => JSON.stringify({ jsonrpc: "2.0", method: "session/update", params }));
		const child =
			echoChild(`${updates.map((line) => `console.log(${JSON.stringify(line)});`).join("\n")}
setTimeout(() => {}, 10000);`);
		const violations: string[] = [];

		await new Promise<void>((resolve) => {
			const connection = attach(child, (error) => {
				violations.push(error.message);
				resolve();
			});
			connection.beginSession("a");
			connection.beginSession("b");
		});

		expect(violations).toEqual([
			"Antigravity CLI showed a model reply that did not come from the relay; luna stopped it",
		]);
	});

	it("登録していないセッションの本文は溜めずに1通ずつ照合し、分割された続きは違反にする", async () => {
		const updates = ["[luna relay]", "[luna ", "relay]"].map((text) =>
			JSON.stringify({
				jsonrpc: "2.0",
				method: "session/update",
				params: {
					sessionId: "unknown",
					update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
				},
			}),
		);
		const child =
			echoChild(`${updates.map((line) => `console.log(${JSON.stringify(line)});`).join("\n")}
setTimeout(() => {}, 10000);`);
		const violations: string[] = [];

		await new Promise<void>((resolve) => {
			attach(child, (error) => {
				violations.push(error.message);
				resolve();
			});
		});

		expect(violations).toEqual([
			"Antigravity CLI showed a model reply that did not come from the relay; luna stopped it",
		]);
	});

	it("セッションを登録し直すと、同じ ID の本文を空から照合し直す", async () => {
		const child = echoChild(`
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "[luna relay]" } } } }));
  console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} }));
});`);
		const violations: string[] = [];
		const connection = attach(child, (error) => violations.push(error.message));

		connection.beginSession("s");
		await connection.request("session/prompt", {});
		connection.forgetSession("s");
		connection.beginSession("s");
		await connection.request("session/prompt", {});

		expect(violations).toEqual([]);
	});

	it("閉じた後の要求と待っている要求は閉じた理由で失敗する", async () => {
		const child = echoChild("setTimeout(() => {}, 10000);");
		const connection = new AcpConnection(child, () => {});
		const pending = connection.request("initialize", {});

		connection.close(new Error("gone"));

		await expect(pending).rejects.toThrow("gone");
		await expect(connection.request("initialize", {})).rejects.toThrow("gone");
	});
});
