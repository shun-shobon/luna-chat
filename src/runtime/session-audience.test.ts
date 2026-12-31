import { describe, expect, it } from "vitest";

import type { ToolOrigin } from "../modules/tool/domain/tool";
import { sessionAudienceOf } from "./session-audience";
import type { SessionAudience } from "./session-audience";

describe("sessionAudienceOf", () => {
	it.each<[string, ToolOrigin, SessionAudience]>([
		[
			"Discordの会話",
			conversation("discord:guild_channel:1:2", "discord/main"),
			{ kind: "conversation", audience: "discord" },
		],
		[
			"HTTPの会話",
			conversation("http:client-1", "http"),
			{ kind: "conversation", audience: "http" },
		],
		[
			"端末ごとのAssistの会話",
			conversation("home_assistant:assist:device:kitchen", "home_assistant"),
			{ kind: "conversation", audience: "assist" },
		],
		[
			"HAの会話IDごとのAssistの会話",
			conversation("home_assistant:assist:conversation:abc", "home_assistant"),
			{ kind: "conversation", audience: "assist" },
		],
		[
			"HAの状態変化の会話",
			conversation("home_assistant:state_changes", "home_assistant"),
			{ kind: "conversation", audience: "other" },
		],
		[
			"HTTPのワンショット実行",
			{ kind: "event", eventId: "e1", eventType: "site.visit.v1", eventSource: "http" },
			{ kind: "event", audience: "http" },
		],
		[
			"スケジュール",
			{
				kind: "event",
				eventId: "e1",
				eventType: "system.schedule.fired.v1",
				eventSource: "system/schedule",
			},
			{ kind: "event", audience: "other" },
		],
		[
			"スケジュール",
			{
				kind: "event",
				eventId: "e1",
				eventType: "system.schedule.fired.v1",
				eventSource: "system/schedule",
			},
			{ kind: "event", audience: "other" },
		],
		["作業エージェント", { kind: "worker", workerId: "w1" }, { kind: "worker" }],
	])("%sの区分を決める", (_label, origin, expected) => {
		expect(sessionAudienceOf(origin)).toEqual(expected);
	});

	it.each([
		["送信元を知らない会話", conversation("slack:channel:1", "slack/main")],
		["Assistでも状態変化でもないHAの会話", conversation("home_assistant:other", "home_assistant")],
	])("%sは区分を推測せずに失敗する", (_label, origin) => {
		expect(() => sessionAudienceOf(origin)).toThrow("Unknown conversation session");
	});
});

function conversation(key: string, source: string): ToolOrigin {
	return { kind: "conversation", session: { key, source, context: {} } };
}
