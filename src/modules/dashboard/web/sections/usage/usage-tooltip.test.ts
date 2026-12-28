import { describe, expect, it } from "vitest";

import { describeDay } from "./usage-tooltip";

const labelOf = (key: string): string => `名前(${key})`;

describe("describeDay", () => {
	it("その日に使った項目を名前で並べ、最後に合計を付ける", () => {
		const text = describeDay(
			[
				{ date: "2026-12-01", series: "a", tokens: 1200 },
				{ date: "2026-12-01", series: "b", tokens: 0 },
				{ date: "2026-12-01", series: "c", tokens: 34 },
			],
			labelOf,
		);

		expect(text).toBe("2026-12-01\n名前(a): 1,200\n名前(c): 34\n合計: 1,234");
	});

	it("対象の区画がなければ空にする", () => {
		expect(describeDay([], labelOf)).toBe("");
	});
});
