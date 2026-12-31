import type { ModelSelection } from "../../agent/ports/outbound/agent-session-port";
import type { ConversationSession } from "../domain/conversation-session";

// 停止した時に開いていた会話。
export type OpenConversation = Readonly<{
	session: ConversationSession;
	// 入力を集めている間で、まだセッションを開いていなければ null。
	sessionId: string | null;
	// /luna model で変えていれば、その設定。
	modelSettings: ModelSelection | null;
	knownIds: readonly string[];
}>;

export type StoppedConversations = Readonly<{
	stoppedAt: string;
	conversations: readonly OpenConversation[];
}>;

export interface ConversationStatePort {
	// 前回の停止で保存したものを取り出して消す。強制終了の後など、なければ undefined。
	take(): Promise<StoppedConversations | undefined>;
	save(stopped: StoppedConversations): Promise<void>;
}
