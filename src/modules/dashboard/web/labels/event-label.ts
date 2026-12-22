import type { EventExecution } from "../api/snapshot-types";

export const HEARTBEAT_EVENT_TYPE = "system.heartbeat.fired.v1";
export const SCHEDULE_EVENT_TYPE = "system.schedule.fired.v1";
export const MEMORY_MAINTENANCE_EVENT_TYPE = "system.memory_maintenance.fired.v1";

const EVENT_TYPE_LABELS: Readonly<Record<string, string>> = {
	[HEARTBEAT_EVENT_TYPE]: "ハートビート",
	[SCHEDULE_EVENT_TYPE]: "スケジュール",
	[MEMORY_MAINTENANCE_EVENT_TYPE]: "日次整理",
	"luna.task.reported.v1": "タスク報告の受け取り",
};

// 名前を付けていない種類は、HTTPから来たものを除いてイベント種別をそのまま見せる。
export function eventTypeLabel(eventType: string, eventSource: string | null): string {
	const known = EVENT_TYPE_LABELS[eventType];
	if (known !== undefined) {
		return known;
	}

	if (eventSource === "http") {
		return "HTTPイベント";
	}

	return eventType;
}

export function eventLabel(event: EventExecution): string {
	const label = eventTypeLabel(event.eventType, event.eventSource);

	if (event.subject == null) {
		return label;
	}

	return `${label}（${event.subject}）`;
}
