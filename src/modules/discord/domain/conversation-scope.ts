import { z } from "zod";

import { discordIdSchema } from "./discord-id";

export const conversationScopeSchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("guild_channel"),
		guildId: discordIdSchema,
		channelId: discordIdSchema,
	}),
	z.strictObject({
		kind: z.literal("guild_thread"),
		guildId: discordIdSchema,
		parentChannelId: discordIdSchema,
		threadId: discordIdSchema,
	}),
	z.strictObject({
		kind: z.literal("dm"),
		channelId: discordIdSchema,
		userId: discordIdSchema,
	}),
]);

export type ConversationScope = z.infer<typeof conversationScopeSchema>;

export function conversationScopeKey(scope: ConversationScope): string {
	switch (scope.kind) {
		case "guild_channel":
			return `guild_channel:${scope.guildId}:${scope.channelId}`;
		case "guild_thread":
			return `guild_thread:${scope.guildId}:${scope.parentChannelId}:${scope.threadId}`;
		case "dm":
			return `dm:${scope.channelId}:${scope.userId}`;
		default: {
			const unknownScope: never = scope;
			throw new Error(`Unknown conversation scope: ${JSON.stringify(unknownScope)}`);
		}
	}
}

// conversationScopeKey の逆。キーの形に合わなければ null を返す。
export function parseConversationScopeKey(key: string): ConversationScope | null {
	const [kind, ...ids] = key.split(":");
	const scope = conversationScopeSchema.safeParse(toScopeFields(kind, ids));

	// IDの過不足は、キーに戻して一致するかで確かめる。
	if (!scope.success || conversationScopeKey(scope.data) !== key) {
		return null;
	}

	return scope.data;
}

function toScopeFields(kind: string | undefined, ids: readonly string[]): unknown {
	switch (kind) {
		case "guild_channel":
			return { kind, guildId: ids[0], channelId: ids[1] };
		case "guild_thread":
			return { kind, guildId: ids[0], parentChannelId: ids[1], threadId: ids[2] };
		case "dm":
			return { kind, channelId: ids[0], userId: ids[1] };
		default:
			return undefined;
	}
}
