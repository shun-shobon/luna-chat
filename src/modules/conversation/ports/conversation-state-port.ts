import type { ModelSelection } from "../../agent/ports/outbound/agent-session-port";
import type { ConversationSession } from "../domain/conversation-session";

export type OpenConversation = Readonly<{
	session: ConversationSession;
	sessionId: string | null;
	modelSettings: ModelSelection | null;
	knownIds: readonly string[];
}>;

export type StoppedConversations = Readonly<{
	stoppedAt: string;
	conversations: readonly OpenConversation[];
}>;

export interface ConversationStatePort {
	take(): Promise<StoppedConversations | undefined>;
	save(stopped: StoppedConversations): Promise<void>;
}
