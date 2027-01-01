import { describe, expect, it } from "vitest";

import { toolCallsLabel } from "./tool-calls-label";

describe("toolCallsLabel", () => {
	it.each([
		[{}, "なし"],
		[{ read: 1, web_run: 7 }, "web_run 7回・read 1回"],
	])("%o を「%s」と表す", (toolCalls, expected) => {
		expect(toolCallsLabel(toolCalls)).toBe(expected);
	});
});
