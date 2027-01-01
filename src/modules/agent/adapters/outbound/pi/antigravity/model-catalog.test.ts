import { describe, expect, it } from "vitest";

import { antigravitySelection } from "./model-catalog";

describe("antigravitySelection", () => {
	it.each([
		{ level: "low", slug: "gemini-4-hydrogen-low", wire: "LOW" },
		{ level: "medium", slug: "gemini-4-hydrogen-medium", wire: "MEDIUM" },
		{ level: "high", slug: "gemini-4-hydrogen-high", wire: "HIGH" },
		{ level: "xhigh", slug: "gemini-4-hydrogen-xhigh", wire: 100 },
	])("$level は CLI のスラッグ $slug と thinkingLevel $wire にする", ({ level, slug, wire }) => {
		expect(antigravitySelection("gemini-4-hydrogen", level)).toEqual({
			configModel: "gemini-4-hydrogen",
			configThought: level,
			slug,
			thinkingLevel: wire,
		});
	});

	it.each([undefined, "off", "minimal", "max"])("推論強度 %s は受け付けない", (level) => {
		expect(() => antigravitySelection("gemini-4-neon", level)).toThrow("needs a thinking level");
	});

	it("カタログに無いモデルは受け付けない", () => {
		expect(() => antigravitySelection("gemini-4-argon", "low")).toThrow(
			"Unknown Antigravity model: gemini-4-argon",
		);
	});
});
