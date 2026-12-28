import { describe, expect, it } from "vitest";

import type { UsageDay } from "../../../domain/token-usage";
import { sumSegments, summarizeUsage, toChartRows } from "./usage-aggregation";
import type { SeriesTokens } from "./usage-aggregation";
import { createBreakdown } from "./usage-breakdown";
import { ALL_SELECTION, NO_FILTER } from "./usage-filter";

const DAYS: readonly UsageDay[] = [
	{
		date: "2026-11-30",
		groups: [
			{ model: "p/a", kind: "worker", input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
			{ model: "p/b", kind: "event", input: 10, output: 20, cacheRead: 30, cacheWrite: 40 },
			{ model: "p/a", kind: "event", input: 100, output: 0, cacheRead: 0, cacheWrite: 0 },
		],
	},
	{ date: "2026-12-01", groups: [] },
];

const ONLY_WORKER = { model: ALL_SELECTION, kind: { type: "value", value: "worker" } } as const;

describe("summarizeUsage", () => {
	it("トークン種別ごとに日別と期間の合計を出し、記録のない日は0にする", () => {
		const { days, totals } = summarizeUsage(DAYS, NO_FILTER, createBreakdown(DAYS, "token"));

		expect(days.map((day) => tokensByLabel(day.segments))).toEqual([
			{ input: 111, output: 22, cacheRead: 33, cacheWrite: 44 },
			{ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		]);
		expect(tokensByLabel(totals)).toEqual({
			input: 111,
			output: 22,
			cacheRead: 33,
			cacheWrite: 44,
		});
	});

	it("モデルごとに、セッション種類をまたいで足し合わせる", () => {
		const { days, totals } = summarizeUsage(DAYS, NO_FILTER, createBreakdown(DAYS, "model"));

		expect(tokensByLabel(days[0]?.segments ?? [])).toEqual({ "p/a": 110, "p/b": 100 });
		expect(sumSegments(totals)).toBe(210);
	});

	it("絞り込みに合う組だけを足し、使用量のない項目を除いても残った項目の色を変えない", () => {
		const breakdown = createBreakdown(DAYS, "kind");
		const { days, totals } = summarizeUsage(DAYS, ONLY_WORKER, breakdown);

		expect(days.map((day) => tokensByLabel(day.segments))).toEqual([{ worker: 10 }, { worker: 0 }]);
		expect(totals[0]?.series).toEqual(breakdown.series.find(({ label }) => label === "worker"));
	});
});

describe("toChartRows", () => {
	it("日付ごとに、内訳の項目を並び順どおり1行ずつにする", () => {
		const { days } = summarizeUsage(DAYS, NO_FILTER, createBreakdown(DAYS, "kind"));

		expect(toChartRows(days)).toEqual([
			{ date: "2026-11-30", series: '"event"', tokens: 200 },
			{ date: "2026-11-30", series: '"worker"', tokens: 10 },
			{ date: "2026-12-01", series: '"event"', tokens: 0 },
			{ date: "2026-12-01", series: '"worker"', tokens: 0 },
		]);
	});
});

function tokensByLabel(segments: readonly SeriesTokens[]): Record<string, number> {
	return Object.fromEntries(segments.map(({ series, tokens }) => [series.label, tokens]));
}
