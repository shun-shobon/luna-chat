import { describe, expect, it } from "vitest";

import type { UsageDay, UsageGroup } from "../../../domain/token-usage";
import { createBreakdown } from "./usage-breakdown";

describe("createBreakdown", () => {
	it("トークン種別では、1つの組を4項目に分ける", () => {
		const breakdown = createBreakdown([], "token");

		expect(breakdown.series.map(({ label }) => label)).toEqual([
			"input",
			"output",
			"cacheRead",
			"cacheWrite",
		]);
		expect(breakdown.split(group({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }))).toEqual([
			["input", 1],
			["output", 2],
			["cacheRead", 3],
			["cacheWrite", 4],
		]);
	});

	it("モデルでは、4項目の合計を名前の順の項目に割り当て、不明は最後にする", () => {
		const unknown = group({ model: null });
		const known = group({ model: "p/a", input: 1, output: 2, cacheRead: 3, cacheWrite: 4 });

		const breakdown = createBreakdown(daysOf([unknown, group({ model: "p/b" }), known]), "model");

		expect(breakdown.series.map(({ label }) => label)).toEqual(["p/a", "p/b", "不明"]);
		expect(breakdown.split(known)).toEqual([['"p/a"', 10]]);
		expect(breakdown.split(unknown)).toEqual([["null", 4]]);
	});

	it("値が色の数を超えたら、使用量の少ない値を「その他」にまとめる", () => {
		const groups = ["a", "b", "c", "d", "e", "f", "g", "h", "i"].map((model) =>
			group({ model, input: model === "c" ? 0 : 100 }),
		);

		const breakdown = createBreakdown(daysOf(groups), "model");

		expect(breakdown.series.map(({ label }) => label)).toEqual([
			"a",
			"b",
			"d",
			"e",
			"f",
			"g",
			"h",
			"i",
			"その他",
		]);
		expect(breakdown.split(group({ model: "c" }))).toEqual([["other", 4]]);
	});

	it("使用量の順位が入れ替わっても、同じ値には同じ色を使う", () => {
		const before = createBreakdown(
			daysOf([group({ kind: "event", input: 1 }), group({ kind: "worker", input: 9 })]),
			"kind",
		);
		const after = createBreakdown(
			daysOf([group({ kind: "event", input: 9 }), group({ kind: "worker", input: 1 })]),
			"kind",
		);

		expect(after.series).toEqual(before.series);
	});
});

function daysOf(groups: readonly UsageGroup[]): UsageDay[] {
	return [{ date: "2026-12-01", groups }];
}

function group(input: Partial<UsageGroup>): UsageGroup {
	return {
		model: "p/a",
		kind: "worker",
		input: 1,
		output: 1,
		cacheRead: 1,
		cacheWrite: 1,
		...input,
	};
}
