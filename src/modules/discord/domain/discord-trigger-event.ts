import type { ConversationSession } from "../../conversation/domain/conversation-session";
import type { LunaEvent } from "../../event/domain/luna-event";
import type { TriggerEvent, TriggerEventType } from "../../trigger/domain/trigger-event";
import type { ConversationScope } from "./conversation-scope";
import {
	DISCORD_EVENT_SOURCE,
	DISCORD_MESSAGE_CREATED_EVENT_TYPE,
	DISCORD_REACTION_ADDED_EVENT_TYPE,
} from "./discord-event";
import type { DiscordMessage, DiscordReactionEmoji } from "./discord-message";

const VOICE_JOINED_EVENT_TYPE = "discord.voice.joined.v1";
const VOICE_LEFT_EVENT_TYPE = "discord.voice.left.v1";

const PLACE_FIELDS = ["guild_id", "channel_id", "parent_channel_id"];
const VOICE_FIELDS = ["user_id", "guild_id", "channel_id"];

export const DISCORD_TRIGGER_EVENTS: readonly TriggerEventType[] = [
	{
		type: DISCORD_MESSAGE_CREATED_EVENT_TYPE,
		fields: ["content", "author_id", "author_kind", ...PLACE_FIELDS],
		hasReceiver: true,
	},
	{
		type: DISCORD_REACTION_ADDED_EVENT_TYPE,
		fields: ["emoji", "user_id", "message_id", ...PLACE_FIELDS],
		hasReceiver: false,
	},
	{ type: VOICE_JOINED_EVENT_TYPE, fields: VOICE_FIELDS, hasReceiver: false },
	{ type: VOICE_LEFT_EVENT_TYPE, fields: VOICE_FIELDS, hasReceiver: false },
];

export function createMessageTriggerEvent(
	input: Readonly<{
		event: LunaEvent;
		message: DiscordMessage;
		scope: ConversationScope;
		receiver: ConversationSession | undefined;
	}>,
): TriggerEvent {
	return {
		event: input.event,
		fields: {
			content: input.message.content,
			author_id: input.message.author.id,
			author_kind: input.message.author.kind,
			...placeFields(input.scope),
		},
		receiver: input.receiver,
	};
}

export function createReactionTriggerEvent(
	input: Readonly<{
		event: LunaEvent;
		emoji: DiscordReactionEmoji;
		messageId: string;
		scope: ConversationScope;
		userId: string;
	}>,
): TriggerEvent {
	return {
		event: input.event,
		fields: {
			emoji: input.emoji.kind === "unicode" ? input.emoji.value : input.emoji.name,
			user_id: input.userId,
			message_id: input.messageId,
			...placeFields(input.scope),
		},
	};
}

export function createVoiceTriggerEvent(
	input: Readonly<{
		id: string;
		action: "joined" | "left";
		userId: string;
		guildId: string;
		channelId: string;
		occurredAt: Date;
	}>,
): TriggerEvent {
	const fields = {
		user_id: input.userId,
		guild_id: input.guildId,
		channel_id: input.channelId,
	};
	return {
		event: {
			id: input.id,
			type: input.action === "joined" ? VOICE_JOINED_EVENT_TYPE : VOICE_LEFT_EVENT_TYPE,
			source: DISCORD_EVENT_SOURCE,
			subject: input.userId,
			occurredAt: input.occurredAt.toISOString(),
			data: fields,
		},
		fields,
	};
}

function placeFields(scope: ConversationScope) {
	switch (scope.kind) {
		case "guild_channel":
			return { guild_id: scope.guildId, channel_id: scope.channelId, parent_channel_id: null };
		case "guild_thread":
			return {
				guild_id: scope.guildId,
				channel_id: scope.threadId,
				parent_channel_id: scope.parentChannelId,
			};
		case "dm":
			return { guild_id: null, channel_id: scope.channelId, parent_channel_id: null };
		default: {
			const unexpected: never = scope;
			throw new Error(`Unexpected conversation scope: ${JSON.stringify(unexpected)}.`);
		}
	}
}
