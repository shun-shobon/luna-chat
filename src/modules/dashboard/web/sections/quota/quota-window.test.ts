import { describe, expect, it } from "vitest";

import { describeWindow, quotaTone, tightestWindow, windowLabel } from "./quota-window";

describe("windowLabel", () => {
	it.each([
		[90, "90分"],
		[300, "5時間"],
		[1440, "1日"],
		[10_080, "週"],
	])("%d分を %s と表す", (minutes, expected) => {
		expect(windowLabel(minutes)).toBe(expected);
	});
});

describe("quotaTone", () => {
	it.each([
		[74.9, "normal"],
		[75, "warning"],
		[89.9, "warning"],
		[90, "critical"],
	])("%d%% は %s", (percent, expected) => {
		expect(quotaTone(percent)).toBe(expected);
	});
});

describe("tightestWindow", () => {
	it("すべての枠のうち使用率が最も高いものを、枠の名前付きで返す", () => {
		const tightest = tightestWindow(
			usage([
				{ name: null, windows: [quotaWindow(20, 300), quotaWindow(40, 10_080)] },
				{ name: "Fable", windows: [quotaWindow(80, 10_080)] },
			]),
		);

		expect(tightest).toEqual({ limitName: "Fable", window: quotaWindow(80, 10_080) });
		expect(tightest === undefined ? null : describeWindow(tightest)).toBe("Fable・週");
	});

	it("使用率のある枠がなければ undefined を返す", () => {
		expect(tightestWindow(usage([{ name: null, windows: [] }]))).toBeUndefined();
	});
});

function quotaWindow(usedPercent: number, windowMinutes: number) {
	return { usedPercent, windowMinutes, resetsAt: null };
}

function usage(limits: Parameters<typeof tightestWindow>[0]["limits"]) {
	return {
		status: "available",
		fetchedAt: "2026-12-23T00:00:00.000Z",
		planType: null,
		limits,
	} as const;
}
