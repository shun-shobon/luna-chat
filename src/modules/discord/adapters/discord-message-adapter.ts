import { ChannelType, Constants } from "discord.js";
import { z } from "zod";

import { conversationScopeSchema } from "../domain/conversation-scope";
import type { ConversationScope } from "../domain/conversation-scope";
import { discordIdSchema } from "../domain/discord-id";
import { discordMessageSchema, discordReactionEmojiSchema } from "../domain/discord-message";
import type { DiscordMessage, DiscordReactionEmoji } from "../domain/discord-message";
import type {
	DiscordGatewayMessage,
	DiscordGatewayMessageDelete,
	DiscordGatewayMessageEdit,
	DiscordGatewayReaction,
	DiscordGatewayTyping,
	DiscordGatewayVoiceMove,
} from "../ports/discord-gateway-port";

// discord.js の Collection は Map を継承している。
const collectionSchema = z.custom<ReadonlyMap<unknown, unknown>>((value) => value instanceof Map);
const userSchema = z.object({
	id: z.string(),
	username: z.string(),
	globalName: z.string().nullable(),
	bot: z.boolean(),
	system: z.boolean(),
});

const threadMemberManagerSchema = z.object({
	me: z.object({ id: discordIdSchema }).nullable(),
});

const channelSchema = z.object({
	id: z.string(),
	type: z.enum(ChannelType),
	name: z.string().nullable().optional(),
	parentId: z.string().nullable().optional(),
	recipient: userSchema.nullable().optional(),
	members: z.unknown().optional(),
});

const sdkMessageSchema = z.object({
	id: z.string(),
	createdAt: z.date(),
	system: z.boolean(),
	guild: z.object({ id: z.string(), name: z.string() }).nullable(),
	channel: channelSchema,
	author: userSchema,
	member: z.object({ displayName: z.string() }).nullable().optional(),
	webhookId: z.string().nullable(),
	content: z.string(),
	attachments: collectionSchema,
	stickers: collectionSchema,
	reactions: z.object({ cache: collectionSchema }),
	mentions: z.object({
		users: collectionSchema,
		roles: collectionSchema,
		channels: collectionSchema,
		everyone: z.boolean(),
	}),
	reference: z
		.object({
			messageId: z.string().nullable().optional(),
			channelId: z.string().nullable().optional(),
			guildId: z.string().nullable().optional(),
		})
		.nullable(),
});

const attachmentSchema = z.object({
	id: z.string(),
	name: z.string().nullable(),
	url: z.string(),
	contentType: z.string().nullable(),
	size: z.number(),
	width: z.number().nullable(),
	height: z.number().nullable(),
});

const stickerSchema = z.object({
	id: z.string(),
	name: z.string(),
	description: z.string().nullable(),
	format: z.union([z.number(), z.string()]),
});

const emojiSchema = z.object({
	id: z.string().nullable(),
	name: z.string().nullable(),
	animated: z.boolean().nullable(),
});

const reactionSchema = z.object({
	count: z.number(),
	me: z.boolean(),
	emoji: emojiSchema,
});

// partial なメッセージ（キャッシュにないメッセージの削除やリアクション）は id・チャンネル・guildId しか持たない。
const sdkPartialMessageSchema = z.object({
	id: z.string(),
	guildId: z.string().nullable(),
	channel: channelSchema,
});

const sdkUpdatedMessageSchema = sdkMessageSchema.extend({
	editedTimestamp: z.number().nullable(),
});
const sdkPreviousMessageSchema = z.object({ editedTimestamp: z.number().nullable() });
const sdkDeletedMessageSchema = sdkPartialMessageSchema.extend({
	author: z.object({ id: z.string() }).nullable(),
});
const sdkMessageReactionSchema = z.object({
	emoji: emojiSchema,
	message: sdkPartialMessageSchema,
});

const roleSchema = z.object({ id: z.string(), name: z.string().nullable() });
const mentionedChannelSchema = z.object({
	id: z.string(),
	name: z.string().nullable().optional(),
});

const sdkChannelSchema = channelSchema.extend({ guildId: z.string().nullable().optional() });

const sdkTypingSchema = z.object({
	channel: channelSchema,
	guild: z.object({ id: z.string() }).nullable(),
	user: userSchema,
});

const sdkVoiceStateSchema = z.object({
	id: z.string(),
	guild: z.object({ id: z.string() }),
	channelId: z.string().nullable(),
});

export function toDiscordGatewayMessage(message: unknown): DiscordGatewayMessage {
	const parsed = sdkMessageSchema.parse(message);
	return {
		lunaIsThreadMember: resolveLunaIsThreadMember(parsed.channel),
		message: toDiscordMessageFromParsed(parsed),
		scope: resolveScope({ channel: parsed.channel, guildId: parsed.guild?.id ?? null }),
	};
}

// 埋め込みの展開やピン留めでも messageUpdate が届くため、編集時刻が変わった更新だけを編集とする。
export function toDiscordGatewayMessageEdit(
	oldMessage: unknown,
	newMessage: unknown,
): DiscordGatewayMessageEdit | null {
	const previous = sdkPreviousMessageSchema.parse(oldMessage);
	const parsed = sdkUpdatedMessageSchema.parse(newMessage);
	if (parsed.editedTimestamp == null || parsed.editedTimestamp === previous.editedTimestamp) {
		return null;
	}
	return {
		editedAt: new Date(parsed.editedTimestamp).toISOString(),
		message: toDiscordMessageFromParsed(parsed),
		scope: resolveScope({ channel: parsed.channel, guildId: parsed.guild?.id ?? null }),
	};
}

export function toDiscordGatewayMessageDelete(message: unknown): DiscordGatewayMessageDelete {
	const parsed = sdkDeletedMessageSchema.parse(message);
	return {
		authorId: parsed.author == null ? null : discordIdSchema.parse(parsed.author.id),
		messageId: discordIdSchema.parse(parsed.id),
		scope: resolveScope({ channel: parsed.channel, guildId: parsed.guildId }),
	};
}

export function toDiscordGatewayReaction(
	action: DiscordGatewayReaction["action"],
	reaction: unknown,
	user: unknown,
): DiscordGatewayReaction {
	const parsed = sdkMessageReactionSchema.parse(reaction);
	const parsedUser = userSchema.parse(user);
	return {
		action,
		emoji: toReactionEmoji(parsed.emoji),
		messageId: discordIdSchema.parse(parsed.message.id),
		scope: resolveScope({ channel: parsed.message.channel, guildId: parsed.message.guildId }),
		user: {
			id: discordIdSchema.parse(parsedUser.id),
			username: parsedUser.username,
			displayName: parsedUser.globalName,
		},
	};
}

export function toDiscordGatewayTyping(typing: unknown): DiscordGatewayTyping {
	const parsed = sdkTypingSchema.parse(typing);
	return {
		scope: resolveScope({ channel: parsed.channel, guildId: parsed.guild?.id ?? null }),
		userId: discordIdSchema.parse(parsed.user.id),
		isHuman: !parsed.user.bot && !parsed.user.system,
	};
}

// ミュートや画面共有でも voiceStateUpdate が届くため、チャンネルが変わった更新だけを移動とする。
export function toDiscordGatewayVoiceMove(
	oldState: unknown,
	newState: unknown,
): DiscordGatewayVoiceMove | null {
	const previous = sdkVoiceStateSchema.parse(oldState);
	const current = sdkVoiceStateSchema.parse(newState);
	if (previous.channelId === current.channelId) return null;
	return {
		userId: discordIdSchema.parse(current.id),
		guildId: discordIdSchema.parse(current.guild.id),
		fromChannelId: previous.channelId,
		toChannelId: current.channelId,
	};
}

export function toConversationScope(channel: unknown): ConversationScope {
	const parsed = sdkChannelSchema.parse(channel);
	return resolveScope({ channel: parsed, guildId: parsed.guildId ?? null });
}

export function toDiscordMessage(message: unknown): DiscordMessage {
	return toDiscordMessageFromParsed(sdkMessageSchema.parse(message));
}

function toDiscordMessageFromParsed(parsed: z.infer<typeof sdkMessageSchema>): DiscordMessage {
	const replyTo = toReplyReference(parsed);
	return discordMessageSchema.parse({
		id: parsed.id,
		timestamp: parsed.createdAt.toISOString(),
		kind: parsed.system ? "system" : replyTo == null ? "default" : "reply",
		guild: parsed.guild == null ? null : { id: parsed.guild.id, name: parsed.guild.name },
		channel: { id: parsed.channel.id, name: parsed.channel.name ?? null },
		author: {
			id: parsed.author.id,
			kind: authorKind(parsed),
			username: parsed.author.username,
			displayName: parsed.member?.displayName ?? parsed.author.globalName,
		},
		content: parsed.content,
		attachments: collectionValues(parsed.attachments).map((value) => attachmentSchema.parse(value)),
		stickers: collectionValues(parsed.stickers).map((value) => {
			const sticker = stickerSchema.parse(value);
			return {
				id: sticker.id,
				name: sticker.name,
				description: sticker.description,
				format: String(sticker.format),
			};
		}),
		reactions: collectionValues(parsed.reactions.cache).map(toReaction),
		mentions: {
			users: collectionValues(parsed.mentions.users).map((value) => {
				const user = userSchema.parse(value);
				return { id: user.id, username: user.username, displayName: user.globalName };
			}),
			roles: collectionValues(parsed.mentions.roles).map((value) => roleSchema.parse(value)),
			channels: collectionValues(parsed.mentions.channels).map((value) => {
				const channel = mentionedChannelSchema.parse(value);
				return { id: channel.id, name: channel.name ?? null };
			}),
			everyone: parsed.mentions.everyone,
		},
		replyTo,
	});
}

function authorKind(parsed: z.infer<typeof sdkMessageSchema>): DiscordMessage["author"]["kind"] {
	if (parsed.webhookId != null) return "webhook";
	if (parsed.system || parsed.author.system) return "system";
	return parsed.author.bot ? "bot" : "human";
}

export function resolveLunaIsThreadMember(
	channel: Readonly<{ type: ChannelType; members?: unknown }>,
): boolean {
	if (!isThreadChannel(channel.type)) return false;
	return threadMemberManagerSchema.parse(channel.members).me != null;
}

function resolveScope(input: {
	channel: z.infer<typeof channelSchema>;
	guildId: string | null;
}): ConversationScope {
	if (isThreadChannel(input.channel.type)) {
		return conversationScopeSchema.parse({
			kind: "guild_thread",
			guildId: input.guildId,
			parentChannelId: input.channel.parentId,
			threadId: input.channel.id,
		});
	}

	if (isDmChannel(input.channel.type)) {
		return conversationScopeSchema.parse({
			kind: "dm",
			channelId: input.channel.id,
			userId: input.channel.recipient?.id,
		});
	}

	return conversationScopeSchema.parse({
		kind: "guild_channel",
		guildId: input.guildId,
		channelId: input.channel.id,
	});
}

function toReplyReference(message: z.infer<typeof sdkMessageSchema>): DiscordMessage["replyTo"] {
	const messageId = message.reference?.messageId;
	if (messageId == null) return null;

	if (message.guild == null) {
		return {
			kind: "dm",
			channelId: discordIdSchema.parse(message.reference?.channelId),
			messageId,
		};
	}

	return {
		kind: "guild",
		guildId: discordIdSchema.parse(message.reference?.guildId ?? message.guild.id),
		channelId: discordIdSchema.parse(message.reference?.channelId),
		messageId,
	};
}

function toReaction(value: unknown): DiscordMessage["reactions"][number] {
	const reaction = reactionSchema.parse(value);
	return { emoji: toReactionEmoji(reaction.emoji), count: reaction.count, me: reaction.me };
}

function toReactionEmoji(emoji: z.infer<typeof emojiSchema>): DiscordReactionEmoji {
	if (emoji.id == null) {
		return { kind: "unicode", value: z.string().min(1).parse(emoji.name) };
	}
	return discordReactionEmojiSchema.parse({
		kind: "custom",
		id: emoji.id,
		name: emoji.name,
		animated: emoji.animated ?? false,
	});
}

function collectionValues(collection: ReadonlyMap<unknown, unknown>): unknown[] {
	return Array.from(collection.values());
}

export function isThreadChannel(type: ChannelType): boolean {
	return Constants.ThreadChannelTypes.some((threadType) => threadType === type);
}

function isDmChannel(type: ChannelType): boolean {
	return type === ChannelType.DM || type === ChannelType.GroupDM;
}
