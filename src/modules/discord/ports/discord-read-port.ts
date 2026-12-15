import { z } from "zod";

import { discordIdSchema } from "../domain/discord-id";
import type { DiscordMessage } from "../domain/discord-message";

export const discordChannelSummarySchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("guild_channel"),
		id: discordIdSchema,
		guildId: discordIdSchema,
		guildName: z.string().min(1),
		name: z.string().min(1),
	}),
	z.strictObject({
		kind: z.literal("guild_thread"),
		id: discordIdSchema,
		guildId: discordIdSchema,
		guildName: z.string().min(1),
		name: z.string().min(1),
		parentChannelId: discordIdSchema,
	}),
	z.strictObject({
		kind: z.literal("dm"),
		id: discordIdSchema,
		recipientId: discordIdSchema,
		recipientUsername: z.string().min(1),
	}),
]);

export const discordGuildEmojiSchema = z.strictObject({
	id: discordIdSchema,
	guildId: discordIdSchema,
	name: z.string().min(1),
	animated: z.boolean(),
	available: z.boolean(),
	mention: z.string().min(1),
	url: z.url(),
});

export type DiscordChannelSummary = z.infer<typeof discordChannelSummarySchema>;
export type DiscordGuildEmoji = z.infer<typeof discordGuildEmojiSchema>;

export type DiscordChannelFilter = Readonly<{
	query?: string | undefined;
	guildId?: string | undefined;
	kind?: DiscordChannelSummary["kind"] | undefined;
}>;

export type DiscordGuildEmojiFilter = Readonly<{
	guildId: string;
	query?: string | undefined;
}>;

export type ReadMessageHistoryInput = Readonly<{
	channelId: string;
	limit: number;
	beforeMessageId?: string | undefined;
	afterMessageId?: string | undefined;
	aroundMessageId?: string | undefined;
}>;

export interface DiscordReadPort {
	readMessageHistory(input: ReadMessageHistoryInput): Promise<readonly DiscordMessage[]>;
	listChannels(filter: DiscordChannelFilter): Promise<readonly DiscordChannelSummary[]>;
	listGuildEmojis(filter: DiscordGuildEmojiFilter): Promise<readonly DiscordGuildEmoji[]>;
}
