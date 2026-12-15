import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { describe, expect, it } from "vitest";

import { ANTIGRAVITY_MODELS, antigravitySelection } from "./model-catalog";

describe("ANTIGRAVITY_MODELS", () => {
	it("Neon と Hydrogen を low・medium・high・xhigh の推論強度で載せ、料金は0にする", () => {
		expect(
			ANTIGRAVITY_MODELS.map((model) => [model.id, getSupportedThinkingLevels(model)]),
		).toEqual([
			["gemini-4-neon", ["low", "medium", "high", "xhigh"]],
			["gemini-4-hydrogen", ["low", "medium", "high", "xhigh"]],
		]);
		for (const model of ANTIGRAVITY_MODELS) {
			expect(model.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
			expect(model.input).toEqual(["text", "image"]);
		}
	});

	it("文脈長は Neon が公式の 512K、Hydrogen が agy の報告する 1M、最大出力はどちらも 262144", () => {
		expect(
			ANTIGRAVITY_MODELS.map((model) => [model.id, model.contextWindow, model.maxTokens]),
		).toEqual([
			["gemini-4-neon", 524_288, 262_144],
			["gemini-4-hydrogen", 1_048_576, 262_144],
		]);
	});
});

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
