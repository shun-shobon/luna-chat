import type { ActivityRecord, ConversationNames } from "../../api/snapshot-types";
import { sessionLabel } from "../../labels/session-label";

export type LevelFilter = "all" | "warn" | "error";

export type ActivityFilter = Readonly<{
	level: LevelFilter;
	text: string;
	// 会話セッションのキー。null なら絞り込まない。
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

// 表示している会話の名前でも、本文やIDでも探せるよう、まとめて検索対象にする。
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

// 条件に合う記録を新しい順に返す。
export function filterActivity(
	records: readonly ActivityRecord[],
	filter: ActivityFilter,
	names: ConversationNames,
): ActivityRecord[] {
	const query = filter.text.toLowerCase();

	return records.filter((record) => matches(record, filter, query, names)).toReversed();
}

// 一覧の見出しに添える会話の名前と識別子。長いIDは先頭8文字だけ見せる。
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
