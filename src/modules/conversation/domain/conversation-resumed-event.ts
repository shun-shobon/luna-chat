import type { LunaEvent } from "../../event/domain/luna-event";
import type { ConversationSession } from "./conversation-session";

const CONVERSATION_RESUMED_EVENT_TYPE = "luna.conversation.resumed.v1";
const CONVERSATION_EVENT_SOURCE = "luna/conversation";

export function createConversationResumedEvent(
	input: Readonly<{ id: string; session: ConversationSession; stoppedAt: string; resumedAt: Date }>,
): LunaEvent {
	return {
		id: input.id,
		type: CONVERSATION_RESUMED_EVENT_TYPE,
		source: CONVERSATION_EVENT_SOURCE,
		subject: input.session.key,
		occurredAt: input.resumedAt.toISOString(),
		data: { stoppedAt: input.stoppedAt },
	};
}
