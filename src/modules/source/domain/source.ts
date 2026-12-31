import type { TriggerEventType } from "../../trigger/domain/trigger-event";

export type SourceDefinition = Readonly<{
	id: string;
	command: string;
	// null なら常駐。終わることを想定せず、終わったら失敗として起動し直す。
	intervalSeconds: number | null;
	// イベントの名前ごとの、条件に使える項目の名前。
	events: Readonly<Record<string, readonly string[]>>;
}>;

export type SourceExit = Readonly<{
	// 終了コード0なら null。それ以外は、終了コード・シグナル・起動の失敗の内容。
	failure: string | null;
	stderr: string;
}>;

export type SourceRunStatus = Readonly<{
	status: "running" | "waiting";
	pid: number | null;
	startedAt: string | null;
	nextRunAt: string | null;
	consecutiveFailures: number;
	lastFailure: Readonly<{ at: string; reason: string; stderr: string }> | null;
}>;

type SourceLineStatus = Readonly<{
	lastInvalidLine: Readonly<{ at: string; reason: string }> | null;
	lastEvent: Readonly<{ at: string; type: string; subject: string }> | null;
}>;

export type SourceStatus = Readonly<{ id: string }> & SourceRunStatus & SourceLineStatus;

export type SourceSnapshot = Readonly<{
	loadedAt: string | null;
	error: string | null;
	sources: readonly (Omit<SourceStatus, "lastFailure" | "pid"> &
		Readonly<{
			command: string;
			intervalSeconds: number | null;
			eventTypes: readonly string[];
			lastFailure: Readonly<{ at: string; reason: string }> | null;
		}>)[];
}>;

const RESIDENT_RETRY_SECONDS = 10;
const MAX_RETRY_SECONDS = 600;

export function sourceEventType(definition: SourceDefinition, eventName: string): string {
	return `${definition.id}.${eventName}`;
}

export function sourceEventTypes(definition: SourceDefinition): readonly TriggerEventType[] {
	return Object.entries(definition.events).map(([name, fields]) => ({
		type: sourceEventType(definition, name),
		fields,
	}));
}

export function retryDelaySeconds(
	definition: SourceDefinition,
	consecutiveFailures: number,
): number {
	const base = definition.intervalSeconds ?? RESIDENT_RETRY_SECONDS;
	return Math.max(base, Math.min(base * 2 ** (consecutiveFailures - 1), MAX_RETRY_SECONDS));
}
