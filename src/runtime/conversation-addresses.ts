import type { ConversationSession } from "../modules/conversation/domain/conversation-session";
import type { DiscordConversationAddresses } from "../modules/discord/adapters/discord-conversation-addresses";
import type { AssistConversationAddresses } from "../modules/home-assistant/adapters/assist-conversation-addresses";
import type { ConversationAddress } from "../modules/messaging/domain/session-address";
import type { ConversationAddressPort } from "../modules/messaging/ports/conversation-address-port";

// 宛先の種類ごとに、その会話を持つ機能へ解決を任せる。
export class ConversationAddresses implements ConversationAddressPort {
	constructor(
		private readonly discord: Pick<DiscordConversationAddresses, "addressOf" | "resolve">,
		// HAの接続を設定していなければ undefined。
		private readonly assist: Pick<AssistConversationAddresses, "addressOf" | "resolve"> | undefined,
	) {}

	async resolve(address: ConversationAddress): Promise<ConversationSession> {
		if (address.kind !== "assist_device") return await this.discord.resolve(address);
		if (this.assist === undefined) {
			throw new Error("Home Assistant is not connected; assist_device cannot be reached.");
		}
		return await this.assist.resolve(address);
	}

	addressOf(session: ConversationSession): ConversationAddress | undefined {
		return this.discord.addressOf(session) ?? this.assist?.addressOf(session);
	}
}
