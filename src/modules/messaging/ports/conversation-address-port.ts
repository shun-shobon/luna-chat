import type { ConversationSession } from "../../conversation/domain/conversation-session";
import type { ConversationAddress } from "../domain/session-address";

export interface ConversationAddressPort {
	resolve(address: ConversationAddress): Promise<ConversationSession>;
	addressOf(session: ConversationSession): ConversationAddress | undefined;
}
