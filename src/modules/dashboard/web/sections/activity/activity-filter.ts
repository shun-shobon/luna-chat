import type { ActivityRecord } from "../../api/snapshot-types";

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

// 本文やIDで探せるよう、イベント名・文脈・詳細・本文をまとめて検索対象にする。
function searchableText(record: ActivityRecord): string {
	const parts = [
		record.event,
		JSON.stringify(record.context),
		record.details ?? "",
		record.payload ?? "",
	];
	return parts.join(" ").toLowerCase();
}

function matches(record: ActivityRecord, filter: ActivityFilter, query: string): boolean {
	if (LEVEL_RANK[record.level] < MINIMUM_RANK[filter.level]) {
		return false;
	}

	if (filter.sessionKey != null && record.context.conversationSession !== filter.sessionKey) {
		return false;
	}

	if (query !== "" && !searchableText(record).includes(query)) {
		return false;
	}

	return true;
}

// 条件に合う記録を新しい順に返す。
export function filterActivity(
	records: readonly ActivityRecord[],
	filter: ActivityFilter,
): ActivityRecord[] {
	const query = filter.text.toLowerCase();

	return records.filter((record) => matches(record, filter, query)).toReversed();
}

// 一覧の見出しに添える識別子。長いIDは先頭8文字だけ見せる。
export function contextSummary(record: ActivityRecord): string {
	const { conversationSession, taskId, jobId, eventId } = record.context;
	const parts: string[] = [];

	if (conversationSession !== undefined) {
		parts.push(conversationSession);
	}
	if (taskId !== undefined) {
		parts.push(`task ${taskId.slice(0, 8)}`);
	}
	if (jobId !== undefined) {
		parts.push(`job ${jobId}`);
	}
	if (eventId !== undefined) {
		parts.push(`event ${eventId.slice(0, 8)}`);
	}

	return parts.join(" · ");
}
