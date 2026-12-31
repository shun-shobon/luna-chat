import { describe, expect, it } from "vitest";

import type { ActivityRecord } from "../../api/snapshot-types";
import { contextSummary, filterActivity } from "./activity-filter";
import type { ActivityFilter } from "./activity-filter";

const NO_FILTER: ActivityFilter = { level: "all", text: "", sessionKey: null };
const NAMES = { "discord:a": { kind: "dm", userName: "しゅん" } } as const;

describe("filterActivity", () => {
	it("絞り込まなければ新しい順にすべて返す", () => {
		const records = [record({ seq: 1 }), record({ seq: 2 })];

		expect(seqs(filterActivity(records, NO_FILTER, {}))).toEqual([2, 1]);
	});

	it.each([
		["warn", [3, 2]],
		["error", [3]],
	] as const)("レベル %s 以上だけを返す", (level, expected) => {
		const records = [
			record({ seq: 1, level: "info" }),
			record({ seq: 2, level: "warn" }),
			record({ seq: 3, level: "error" }),
		];

		const filtered = filterActivity(records, { ...NO_FILTER, level }, {});

		expect(seqs(filtered)).toEqual(expected);
	});

	it("会話セッションで絞り込む", () => {
		const records = [
			record({ seq: 1, context: { conversationSession: "discord:a" } }),
			record({ seq: 2, context: { conversationSession: "discord:b" } }),
			record({ seq: 3 }),
		];

		const filtered = filterActivity(records, { ...NO_FILTER, sessionKey: "discord:a" }, {});

		expect(seqs(filtered)).toEqual([1]);
	});

	it("イベント名・文脈・詳細・本文を大文字小文字を区別せずに探す", () => {
		const records = [
			record({ seq: 1, event: "tool.FAILED" }),
			record({ seq: 2, context: { workerId: "worker-failed" } }),
			record({ seq: 3, details: '{"reason":"Failed"}' }),
			record({ seq: 4, payload: '"failed again"' }),
			record({ seq: 5, payload: '"ok"' }),
		];

		const filtered = filterActivity(records, { ...NO_FILTER, text: "failed" }, {});

		expect(seqs(filtered)).toEqual([4, 3, 2, 1]);
	});

	it("会話の名前で探す", () => {
		const records = [
			record({ seq: 1, context: { conversationSession: "discord:a" } }),
			record({ seq: 2, context: { conversationSession: "discord:b" } }),
		];

		const filtered = filterActivity(records, { ...NO_FILTER, text: "しゅん" }, NAMES);

		expect(seqs(filtered)).toEqual([1]);
	});
});

describe("contextSummary", () => {
	it("名前が分かる会話は名前で表す", () => {
		const target = record({ context: { conversationSession: "discord:a" } });

		expect(contextSummary(target, NAMES)).toBe("DM しゅん");
	});

	it("会話・作業エージェント・ジョブ・イベントの識別子を並べ、長いIDは先頭8文字にする", () => {
		const summary = contextSummary(
			record({
				context: {
					conversationSession: "discord:a",
					workerId: "0123456789abcdef",
					jobId: "morning",
					eventId: "fedcba9876543210",
				},
			}),
			{},
		);

		expect(summary).toBe("discord:a · worker 01234567 · job morning · event fedcba98");
	});
});

function record(overrides: Partial<ActivityRecord>): ActivityRecord {
	return {
		seq: 1,
		timestamp: "2026-12-01T00:00:00.000Z",
		level: "info",
		event: "conversation.run_started",
		context: {},
		details: null,
		payload: null,
		...overrides,
	};
}

function seqs(records: readonly ActivityRecord[]): number[] {
	return records.map((entry) => entry.seq);
}
