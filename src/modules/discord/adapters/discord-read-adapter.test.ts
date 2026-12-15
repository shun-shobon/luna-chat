import { ChannelType } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import { DiscordReadAdapter } from "./discord-read-adapter";
import type { DiscordReadClient } from "./discord-read-adapter";

describe("DiscordReadAdapter", () => {
	it("cursor付きhistoryを取得し、検証後にtimestampとIDの昇順へ並べる", async () => {
		const fetchMessages = vi.fn(async () => [
			createMessage({ id: "102", createdAt: new Date("2026-07-23T01:01:00.000Z") }),
			createMessage({ id: "101", createdAt: new Date("2026-07-23T01:00:00.000Z") }),
		]);
		const adapter = new DiscordReadAdapter(createClient({ fetchMessages }));

		const messages = await adapter.readMessageHistory({
			channelId: "300",
			limit: 20,
			beforeMessageId: "100",
		});

		expect(messages.map((message) => message.id)).toEqual(["101", "102"]);
		expect(fetchMessages).toHaveBeenCalledWith({
			channelId: "300",
			limit: 20,
			beforeMessageId: "100",
		});
	});

	it("channelとGuild emojiのSDK responseをstrictに検証する", async () => {
		const adapter = new DiscordReadAdapter(createClient());

		await expect(adapter.listChannels({})).resolves.toEqual([
			{
				kind: "guild_channel",
				id: "300",
				guildId: "200",
				guildName: "Luna Lab",
				name: "general",
			},
		]);
		await expect(adapter.listGuildEmojis({ guildId: "200" })).resolves.toEqual([EMOJI]);
	});

	it.each([
		{ filter: {}, expected: ["600", "400", "300", "500"] },
		{ filter: { query: "GEN" }, expected: ["400", "300"] },
		{ filter: { query: "ali" }, expected: ["600"] },
		{ filter: { guildId: "200" }, expected: ["400", "300"] },
		{ filter: { guildId: "201", query: "general" }, expected: [] },
		{ filter: { kind: "guild_thread" }, expected: ["400"] },
		{ filter: { kind: "dm", guildId: "200" }, expected: [] },
	] as const)("channelを条件ですべて絞り込む: $filter", async ({ filter, expected }) => {
		const adapter = new DiscordReadAdapter(
			createClient({ listChannels: vi.fn(async () => CHANNELS) }),
		);

		const channels = await adapter.listChannels(filter);

		expect(channels.map((channel) => channel.id)).toEqual(expected);
	});

	it("Guild emojiを名前の部分一致で大文字・小文字を区別せずに絞り込む", async () => {
		const adapter = new DiscordReadAdapter(
			createClient({
				fetchGuildEmojis: vi.fn(async () => [
					EMOJI,
					{ ...EMOJI, id: "501", name: "LunaSmile", mention: "<:LunaSmile:501>" },
					{ ...EMOJI, id: "502", name: "sun", mention: "<:sun:502>" },
				]),
			}),
		);

		const emojis = await adapter.listGuildEmojis({ guildId: "200", query: "LUNA" });

		expect(emojis.map((emoji) => emoji.id)).toEqual(["500", "501"]);
	});

	it("不正なSDK responseを欠落扱いにせず失敗させる", async () => {
		const adapter = new DiscordReadAdapter(
			createClient({ listChannels: vi.fn(async () => [{ id: "not-snowflake" }]) }),
		);

		await expect(adapter.listChannels({})).rejects.toThrow(ZodError);
	});
});

const EMOJI = {
	id: "500",
	guildId: "200",
	name: "luna",
	animated: false,
	available: true,
	mention: "<:luna:500>",
	url: "https://cdn.discordapp.com/emojis/500.webp",
};

const CHANNELS = [
	{ kind: "guild_channel", id: "300", guildId: "200", guildName: "Luna Lab", name: "general" },
	{
		kind: "guild_thread",
		id: "400",
		guildId: "200",
		guildName: "Luna Lab",
		name: "General Thread",
		parentChannelId: "300",
	},
	{ kind: "guild_channel", id: "500", guildId: "201", guildName: "Other", name: "random" },
	{ kind: "dm", id: "600", recipientId: "700", recipientUsername: "alice" },
];

function createClient(overrides: Partial<DiscordReadClient> = {}): DiscordReadClient {
	return {
		fetchMessages: vi.fn(async () => []),
		listChannels: vi.fn(async () => [
			{
				kind: "guild_channel",
				id: "300",
				guildId: "200",
				guildName: "Luna Lab",
				name: "general",
			},
		]),
		fetchGuildEmojis: vi.fn(async () => [EMOJI]),
		...overrides,
	};
}

function createMessage(overrides: Readonly<Record<string, unknown>> = {}) {
	return {
		id: "100",
		createdAt: new Date("2026-07-23T01:00:00.000Z"),
		system: false,
		guild: { id: "200", name: "Luna Lab" },
		channel: {
			id: "300",
			type: ChannelType.GuildText,
			name: "general",
			parentId: null,
			recipient: null,
		},
		author: {
			id: "400",
			username: "alice",
			globalName: "Alice",
			bot: false,
			system: false,
		},
		member: { displayName: "Alice" },
		webhookId: null,
		content: "hello",
		attachments: new Map(),
		stickers: new Map(),
		reactions: { cache: new Map() },
		mentions: {
			users: new Map(),
			roles: new Map(),
			channels: new Map(),
			everyone: false,
		},
		reference: null,
		...overrides,
	};
}
