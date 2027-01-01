import type { Conversation } from "../../api/snapshot-types";
import { CONVERSATION_PHASE_LABELS, SAVING_MEMORY_LABEL } from "../../labels/status-labels";
import type { StatusLabel } from "../../labels/status-labels";

export function isConversationActive(conversation: Conversation): boolean {
	return conversation.phase !== "idle" && conversation.phase !== "collecting";
}

export function isSavingMemory(conversation: Conversation): boolean {
	const savesMemory =
		conversation.purpose === "memory_checkpoint" || conversation.purpose === "session_memory";

	return savesMemory && isConversationActive(conversation);
}

export function conversationStatus(conversation: Conversation): StatusLabel {
	if (isSavingMemory(conversation)) {
		return SAVING_MEMORY_LABEL;
	}

	return CONVERSATION_PHASE_LABELS[conversation.phase];
}

function displayRank(conversation: Conversation): number {
	if (isConversationActive(conversation)) {
		return 0;
	}
	if (conversation.phase === "collecting") {
		return 1;
	}
	return 2;
}

export function sortConversations(conversations: readonly Conversation[]): Conversation[] {
	return conversations.toSorted((left, right) => {
		const byRank = displayRank(left) - displayRank(right);
		if (byRank !== 0) {
			return byRank;
		}
		return left.key.localeCompare(right.key);
	});
}
