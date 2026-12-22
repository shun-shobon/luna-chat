import { describe, expect, it } from "vitest";

import type { ActivityRecord } from "../../api/snapshot-types";
import { logSnippet } from "./log-snippet";

describe("logSnippet", () => {
	it("受け取ったメッセージは送り主の表示名と本文にする", () => {
		const payload = { author: { displayName: "しゅん", username: "shun" }, content: "おはよう" };

		const snippet = logSnippet(record({ event: "conversation.message_accepted", payload }));

		expect(snippet).toBe("しゅん: おはよう");
	});

	it("本文のないメッセージはそう書き、表示名がなければユーザー名を使う", () => {
		const payload = { author: { username: "shun" }, content: "" };

		const snippet = logSnippet(record({ event: "conversation.message_accepted", payload }));

		expect(snippet).toBe("shun: （本文なし）");
	});

	it("配列の本文は各要素の種類と内容をつなぐ", () => {
		const payload = [
			{ type: "send_message", input: { content: "こんにちは" } },
			{ type: "read", value: { text: "file" } },
			{ type: "web_run", error: "timeout" },
			{ type: "wait" },
			"ignored",
		];

		expect(logSnippet(record({ payload }))).toBe(
			"send_message こんにちは / read file / web_run timeout / wait",
		);
	});

	it("詳細のエラーを優先して見せる", () => {
		const details = { error: { message: "boom" }, attempt: 2 };

		expect(logSnippet(record({ details, payload: { content: "hidden" } }))).toBe("boom");
	});

	it("エラーがなければ本文の文字列、なければ詳細の値を並べる", () => {
		const details = { attempt: 2, ok: true, nested: { a: 1 }, missing: null };

		expect(logSnippet(record({ details, payload: { summary: "要約" } }))).toBe("要約");
		expect(logSnippet(record({ details }))).toBe("attempt=2 ok=true");
	});

	it("JSONとして読めない本文からは要約を作らない", () => {
		const entry = { ...record({}), payload: '{"content":"切り詰め' };

		expect(logSnippet(entry)).toBe("");
	});
});

function record(input: { event?: string; details?: unknown; payload?: unknown }): ActivityRecord {
	return {
		seq: 1,
		timestamp: "2026-12-01T00:00:00.000Z",
		level: "info",
		event: input.event ?? "tool.succeeded",
		context: {},
		details: input.details === undefined ? null : JSON.stringify(input.details),
		payload: input.payload === undefined ? null : JSON.stringify(input.payload),
	};
}
