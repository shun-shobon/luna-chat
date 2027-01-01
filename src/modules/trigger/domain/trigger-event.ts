import type { ConversationSession } from "../../conversation/domain/conversation-session";
import type { LunaEvent } from "../../event/domain/luna-event";

export type TriggerEventType = Readonly<{
	type: string;
	fields: readonly string[];
}>;

export type TriggerEvent = Readonly<{
	event: LunaEvent;
	fields: Readonly<Record<string, string | null>>;
	receiver?: ConversationSession | undefined;
}>;
