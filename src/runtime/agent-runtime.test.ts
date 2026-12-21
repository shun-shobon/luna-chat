import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { describe, expect, it } from "vitest";

import { createAgentModels } from "./agent-runtime";

describe("createAgentModels", () => {
	const models = createAgentModels("/nonexistent/luna-home");

	it("pi-ai のカタログにない gpt-6.2-sol を 6.1 Sol と同じ定義で足す", () => {
		const gpt61Sol = models.getModel("openai-codex", "gpt-6.1-sol");
		const gpt62Sol = models.getModel("openai-codex", "gpt-6.2-sol");

		expect(gpt61Sol).toBeDefined();
		expect(gpt62Sol).toEqual({ ...gpt61Sol, id: "gpt-6.2-sol", name: "GPT-6.2 Sol" });
		expect(gpt62Sol?.contextWindow).toBe(500_000);
		if (gpt62Sol === undefined) return;
		expect(getSupportedThinkingLevels(gpt62Sol)).not.toContain("off");
	});

	it.each([
		["gpt-6.2-astra", "GPT-6.2 Astra"],
		["gpt-6.3-astra", "GPT-6.3 Astra"],
	])("pi-ai のカタログにない %s を 6 Astra の定義と新しい Astra の料金で足す", (id, name) => {
		const gpt6Astra = models.getModel("openai-codex", "gpt-6-astra");
		const astra = models.getModel("openai-codex", id);

		expect(gpt6Astra).toBeDefined();
		expect(astra).toEqual({
			...gpt6Astra,
			id,
			name,
			cost: {
				input: 8,
				output: 40,
				cacheRead: 0.4,
				cacheWrite: 10,
				tiers: [
					{ inputTokensAbove: 272_000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 },
				],
			},
		});
		expect(astra?.contextWindow).toBe(272_000);
		if (astra === undefined) return;
		expect(getSupportedThinkingLevels(astra)).not.toContain("off");
	});

	it("足したモデルは一覧に1件ずつだけ載る", () => {
		const ids = models.getModels("openai-codex").map((model) => model.id);

		expect(ids.filter((id) => id === "gpt-6.2-sol")).toHaveLength(1);
		expect(ids.filter((id) => id === "gpt-6.2-astra")).toHaveLength(1);
		expect(ids.filter((id) => id === "gpt-6.3-astra")).toHaveLength(1);
	});

	it("Antigravity の Neon と Hydrogen を agy を起動せずに載せる", () => {
		const ids = models.getModels("antigravity").map((model) => model.id);

		expect(ids).toEqual(["gemini-4-neon", "gemini-4-hydrogen"]);
	});
});
