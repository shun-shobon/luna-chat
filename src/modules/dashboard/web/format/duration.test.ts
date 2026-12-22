import { describe, expect, it } from "vitest";

import { formatDuration, formatElapsed, formatRemaining } from "./duration";

describe("formatDuration", () => {
	it.each([
		[0, "0秒"],
		[59_999, "59秒"],
		[60_000, "1分0秒"],
		[3_599_000, "59分59秒"],
		[3_600_000, "1時間0分"],
		[86_399_000, "23時間59分"],
		[86_400_000, "1日0時間"],
		[273_600_000, "3日4時間"],
		[-5000, "0秒"],
	])("%i ミリ秒を %s と表す", (milliseconds, expected) => {
		expect(formatDuration(milliseconds)).toBe(expected);
	});
});

describe("formatElapsed", () => {
	it("時刻から今までの経過時間を表す", () => {
		const now = Date.parse("2026-12-01T00:01:30.000Z");

		expect(formatElapsed("2026-12-01T00:00:00.000Z", now)).toBe("1分30秒");
	});
});

describe("formatRemaining", () => {
	it("予定時刻までの残り時間を表す", () => {
		const now = Date.parse("2026-12-01T00:00:00.000Z");

		expect(formatRemaining("2026-12-01T02:30:00.000Z", now)).toBe("あと2時間30分");
	});

	it("予定時刻を過ぎていれば「まもなく」とする", () => {
		const now = Date.parse("2026-12-01T00:00:00.000Z");

		expect(formatRemaining("2026-11-30T23:59:59.000Z", now)).toBe("まもなく");
	});
});
