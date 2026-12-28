import { describe, expect, it } from "vitest";

import {
	conversationScopeKey,
	conversationScopeSchema,
	parseConversationScopeKey,
} from "./conversation-scope";

describe("conversationScope", () => {
	it("scope種別を含む安定keyを作る", () => {
		expect(
			conversationScopeKey({
				kind: "guild_thread",
				guildId: "100",
				parentChannelId: "200",
				threadId: "300",
			}),
		).toBe("guild_thread:100:200:300");
	});

	it.each([
		{ kind: "guild_channel", guildId: "100", channelId: "200" },
		{ kind: "guild_thread", guildId: "100", parentChannelId: "200", threadId: "300" },
		{ kind: "dm", channelId: "100", userId: "200" },
	] as const)("$kind のkeyから元のscopeに戻す", (scope) => {
		expect(parseConversationScopeKey(conversationScopeKey(scope))).toEqual(scope);
	});

	it.each(["webhook", "dm:100", "dm:100:200:300", "guild_channel:100:general"])(
		"keyの形に合わない %s はnullにする",
		(key) => {
			expect(parseConversationScopeKey(key)).toBeNull();
		},
	);

	it("未知fieldを拒否する", () => {
		expect(
			conversationScopeSchema.safeParse({
				kind: "dm",
				channelId: "100",
				userId: "200",
				guildId: "300",
			}).success,
		).toBe(false);
	});
});
