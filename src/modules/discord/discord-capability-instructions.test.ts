import { describe, expect, it } from "vitest";

import {
	DISCORD_CONVERSATION_INSTRUCTIONS,
	DISCORD_REMOTE_INSTRUCTIONS,
} from "./discord-capability-instructions";

describe("Discordの開発者指示", () => {
	it("固定の指示を保持する", () => {
		expect({
			DISCORD_CONVERSATION_INSTRUCTIONS,
			DISCORD_REMOTE_INSTRUCTIONS,
		}).toMatchSnapshot();
	});
});
