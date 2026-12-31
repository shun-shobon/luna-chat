import { ChannelType } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import { createDiscordConversationSession } from "../domain/discord-event";
import type {
	DiscordActionClient,
	MessageChannel,
	SendableChannel,
} from "./discord-action-adapter";
import { DiscordConversationAddresses } from "./discord-conversation-addresses";

describe("DiscordConversationAddresses", () => {
	it("Guildチャンネルの宛先を、そのチャンネルの会話へ解決する", async () => {
		const addresses = create(client({ id: "200", type: ChannelType.GuildText, guildId: "300" }));

		await expect(addresses.resolve({ kind: "channel", channelId: "200" })).resolves.toEqual({
			key: "discord:guild_channel:300:200",
			source: "discord/main",
			context: { kind: "guild_channel", guildId: "300", channelId: "200" },
		});
	});

	it("スレッドの宛先を、親チャンネルを含むスレッドの会話へ解決する", async () => {
		const addresses = create(
			client({ id: "210", type: ChannelType.PublicThread, guildId: "300", parentId: "200" }),
		);

		await expect(addresses.resolve({ kind: "channel", channelId: "210" })).resolves.toMatchObject({
			context: { kind: "guild_thread", guildId: "300", parentChannelId: "200", threadId: "210" },
		});
	});

	it("DMの宛先は、DMを開いてから解決する", async () => {
		const createDM = vi.fn(async (_userId: string) => dmChannel("500"));
		const addresses = create({ channels: { fetch: vi.fn() }, users: { createDM } });

		await expect(addresses.resolve({ kind: "dm_user", userId: "100" })).resolves.toMatchObject({
			context: { kind: "dm", channelId: "500", userId: "100" },
		});
		expect(createDM).toHaveBeenCalledWith("100");
	});

	it("allow_dmが無効ならDMの宛先を拒否する", async () => {
		const addresses = create(
			{ channels: { fetch: vi.fn() }, users: { createDM: vi.fn(async () => dmChannel("500")) } },
			false,
		);

		await expect(addresses.resolve({ kind: "dm_user", userId: "100" })).rejects.toThrow("allow_dm");
	});

	it("投稿できないチャンネルを拒否する", async () => {
		const addresses = create(
			client({ id: "200", type: ChannelType.GuildCategory, guildId: "300" }, false),
		);

		await expect(addresses.resolve({ kind: "channel", channelId: "200" })).rejects.toThrow(
			"cannot hold a conversation",
		);
	});

	it("IDの形をしていない宛先を、Discordに問い合わせる前に拒否する", async () => {
		const discord = client({});
		const addresses = create(discord);

		await expect(addresses.resolve({ kind: "channel", channelId: "general" })).rejects.toThrow(
			ZodError,
		);
		expect(discord.channels.fetch).not.toHaveBeenCalled();
	});

	it("チャンネルの取得の例外をそのまま返す", async () => {
		const addresses = create({
			channels: {
				fetch: vi.fn(async () => {
					throw new Error("Unknown Channel");
				}),
			},
			users: { createDM: vi.fn() },
		});

		await expect(addresses.resolve({ kind: "channel", channelId: "200" })).rejects.toThrow(
			"Unknown Channel",
		);
	});

	it.each([
		[
			"Guildチャンネル",
			{ kind: "guild_channel", guildId: "300", channelId: "200" },
			{ kind: "channel", channelId: "200" },
		],
		[
			"スレッド",
			{ kind: "guild_thread", guildId: "300", parentChannelId: "200", threadId: "210" },
			{ kind: "channel", channelId: "210" },
		],
		["DM", { kind: "dm", channelId: "500", userId: "100" }, { kind: "dm_user", userId: "100" }],
	] as const)("%sの会話を宛先で表す", (_label, scope, address) => {
		const addresses = create(client({}));

		expect(addresses.addressOf(createDiscordConversationSession(scope))).toEqual(address);
	});

	it("Discord以外の会話は宛先を持たない", () => {
		const addresses = create(client({}));

		expect(
			addresses.addressOf({ key: "http:webhook", source: "http", context: null }),
		).toBeUndefined();
	});
});

function client(
	channel: Record<string, unknown>,
	sendable = true,
): Pick<DiscordActionClient, "channels" | "users"> {
	return {
		channels: {
			fetch: vi.fn(async () => ({
				...channel,
				isSendable(): this is SendableChannel {
					return sendable;
				},
				isTextBased(): this is MessageChannel {
					return sendable;
				},
			})),
		},
		users: { createDM: vi.fn() },
	};
}

function dmChannel(id: string): SendableChannel {
	return { id, send: vi.fn() };
}

function create(
	discord: Pick<DiscordActionClient, "channels" | "users">,
	allowDm = true,
): DiscordConversationAddresses {
	return new DiscordConversationAddresses(discord, () => allowDm);
}
