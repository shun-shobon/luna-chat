import { describe, expect, it } from "vitest";

import type { UsageDay } from "../../../domain/token-usage";
import { dailyTotals, periodTotal, toChartRows } from "./usage-aggregation";
import { ALL_SELECTION, NO_FILTER } from "./usage-filter";

const DAYS: readonly UsageDay[] = [
	{
		date: "2026-11-30",
		groups: [
			{ model: "p/a", kind: "worker", input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
			{ model: "p/b", kind: "event", input: 10, output: 20, cacheRead: 30, cacheWrite: 40 },
		],
	},
	{ date: "2026-12-01", groups: [] },
];

describe("dailyTotals", () => {
	it("日ごとに組を足し合わせ、記録のない日は0にする", () => {
		expect(dailyTotals(DAYS, NO_FILTER)).toEqual([
			{ date: "2026-11-30", counts: { input: 11, output: 22, cacheRead: 33, cacheWrite: 44 } },
			{ date: "2026-12-01", counts: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
		]);
	});

	it("絞り込みに合う組だけを足す", () => {
		const filter = { model: ALL_SELECTION, kind: { type: "value", value: "event" } } as const;

		expect(dailyTotals(DAYS, filter)[0]?.counts).toEqual({
			input: 10,
			output: 20,
			cacheRead: 30,
			cacheWrite: 40,
		});
	});
});

describe("periodTotal", () => {
	it("期間の合計を項目ごとに足す", () => {
		const totals = [
			{ date: "2026-11-30", counts: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } },
			{ date: "2026-12-01", counts: { input: 5, output: 6, cacheRead: 7, cacheWrite: 8 } },
		];

		expect(periodTotal(totals)).toEqual({ input: 6, output: 8, cacheRead: 10, cacheWrite: 12 });
	});
});

describe("toChartRows", () => {
	it("日付ごとに4項目を input・output・cacheRead・cacheWrite の順で並べる", () => {
		const rows = toChartRows([
			{ date: "2026-12-01", counts: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } },
		]);

		expect(rows).toEqual([
			{ date: "2026-12-01", field: "input", tokens: 1 },
			{ date: "2026-12-01", field: "output", tokens: 2 },
			{ date: "2026-12-01", field: "cacheRead", tokens: 3 },
			{ date: "2026-12-01", field: "cacheWrite", tokens: 4 },
		]);
	});
});
