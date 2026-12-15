import { z } from "zod";

import { jsonValueSchema } from "../../../shared/json";
import type { JsonObject } from "../../../shared/json";

export const TASK_REPORTED_EVENT_TYPE = "luna.task.reported.v1";
export const TASK_EVENT_SOURCE = "luna/task";

const isoDateTime = z.iso.datetime({ offset: true });

const taskOriginSchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("conversation"),
		session: z.strictObject({
			key: z.string().min(1),
			source: z.string().min(1),
			context: jsonValueSchema,
		}),
	}),
	z.strictObject({
		kind: z.literal("event"),
		eventId: z.string().min(1),
		eventType: z.string().min(1),
	}),
]);

export const taskReportKindSchema = z.enum([
	"progress",
	"milestone",
	"question",
	"result",
	"failure",
]);

export const taskStatusSchema = z.enum([
	"queued",
	"running",
	"waiting_input",
	"completed",
	"failed",
	"cancelled",
]);

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;

// 設定を変えても作成済みのタスクは同じモデルで再開するよう、作成時に選んだモデルを持たせる。
const taskWorkerSchema = z.strictObject({
	name: z.string().min(1),
	provider: z.string().min(1),
	model: z.string().min(1),
	thinking: z.enum(THINKING_LEVELS),
});

const taskReportSchema = z.strictObject({
	seq: z.number().int().min(1),
	kind: taskReportKindSchema,
	summary: z.string(),
	artifacts: z.array(z.string()),
	reportedAt: isoDateTime,
	deliveredAt: isoDateTime.nullable(),
});

const taskMessageSchema = z.strictObject({
	id: z.string().min(1),
	text: z.string(),
	receivedAt: isoDateTime,
	deliveredAt: isoDateTime.nullable(),
});

export const taskSchema = z.strictObject({
	version: z.literal(3),
	id: z.string().min(1),
	title: z.string(),
	instructions: z.string(),
	worker: taskWorkerSchema,
	// 作成した依頼元。公開範囲を決める。
	origin: taskOriginSchema,
	// 報告の届け先。最後に task_message を送った依頼元で、送られていなければ作成した依頼元。
	replyTo: taskOriginSchema,
	private: z.boolean(),
	status: taskStatusSchema,
	attempts: z.number().int().min(0),
	createdAt: isoDateTime,
	updatedAt: isoDateTime,
	reports: z.array(taskReportSchema),
	messages: z.array(taskMessageSchema),
	outcome: z.string().nullable(),
	// 最後に作業したセッション。続きの実行はこれを記録から開き直す。
	sessionId: z.string().min(1).nullable(),
});

export type Task = Readonly<z.infer<typeof taskSchema>>;
export type TaskOrigin = Task["origin"];
export type TaskStatus = Task["status"];
export type TaskReport = Task["reports"][number];
export type TaskReportKind = z.infer<typeof taskReportKindSchema>;
export type TaskMessage = Task["messages"][number];

export type WorkerModel = Readonly<Omit<Task["worker"], "name">>;

// 依頼元が task_create で選べる作業エージェント。description は選ぶ手がかりとして依頼元のモデルに見せる。
export type WorkerChoice = Readonly<{ name: string; description: string; model: WorkerModel }>;

export type WorkerCatalog = Readonly<{
	defaultName: string;
	choices: readonly [WorkerChoice, ...WorkerChoice[]];
}>;

export function workerModelOf(task: Task): WorkerModel {
	return {
		provider: task.worker.provider,
		model: task.worker.model,
		thinking: task.worker.thinking,
	};
}

export type TaskBoardStatus = Readonly<{
	maxConcurrent: number;
	running: number;
	tasks: readonly Task[];
}>;

export type TaskSearch = Readonly<{
	query: string | undefined;
	statuses: readonly TaskStatus[] | undefined;
	since: string | undefined;
	until: string | undefined;
	limit: number;
}>;

export function matchesSearch(task: Task, search: TaskSearch): boolean {
	const created = Date.parse(task.createdAt);
	if (search.since !== undefined && created < Date.parse(search.since)) return false;
	if (search.until !== undefined && created > Date.parse(search.until)) return false;
	if (search.statuses !== undefined && !search.statuses.includes(task.status)) return false;
	if (search.query === undefined) return true;
	const query = search.query.toLowerCase();
	return [task.title, task.instructions, ...task.reports.map((report) => report.summary)].some(
		(text) => text.toLowerCase().includes(query),
	);
}

export type TaskViewer =
	| Readonly<{ kind: "conversation"; sessionKey: string }>
	| Readonly<{ kind: "event" }>;

const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set(["completed", "failed", "cancelled"]);
const NOTIFIED_REPORT_KINDS: ReadonlySet<TaskReportKind> = new Set([
	"milestone",
	"question",
	"result",
	"failure",
]);

export function isTerminalStatus(status: TaskStatus): boolean {
	return TERMINAL_STATUSES.has(status);
}

export function isNotifiedReport(report: TaskReport): boolean {
	return NOTIFIED_REPORT_KINDS.has(report.kind);
}

export function isVisibleTo(task: Task, viewer: TaskViewer): boolean {
	if (viewer.kind === "event") return true;
	if (task.origin.kind === "conversation" && task.origin.session.key === viewer.sessionKey) {
		return true;
	}
	return !task.private;
}

export function describeOrigin(origin: TaskOrigin): string {
	return origin.kind === "conversation" ? origin.session.key : origin.eventType;
}

export function summarizeTask(task: Task): JsonObject {
	const latest = task.reports.at(-1);
	return {
		id: task.id,
		title: task.title,
		worker: task.worker.name,
		status: task.status,
		origin: describeOrigin(task.origin),
		reply_to: describeOrigin(task.replyTo),
		created_at: task.createdAt,
		updated_at: task.updatedAt,
		latest_report:
			latest === undefined
				? null
				: { kind: latest.kind, summary: latest.summary, reported_at: latest.reportedAt },
		undelivered_messages: task.messages.filter((message) => message.deliveredAt == null).length,
	};
}
