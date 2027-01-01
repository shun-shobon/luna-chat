import type { ActivityRecord, ConversationNames } from "../../api/snapshot-types";
import { sessionLabel } from "../../labels/session-label";

export type LevelFilter = "all" | "warn" | "error";

export type ActivityFilter = Readonly<{
	level: LevelFilter;
	text: string;
	sessionKey: string | null;
}>;

const LEVEL_RANK = {
	trace: 0,
	debug: 0,
	info: 0,
	warn: 1,
	error: 2,
} as const satisfies Record<ActivityRecord["level"], number>;

const MINIMUM_RANK = {
	all: 0,
	warn: 1,
	error: 2,
} as const satisfies Record<LevelFilter, number>;

function searchableText(record: ActivityRecord, names: ConversationNames): string {
	const parts = [
		record.event,
		contextSummary(record, names),
		JSON.stringify(record.context),
		record.details ?? "",
		record.payload ?? "",
	];
	return parts.join(" ").toLowerCase();
}

function matches(
	record: ActivityRecord,
	filter: ActivityFilter,
	query: string,
	names: ConversationNames,
): boolean {
	if (LEVEL_RANK[record.level] < MINIMUM_RANK[filter.level]) {
		return false;
	}

	if (filter.sessionKey != null && record.context.conversationSession !== filter.sessionKey) {
		return false;
	}

	if (query !== "" && !searchableText(record, names).includes(query)) {
		return false;
	}

	return true;
}

export function filterActivity(
	records: readonly ActivityRecord[],
	filter: ActivityFilter,
	names: ConversationNames,
): ActivityRecord[] {
	const query = filter.text.toLowerCase();

	return records.filter((record) => matches(record, filter, query, names)).toReversed();
}

export function contextSummary(record: ActivityRecord, names: ConversationNames): string {
	const { conversationSession, workerId, jobId, eventId } = record.context;
	const parts: string[] = [];

	if (conversationSession !== undefined) {
		parts.push(sessionLabel(conversationSession, null, names));
	}
	if (workerId !== undefined) {
		parts.push(`worker ${workerId.slice(0, 8)}`);
	}
	if (jobId !== undefined) {
		parts.push(`job ${jobId}`);
	}
	if (eventId !== undefined) {
		parts.push(`event ${eventId.slice(0, 8)}`);
	}

	return parts.join(" · ");
}
