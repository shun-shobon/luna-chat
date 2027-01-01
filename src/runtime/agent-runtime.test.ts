import { describe, expect, it } from "vitest";

import { createAgentModels } from "./agent-runtime";

describe("createAgentModels", () => {
	const { models } = createAgentModels("/nonexistent/luna-home");

	it("Antigravity の Neon と Hydrogen を agy を起動せずに載せる", () => {
		const ids = models.getModels("antigravity").map((model) => model.id);

		expect(ids).toEqual(["gemini-4-neon", "gemini-4-hydrogen"]);
	});
});
