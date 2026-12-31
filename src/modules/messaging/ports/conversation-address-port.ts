import type { ConversationSession } from "../../conversation/domain/conversation-session";
import type { ConversationAddress } from "../domain/session-address";

export interface ConversationAddressPort {
	// 投稿できない宛先は例外にする。
	resolve(address: ConversationAddress): Promise<ConversationSession>;
	// 宛先で表せない会話（HTTP・Assistなど）は undefined。
	addressOf(session: ConversationSession): ConversationAddress | undefined;
}
