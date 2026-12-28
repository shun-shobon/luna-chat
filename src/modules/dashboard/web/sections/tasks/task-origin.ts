import type { ConversationNames, TaskOrigin } from "../../api/snapshot-types";
import { eventTypeLabel } from "../../labels/event-label";
import { sessionLabel } from "../../labels/session-label";

export function taskOriginLabel(origin: TaskOrigin, names: ConversationNames): string {
	switch (origin.kind) {
		case "conversation":
			return sessionLabel(origin.session.key, origin.session.context, names);
		case "event":
			return eventTypeLabel(origin.eventType, null);
		default: {
			const unexpected: never = origin;
			throw new Error(`Unexpected task origin: ${JSON.stringify(unexpected)}.`);
		}
	}
}
