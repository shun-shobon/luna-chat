import type { Message, UserMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";

import { dropOldestToFit, exceedsCompactionThreshold } from "./pi-compaction";

describe("exceedsCompactionThreshold", () => {
	it.each([
		["文脈長の10%が最低量より大きければ10%を空ける", 1_000_000, 900_000],
		["文脈長の10%が最低量より小さければ最低量を空ける", 272_000, 239_000],
	])("%s", (_label, contextWindow, threshold) => {
		expect(exceedsCompactionThreshold(threshold, contextWindow, 33_000)).toBe(false);
		expect(exceedsCompactionThreshold(threshold + 1, contextWindow, 33_000)).toBe(true);
	});
});

describe("dropOldestToFit", () => {
	const system: Message = { role: "system", content: "指示", timestamp: 0 };
	const handoff = user("引き継ぎ");

	it("収まっていれば何も除かない", () => {
		const messages = [system, user("a".repeat(400))];

		expect(
			dropOldestToFit({ messages, handoffMessage: undefined, maxTokens: 200, tokenScale: 1 }),
		).toBe(messages);
	});

	it("system と前回の引き継ぎを残し、古い方から収まるまで除く", () => {
		const messages = [system, handoff, user("a".repeat(400)), user("b".repeat(400)), user("c")];

		const fitted = dropOldestToFit({
			messages,
			handoffMessage: handoff,
			maxTokens: 150,
			tokenScale: 1,
		});

		expect(fitted.map((message) => message.content)).toEqual([
			"指示",
			handoff.content,
			[expect.objectContaining({ text: expect.stringContaining("Older messages were left out") })],
			messages[3]?.content,
			messages[4]?.content,
		]);
	});

	it("見積もりを実測との比で直して比べる", () => {
		const messages = [user("a".repeat(400)), user("b")];

		const fitted = dropOldestToFit({
			messages,
			handoffMessage: undefined,
			maxTokens: 150,
			tokenScale: 2,
		});

		expect(fitted).toHaveLength(2);
		expect(fitted).not.toContain(messages[0]);
	});

	it("呼び出しを除いたツールの結果は一緒に除く", () => {
		const result: Message = {
			role: "toolResult",
			toolCallId: "1",
			toolName: "read",
			content: [{ type: "text", text: "中身" }],
			isError: false,
			timestamp: 0,
		};
		const messages = [user("a".repeat(400)), result, user("b")];

		const fitted = dropOldestToFit({
			messages,
			handoffMessage: undefined,
			maxTokens: 50,
			tokenScale: 1,
		});

		expect(fitted).not.toContain(result);
		expect(fitted).toContain(messages[2]);
	});
});

function user(text: string): UserMessage {
	return { role: "user", content: [{ type: "text", text }], timestamp: 0 };
}
