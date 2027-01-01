import { describe, expect, it } from "vitest";

import { SUBAGENT_INSTRUCTIONS, SUBAGENT_SESSION_INSTRUCTIONS } from "./subagent-instructions";

describe("サブエージェントの指示", () => {
	it("固定の指示を保持する", () => {
		expect({ SUBAGENT_INSTRUCTIONS, SUBAGENT_SESSION_INSTRUCTIONS }).toMatchSnapshot();
	});
});
