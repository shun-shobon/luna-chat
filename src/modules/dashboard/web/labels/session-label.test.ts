import { describe, expect, it } from "vitest";

import { sessionLabel } from "./session-label";

describe("sessionLabel", () => {
	it.each([
		["DM", "discord:dm:1", { kind: "dm", channelId: "1", userId: "2" }, "DM 2"],
		["スレッド", "discord:t", { kind: "guild_thread", threadId: "30" }, "スレッド 30"],
		["チャンネル", "discord:c", { kind: "guild_channel", channelId: "20" }, "チャンネル 20"],
		["HTTP", "http:webhook", null, "HTTP webhook"],
		["HAの状態変化", "home_assistant:state_changes", null, "Home Assistantの状態変化"],
		["Assistの端末名", "home_assistant:assist:x", { device_name: "居間" }, "Assist 居間"],
		["Assistのエリア名", "home_assistant:assist:x", { area_name: "寝室" }, "Assist 寝室"],
		["Assistの名前なし", "home_assistant:assist:kitchen", null, "Assist kitchen"],
		["その他", "custom:key", "text", "custom:key"],
	])("%s の会話に名前を付ける", (_label, key, context, expected) => {
		expect(sessionLabel(key, context, {})).toBe(expected);
	});

	it.each([
		[
			"チャンネル",
			{ kind: "guild_channel", guildName: "Luna Lab", channelName: "general" },
			"#general（Luna Lab）",
		],
		[
			"スレッド",
			{
				kind: "guild_thread",
				guildName: "Luna Lab",
				parentChannelName: "general",
				threadName: "相談",
			},
			"#general › 相談（Luna Lab）",
		],
		[
			"親が見えないスレッド",
			{
				kind: "guild_thread",
				guildName: "Luna Lab",
				parentChannelName: null,
				threadName: "相談",
			},
			"スレッド 相談（Luna Lab）",
		],
		["DM", { kind: "dm", userName: "しゅん" }, "DM しゅん"],
	] as const)("名前が分かる%sは、文脈がなくても名前で表す", (_label, name, expected) => {
		expect(sessionLabel("discord:x", null, { "discord:x": name })).toBe(expected);
	});
});
