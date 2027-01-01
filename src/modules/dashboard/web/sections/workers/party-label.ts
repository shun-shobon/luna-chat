import type { ConversationNames } from "../../api/snapshot-types";
import { eventTypeLabel } from "../../labels/event-label";
import { sessionLabel } from "../../labels/session-label";

const WORKER_PREFIX = "worker:";

export function partyLabel(label: string, names: ConversationNames): string {
	if (label.startsWith(WORKER_PREFIX)) {
		return `作業エージェント ${label.slice(WORKER_PREFIX.length, WORKER_PREFIX.length + 8)}`;
	}

	const session = sessionLabel(label, null, names);
	return session === label ? eventTypeLabel(label, null) : session;
}
