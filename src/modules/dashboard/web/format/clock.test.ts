import { describe, expect, it } from "vitest";

import { formatClock } from "./clock";

describe("formatClock", () => {
	it("今日の時刻は秒まで表す", () => {
		const at = new Date(2026, 11, 1, 9, 5, 7).toISOString();

		expect(formatClock(at, "2026-12-01")).toBe("09:05:07");
	});

	it("別の日は月日と時分で表す", () => {
		const at = new Date(2026, 10, 30, 23, 59, 1).toISOString();

		expect(formatClock(at, "2026-12-01")).toBe("11/30 23:59");
	});
});
