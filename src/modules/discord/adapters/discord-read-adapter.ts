import { ChannelType, formatEmoji } from "discord.js";
import type { Client, DMChannel } from "discord.js";
import { z } from "zod";

import { discordIdSchema } from "../domain/discord-id";
import { discordChannelSummarySchema, discordGuildEmojiSchema } from "../ports/discord-read-port";
import type {
	DiscordChannelFilter,
	DiscordChannelSummary,
	DiscordGuildEmoji,
	DiscordGuildEmojiFilter,
	DiscordReadPort,
	ReadMessageHistoryInput,
} from "../ports/discord-read-port";
import { toDiscordMessage } from "./discord-message-adapter";

export interface DiscordReadClient {
	fetchMessages(input: ReadMessageHistoryInput): Promise<readonly unknown[]>;
	listChannels(): Promise<unknown>;
	fetchGuildEmojis(guildId: string): Promise<unknown>;
}

export class DiscordReadAdapter implements DiscordReadPort {
	constructor(private readonly client: DiscordReadClient) {}

	async readMessageHistory(input: ReadMessageHistoryInput) {
		const messages = await this.client.fetchMessages(input);
		return messages
			.map((message) => toDiscordMessage(message))
			.toSorted((left, right) =>
				left.timestamp === right.timestamp
					? left.id.localeCompare(right.id)
					: left.timestamp.localeCompare(right.timestamp),
			);
	}

	async listChannels(filter: DiscordChannelFilter): Promise<readonly DiscordChannelSummary[]> {
		const channels = z.array(discordChannelSummarySchema).parse(await this.client.listChannels());
		return channels
			.filter((channel) => matchesChannel(channel, filter))
			.toSorted((left, right) => channelSortKey(left).localeCompare(channelSortKey(right)));
	}

	async listGuildEmojis(filter: DiscordGuildEmojiFilter): Promise<readonly DiscordGuildEmoji[]> {
		const emojis = z
			.array(discordGuildEmojiSchema)
			.parse(await this.client.fetchGuildEmojis(filter.guildId));
		return emojis
			.filter((emoji) => matchesQuery(emoji.name, filter.query))
			.toSorted((left, right) => left.name.localeCompare(right.name));
	}
}

export function createDiscordReadClient(client: Client): DiscordReadClient {
	return {
		fetchMessages: async (input) => {
			const channel = await client.channels.fetch(input.channelId, { force: true });
			if (channel == null || !channel.isTextBased()) {
				throw new Error(`Discord channel does not provide message history: ${input.channelId}`);
			}
			const messages = await channel.messages.fetch({
				cache: false,
				limit: input.limit,
				...(input.beforeMessageId === undefined ? {} : { before: input.beforeMessageId }),
				...(input.afterMessageId === undefined ? {} : { after: input.afterMessageId }),
				...(input.aroundMessageId === undefined ? {} : { around: input.aroundMessageId }),
			});
			return Array.from(messages.values());
		},
		listChannels: async () => {
			// viewable は client.user を前提に判定する。
			if (client.user == null) throw new Error("Discord client is not authenticated");
			const guildSummaries = await client.guilds.fetch();
			const guildChannelGroups = await Promise.all(
				Array.from(guildSummaries.values()).map(async (guildSummary) => {
					const guild = await client.guilds.fetch(guildSummary.id);
					const [channels, activeThreads] = await Promise.all([
						guild.channels.fetch(),
						guild.channels.fetchActiveThreads(false),
					]);
					const guildChannels = Array.from(channels.values()).flatMap((channel) => {
						if (channel == null || !channel.isTextBased() || !channel.viewable) {
							return [];
						}
						return [
							{
								kind: "guild_channel",
								id: channel.id,
								guildId: guild.id,
								guildName: guild.name,
								name: channel.name,
							},
						];
					});
					const threads = Array.from(activeThreads.threads.values())
						.filter((thread) => thread.viewable)
						.map((thread) => ({
							kind: "guild_thread",
							id: thread.id,
							guildId: guild.id,
							guildName: guild.name,
							name: thread.name,
							parentChannelId: thread.parentId,
						}));
					return [guildChannels, threads];
				}),
			);
			const directMessages = Array.from(client.channels.cache.values())
				.filter((channel): channel is DMChannel => channel.type === ChannelType.DM)
				.map((channel) => {
					const recipient = z
						.object({ id: discordIdSchema, username: z.string().min(1) })
						.parse(channel.recipient);
					return {
						kind: "dm",
						id: channel.id,
						recipientId: recipient.id,
						recipientUsername: recipient.username,
					};
				});
			return [...guildChannelGroups.flat(2), ...directMessages];
		},
		fetchGuildEmojis: async (guildId) => {
			const guild = await client.guilds.fetch(guildId);
			const emojis = await guild.emojis.fetch();
			return Array.from(emojis.values()).map((emoji) => toGuildEmoji(guildId, emoji));
		},
	};
}

function toGuildEmoji(
	guildId: string,
	emoji: {
		id: string;
		name: string | null;
		animated: boolean | null;
		available: boolean | null;
		imageURL(options: Readonly<{ extension: "gif" | "webp" }>): string;
	},
): unknown {
	const name = z.string().min(1).parse(emoji.name);
	const animated = emoji.animated ?? false;
	return {
		id: emoji.id,
		guildId,
		name,
		animated,
		available: emoji.available ?? false,
		mention: formatEmoji({ id: emoji.id, name, animated }),
		url: emoji.imageURL({ extension: animated ? "gif" : "webp" }),
	};
}

function matchesChannel(channel: DiscordChannelSummary, filter: DiscordChannelFilter): boolean {
	if (filter.kind !== undefined && channel.kind !== filter.kind) return false;
	if (channel.kind === "dm") {
		return filter.guildId === undefined && matchesQuery(channel.recipientUsername, filter.query);
	}
	if (filter.guildId !== undefined && channel.guildId !== filter.guildId) return false;
	return matchesQuery(channel.name, filter.query);
}

function matchesQuery(name: string, query: string | undefined): boolean {
	return query === undefined || name.toLowerCase().includes(query.toLowerCase());
}

function channelSortKey(channel: DiscordChannelSummary): string {
	return channel.kind === "dm"
		? `dm:${channel.recipientUsername}:${channel.id}`
		: `${channel.guildName}:${channel.name}:${channel.id}`;
}
