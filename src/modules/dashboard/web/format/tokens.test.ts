import { describe, expect, it } from "vitest";

import { formatTokenCount, formatTokensCompact } from "./tokens";

describe("formatTokenCount", () => {
	it("桁区切りの整数で表す", () => {
		expect(formatTokenCount(147_853_919)).toBe("147,853,919");
	});
});

describe("formatTokensCompact", () => {
	it.each([
		[0, "0"],
		[9999, "9999"],
		[12_345, "1.2万"],
		[586_136, "58.6万"],
		[150_000_000, "1.5億"],
		[2_000_000_000_000, "2兆"],
	])("%i を %s と表す", (tokens, expected) => {
		expect(formatTokensCompact(tokens)).toBe(expected);
	});
});
