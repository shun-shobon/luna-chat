import { z } from "zod";

import type { ConversationSession } from "../../conversation/domain/conversation-session";
import type { LunaEvent } from "../../event/domain/luna-event";
import {
	conversationScopeKey,
	conversationScopeSchema,
	parseConversationScopeKey,
} from "./conversation-scope";
import type { ConversationScope } from "./conversation-scope";
import { discordIdSchema } from "./discord-id";
import type { DiscordMessage, DiscordReactionEmoji } from "./discord-message";

export const DISCORD_EVENT_SOURCE = "discord/main";
export const DISCORD_MESSAGE_CREATED_EVENT_TYPE = "discord.message.created.v1";
export const DISCORD_MESSAGE_EDITED_EVENT_TYPE = "discord.message.edited.v1";
export const DISCORD_MESSAGE_DELETED_EVENT_TYPE = "discord.message.deleted.v1";
export const DISCORD_REACTION_ADDED_EVENT_TYPE = "discord.reaction.added.v1";
export const DISCORD_REACTION_REMOVED_EVENT_TYPE = "discord.reaction.removed.v1";

const SESSION_KEY_PREFIX = "discord:";

export function createDiscordConversationSession(scope: ConversationScope): ConversationSession {
	return {
		key: `${SESSION_KEY_PREFIX}${conversationScopeKey(scope)}`,
		source: DISCORD_EVENT_SOURCE,
		context: scope,
	};
}

// Discordの会話セッションのキーでなければ null を返す。
export function parseDiscordConversationKey(sessionKey: string): ConversationScope | null {
	if (!sessionKey.startsWith(SESSION_KEY_PREFIX)) {
		return null;
	}
	return parseConversationScopeKey(sessionKey.slice(SESSION_KEY_PREFIX.length));
}

export function createDiscordMessageEvent(
	session: ConversationSession,
	message: DiscordMessage,
): LunaEvent {
	return {
		id: message.id,
		type: DISCORD_MESSAGE_CREATED_EVENT_TYPE,
		source: DISCORD_EVENT_SOURCE,
		subject: session.key,
		occurredAt: message.timestamp,
		data: { scope: session.context, message },
	};
}

const speakerSchema = z.object({
	message: z.object({ author: z.object({ id: discordIdSchema }) }),
});

// 投稿した人。編集やリアクションなど、発言でない入力では空。
export function discordSpeakersOf(event: LunaEvent): readonly string[] {
	if (event.type !== DISCORD_MESSAGE_CREATED_EVENT_TYPE) return [];
	return [speakerSchema.parse(event.data).message.author.id];
}

export function createDiscordMessageEditedEvent(
	session: ConversationSession,
	input: Readonly<{ id: string; editedAt: string; message: DiscordMessage }>,
): LunaEvent {
	return {
		id: input.id,
		type: DISCORD_MESSAGE_EDITED_EVENT_TYPE,
		source: DISCORD_EVENT_SOURCE,
		subject: session.key,
		occurredAt: input.editedAt,
		data: { scope: session.context, message: input.message },
	};
}

export function createDiscordMessageDeletedEvent(
	session: ConversationSession,
	input: Readonly<{ id: string; messageId: string; occurredAt: Date }>,
): LunaEvent {
	return {
		id: input.id,
		type: DISCORD_MESSAGE_DELETED_EVENT_TYPE,
		source: DISCORD_EVENT_SOURCE,
		subject: session.key,
		occurredAt: input.occurredAt.toISOString(),
		data: { scope: session.context, messageId: input.messageId },
	};
}

export function createDiscordReactionEvent(
	session: ConversationSession,
	input: Readonly<{
		id: string;
		action: "added" | "removed";
		emoji: DiscordReactionEmoji;
		messageId: string;
		occurredAt: Date;
		user: Readonly<{ id: string; username: string; displayName: string | null }>;
	}>,
): LunaEvent {
	return {
		id: input.id,
		type:
			input.action === "added"
				? DISCORD_REACTION_ADDED_EVENT_TYPE
				: DISCORD_REACTION_REMOVED_EVENT_TYPE,
		source: DISCORD_EVENT_SOURCE,
		subject: session.key,
		occurredAt: input.occurredAt.toISOString(),
		data: {
			scope: session.context,
			messageId: input.messageId,
			emoji: input.emoji,
			user: { ...input.user },
		},
	};
}

export function isDiscordConversationSession(
	session: Pick<ConversationSession, "context" | "source">,
): boolean {
	return (
		session.source === DISCORD_EVENT_SOURCE &&
		conversationScopeSchema.safeParse(session.context).success
	);
}
