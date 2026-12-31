import type { ConversationSession } from "../../conversation/domain/conversation-session";
import type { ConversationAddress } from "../../messaging/domain/session-address";
import type { ConversationAddressPort } from "../../messaging/ports/conversation-address-port";
import type { ConversationScope } from "../domain/conversation-scope";
import { discordTargetSchema } from "../domain/discord-action";
import type { DiscordTarget } from "../domain/discord-action";
import {
	createDiscordConversationSession,
	parseDiscordConversationKey,
} from "../domain/discord-event";
import type { DiscordActionClient } from "./discord-action-adapter";
import { toConversationScope } from "./discord-message-adapter";

export class DiscordConversationAddresses implements ConversationAddressPort {
	constructor(
		private readonly client: Pick<DiscordActionClient, "channels" | "users">,
		private readonly allowDm: () => boolean,
	) {}

	async resolve(address: ConversationAddress): Promise<ConversationSession> {
		const scope = await this.#resolveScope(discordTargetSchema.parse(address));
		if (scope.kind === "dm" && !this.allowDm()) {
			throw new Error("DM conversations are disabled by discord.allow_dm");
		}
		return createDiscordConversationSession(scope);
	}

	addressOf(session: ConversationSession): ConversationAddress | undefined {
		const scope = parseDiscordConversationKey(session.key);
		switch (scope?.kind) {
			case undefined:
				return undefined;
			case "guild_channel":
				return { kind: "channel", channelId: scope.channelId };
			case "guild_thread":
				return { kind: "channel", channelId: scope.threadId };
			case "dm":
				return { kind: "dm_user", userId: scope.userId };
			default: {
				const unexpected: never = scope;
				throw new Error(`Unexpected conversation scope: ${JSON.stringify(unexpected)}.`);
			}
		}
	}

	async #resolveScope(target: DiscordTarget): Promise<ConversationScope> {
		if (target.kind === "dm_user") {
			const channel = await this.client.users.createDM(target.userId);
			return { kind: "dm", channelId: channel.id, userId: target.userId };
		}
		const channel = await this.client.channels.fetch(target.channelId);
		if (channel == null || !channel.isSendable()) {
			throw new Error(`Discord channel cannot hold a conversation: ${target.channelId}`);
		}
		return toConversationScope(channel);
	}
}
