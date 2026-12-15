import { ActiveExecutionSet } from "../../../shared/active-execution-set";
import type { JsonObject } from "../../../shared/json";
import type { AgentInputMessage } from "../../agent/ports/outbound/agent-session-port";
import type { LunaEvent } from "../../event/domain/luna-event";
import type { LoggerPort } from "../../observability/ports/logger-port";
import type { ToolExecution, ToolOrigin } from "../../tool/domain/tool";
import { describeRunFailure } from "../../tool/ports/agent-session-factory-port";
import type {
	OpenAgentSession,
	OpenedAgentSession,
	RestoreAgentSession,
} from "../../tool/ports/agent-session-factory-port";
import {
	describeOrigin,
	isNotifiedReport,
	isTerminalStatus,
	isVisibleTo,
	matchesSearch,
	summarizeTask,
	TASK_EVENT_SOURCE,
	TASK_REPORTED_EVENT_TYPE,
	workerModelOf,
} from "../domain/task";
import type {
	Task,
	TaskBoardStatus,
	TaskMessage,
	TaskOrigin,
	TaskReport,
	TaskReportKind,
	TaskSearch,
	TaskStatus,
	TaskViewer,
	WorkerChoice,
} from "../domain/task";
import type { TaskDeliveryPort } from "../ports/task-delivery-port";
import type { TaskStorePort } from "../ports/task-store-port";

const MAX_ATTEMPTS = 5;
const SNAPSHOT_RECENT_MS = 86_400_000;
const SNAPSHOT_LIMIT = 20;
const BOARD_LIMIT = 50;

type TaskSession = Extract<TaskOrigin, { kind: "conversation" }>["session"];

type TaskServiceDependencies = Readonly<{
	createId: () => string;
	delivery: TaskDeliveryPort;
	isPrivateSession: (session: TaskSession) => boolean;
	logger: LoggerPort;
	maxConcurrent: number;
	now: () => Date;
	openSession: OpenAgentSession;
	releaseTools: (ownerId: string) => Promise<void>;
	restoreSession: RestoreAgentSession;
	store: TaskStorePort;
}>;

type ActiveRun = {
	nudged: boolean;
	opened: OpenedAgentSession | undefined;
	running: boolean;
	// 割り込みで渡したメッセージ。モデルが読む前に中断されうるため、実行が最後まで終わってから配送済みにする。
	steered: Set<string>;
	stopReason: "cancelled" | "shutdown" | undefined;
	// バックグラウンド実行の終了を待っている間に届いたメッセージで待ちを解く。
	wake: (() => void) | undefined;
};

class TaskError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TaskError";
	}
}

export class TaskService {
	readonly #background = new ActiveExecutionSet();
	// 取消で閉じている最中のセッション。閉じ終えるまで同じタスクの次の実行を始めない。
	readonly #closing = new Set<string>();
	readonly #parked = new Map<string, OpenedAgentSession>();
	readonly #runs = new Map<string, ActiveRun>();
	readonly #tasks = new Map<string, Task>();
	readonly #writes = new Map<string, Promise<void>>();
	#accepting = false;

	constructor(private readonly dependencies: TaskServiceDependencies) {}

	async start(): Promise<void> {
		for (const task of await this.dependencies.store.loadAll()) this.#tasks.set(task.id, task);
		this.#accepting = true;
		for (const task of this.#tasks.values()) {
			if (task.status === "running") this.#update(task.id, { status: "queued" });
			for (const report of task.reports) {
				if (isNotifiedReport(report) && report.deliveredAt == null) {
					this.#deliver(task.id, report);
				}
			}
		}
		this.#pump();
	}

	stopIntake(): void {
		this.#accepting = false;
		for (const [taskId, run] of this.#runs) {
			run.stopReason ??= "shutdown";
			if (this.#require(taskId).status === "running") this.#update(taskId, { status: "queued" });
			this.#stop(run);
		}
	}

	async drain(): Promise<void> {
		this.stopIntake();
		const parked = [...this.#parked.values()];
		this.#parked.clear();
		await Promise.allSettled(parked.map(async (opened) => await this.#closeSession(opened)));
		await this.#background.drain();
		while (this.#writes.size > 0) await Promise.allSettled(this.#writes.values());
	}

	async create(
		origin: ToolOrigin,
		input: Readonly<{ title: string; instructions: string; worker: WorkerChoice }>,
	): Promise<Task> {
		if (!this.#accepting) throw new TaskError("Task intake is stopped");
		if (origin.kind === "task") throw new TaskError("A background task cannot create a task");
		const now = this.#timestamp();
		const requester = toTaskOrigin(origin);
		const task: Task = {
			version: 3,
			id: this.dependencies.createId(),
			title: input.title,
			instructions: input.instructions,
			worker: { name: input.worker.name, ...input.worker.model },
			origin: requester,
			replyTo: requester,
			private: origin.kind === "event" ? true : this.dependencies.isPrivateSession(origin.session),
			status: "queued",
			attempts: 0,
			createdAt: now,
			updatedAt: now,
			reports: [],
			messages: [],
			outcome: null,
			sessionId: null,
		};
		this.#tasks.set(task.id, task);
		await this.#persist(task.id);
		this.#pump();
		return task;
	}

	async message(origin: ToolOrigin, taskId: string, text: string): Promise<TaskStatus> {
		const task = this.#visibleTaskFor(origin, taskId);
		const messages = [
			...task.messages,
			{ id: this.dependencies.createId(), text, receivedAt: this.#timestamp(), deliveredAt: null },
		];
		const replyTo = toTaskOrigin(origin);
		if (isTerminalStatus(task.status)) {
			// 続きの依頼。前回のセッションを閉じ終えてから、記録から開き直して続ける。
			this.#update(taskId, { messages, replyTo, status: "queued", attempts: 0, outcome: null });
			this.#pump();
			await this.#persist(taskId);
			return this.#require(taskId).status;
		}
		this.#update(taskId, { messages, replyTo });
		const run = this.#runs.get(taskId);
		// 質問を報告した直後に届いた返答は、実行の終わりに未配送として拾い直して続きを渡す。
		if (run !== undefined && run.running && run.opened !== undefined && task.status === "running") {
			this.#steer(taskId, run, run.opened);
		} else if (task.status === "waiting_input") {
			this.#update(taskId, { status: "queued" });
			this.#pump();
		} else {
			run?.wake?.();
		}
		await this.#persist(taskId);
		return this.#require(taskId).status;
	}

	async cancel(origin: ToolOrigin, taskId: string, reason: string | null): Promise<TaskStatus> {
		const task = this.#visibleTaskFor(origin, taskId);
		if (isTerminalStatus(task.status)) {
			throw new TaskError(`Task ${taskId} is already ${task.status}`);
		}
		this.#update(taskId, { status: "cancelled", outcome: reason });
		const run = this.#runs.get(taskId);
		if (run !== undefined) {
			run.stopReason = "cancelled";
			this.#stop(run);
		}
		const parked = this.#parked.get(taskId);
		if (parked !== undefined) {
			this.#parked.delete(taskId);
			this.#closing.add(taskId);
			this.#background.track(
				this.#closeSession(parked).finally(() => {
					this.#closing.delete(taskId);
					this.#pump();
				}),
			);
		}
		await this.#persist(taskId);
		return "cancelled";
	}

	async report(
		execution: Pick<ToolExecution, "origin" | "ownerId">,
		input: Readonly<{ kind: TaskReportKind; summary: string; artifacts: readonly string[] }>,
	): Promise<Readonly<{ seq: number; status: TaskStatus }>> {
		const origin = execution.origin;
		if (origin.kind !== "task") throw new TaskError("Only a task worker can report");
		const task = this.#require(origin.taskId);
		// 止めた実行の報告が、続きの実行の状態や結果を上書きしないよう、今の実行のセッションからだけ受け付ける。
		const run = this.#runs.get(task.id);
		if (
			run?.opened?.ownerId !== execution.ownerId ||
			isStopped(run) ||
			isTerminalStatus(task.status)
		) {
			throw new TaskError(`Task ${task.id} is not running in this session`);
		}
		const report: TaskReport = {
			seq: task.reports.length + 1,
			kind: input.kind,
			summary: input.summary,
			artifacts: [...input.artifacts],
			reportedAt: this.#timestamp(),
			deliveredAt: null,
		};
		const status = statusAfterReport(task.status, input.kind);
		this.#update(task.id, { reports: [...task.reports, report], status });
		await this.#persist(task.id);
		if (isNotifiedReport(report)) this.#deliver(task.id, report);
		return { seq: report.seq, status };
	}

	// task_board と違い、終了から経った時間に関係なく探せる。
	search(origin: ToolOrigin, search: TaskSearch): readonly JsonObject[] {
		const viewer = viewerOf(origin);
		return [...this.#tasks.values()]
			.filter((task) => isVisibleTo(task, viewer) && matchesSearch(task, search))
			.toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
			.slice(0, search.limit)
			.map(summarizeTask);
	}

	show(origin: ToolOrigin, taskId: string): JsonObject {
		const task = this.#visibleTaskFor(origin, taskId);
		return {
			task: summarizeTask(task),
			instructions: task.instructions,
			reports: task.reports.map(toReportJson),
			messages: task.messages.map(toMessageJson),
		};
	}

	listFor(viewer: TaskViewer): readonly JsonObject[] {
		return this.#recentTasks()
			.filter((task) => isVisibleTo(task, viewer))
			.slice(0, SNAPSHOT_LIMIT)
			.map(summarizeTask);
	}

	snapshot(): TaskBoardStatus {
		return {
			maxConcurrent: this.dependencies.maxConcurrent,
			running: this.#runs.size,
			tasks: this.#recentTasks().slice(0, BOARD_LIMIT),
		};
	}

	#recentTasks(): Task[] {
		const nowMs = this.dependencies.now().getTime();
		return [...this.#tasks.values()]
			.filter(
				(task) =>
					!isTerminalStatus(task.status) || nowMs - Date.parse(task.updatedAt) < SNAPSHOT_RECENT_MS,
			)
			.toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
	}

	#pump(): void {
		if (!this.#accepting) return;
		const queued = [...this.#tasks.values()]
			.filter(
				(task) =>
					task.status === "queued" && !this.#runs.has(task.id) && !this.#closing.has(task.id),
			)
			.toSorted((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt));
		for (const task of queued) {
			if (this.#runs.size >= this.dependencies.maxConcurrent) return;
			const run: ActiveRun = {
				nudged: false,
				opened: this.#parked.get(task.id),
				running: false,
				steered: new Set(),
				stopReason: undefined,
				wake: undefined,
			};
			this.#parked.delete(task.id);
			this.#runs.set(task.id, run);
			this.#background.track(this.#drive(task.id, run));
		}
	}

	async #drive(taskId: string, run: ActiveRun): Promise<void> {
		const parked = run.opened;
		try {
			const task = this.#update(taskId, {
				status: "running",
				attempts:
					parked === undefined
						? this.#require(taskId).attempts + 1
						: this.#require(taskId).attempts,
			});
			if (task.attempts > MAX_ATTEMPTS) {
				this.#fail(taskId, `Task was interrupted ${String(MAX_ATTEMPTS)} times.`);
				return;
			}
			const started = parked === undefined ? await this.#start(task) : undefined;
			const opened = parked ?? started?.opened;
			if (opened === undefined) return;
			run.opened = opened;
			// 止めた実行のためにメッセージを配送済みにしたり、入力を渡していないセッションを保存したりしないよう、入力は停止を確かめてから作る。
			if (isStopped(run)) return;
			let messages: readonly AgentInputMessage[] | undefined = [this.#firstInput(taskId, started)];
			if (started !== undefined) this.#update(taskId, { sessionId: opened.session.id });
			while (messages !== undefined) messages = await this.#runOnce(taskId, run, opened, messages);
		} catch (error: unknown) {
			if (isStopped(run)) return;
			this.dependencies.logger.child({ taskId }).error("task.run_failed", { error });
			this.#fail(taskId, error instanceof Error ? error.message : String(error));
		} finally {
			// 同じタスクの次の実行が同じセッションを記録から開き直すため、閉じ終えてから実行枠を外す。
			if (run.opened !== undefined) await this.#closeSession(run.opened);
			this.#runs.delete(taskId);
			this.#pump();
		}
	}

	// 前回のセッションがあれば記録から開き直し、なければ新しいセッションで依頼文から始める。
	async #start(task: Task): Promise<Readonly<{ opened: OpenedAgentSession; restored: boolean }>> {
		const restored = task.sessionId == null ? undefined : await this.#restore(task, task.sessionId);
		if (restored !== undefined) return { opened: restored, restored: true };
		const opened = await this.dependencies.openSession(
			{ kind: "task", taskId: task.id },
			workerModelOf(task),
		);
		return { opened, restored: false };
	}

	#firstInput(
		taskId: string,
		started: Readonly<{ restored: boolean }> | undefined,
	): AgentInputMessage {
		if (started !== undefined && !started.restored) return this.#assignmentInput(taskId);
		const pending = this.#require(taskId).messages.some((message) => message.deliveredAt == null);
		return started === undefined || pending
			? this.#messagesInput(taskId)
			: this.#resumeInput(taskId);
	}

	async #restore(task: Task, sessionId: string): Promise<OpenedAgentSession | undefined> {
		const logger = this.dependencies.logger.child({ taskId: task.id });
		try {
			const restored = await this.dependencies.restoreSession(
				{ kind: "task", taskId: task.id },
				sessionId,
				workerModelOf(task),
			);
			if (restored === undefined) {
				logger.warn("task.session_restore_failed", { sessionId, reason: "transcript_missing" });
			}
			return restored;
		} catch (error: unknown) {
			logger.warn("task.session_restore_failed", { sessionId, error });
			return undefined;
		}
	}

	// 次の実行の入力を返す。undefinedならこの実行を終える。
	async #runOnce(
		taskId: string,
		run: ActiveRun,
		opened: OpenedAgentSession,
		messages: readonly AgentInputMessage[],
	): Promise<readonly AgentInputMessage[] | undefined> {
		run.running = true;
		const result = await opened.session.run(messages).finally(() => {
			run.running = false;
		});
		if (isStopped(run)) return undefined;
		if (result.status !== "completed") throw new Error(describeRunFailure(result));
		this.#markMessagesDelivered(taskId, run.steered);
		run.steered.clear();
		const current = this.#require(taskId);
		// 実行中に渡せなかったメッセージは、終了報告の後でも同じセッションで渡して続ける。
		if (current.messages.some((message) => message.deliveredAt == null)) {
			this.#update(taskId, { status: "running", outcome: null });
			return [this.#messagesInput(taskId)];
		}
		if (isTerminalStatus(current.status)) return undefined;
		if (current.status === "waiting_input") {
			this.#parked.set(taskId, opened);
			run.opened = undefined;
			return undefined;
		}
		if (opened.session.hasBackground()) {
			const arrived = await this.#waitForBackgroundOrMessage(run, opened);
			if (isStopped(run)) return undefined;
			const latest = this.#require(taskId);
			if (isTerminalStatus(latest.status)) return undefined;
			if (latest.messages.some((message) => message.deliveredAt == null)) {
				return [this.#messagesInput(taskId)];
			}
			// 届いた完了通知は次の run の入力の前にセッションが入れる。
			if (arrived) return [];
		}
		if (!run.nudged) {
			run.nudged = true;
			return [{ kind: "task_check", text: JSON.stringify({ task_id: taskId }) }];
		}
		this.#fail(taskId, "Worker ended without a result, question, or failure report.");
		return undefined;
	}

	async #waitForBackgroundOrMessage(run: ActiveRun, opened: OpenedAgentSession): Promise<boolean> {
		const woken = Promise.withResolvers<boolean>();
		run.wake = () => woken.resolve(false);
		try {
			return await Promise.race([opened.session.waitForBackground(), woken.promise]);
		} finally {
			run.wake = undefined;
		}
	}

	#assignmentInput(taskId: string): AgentInputMessage {
		const task = this.#markMessagesDelivered(taskId);
		return {
			kind: "task_assignment",
			text: JSON.stringify({
				id: task.id,
				title: task.title,
				instructions: task.instructions,
				origin: describeOrigin(task.origin),
				created_at: task.createdAt,
				attempt: task.attempts,
				previous_reports: task.reports.map(toReportJson),
				messages: task.messages.map(toMessageJson),
			}),
		};
	}

	#messagesInput(taskId: string): AgentInputMessage {
		const pending = this.#require(taskId).messages.filter((message) => message.deliveredAt == null);
		this.#markMessagesDelivered(taskId);
		return toMessagesInput(taskId, pending);
	}

	#steer(taskId: string, run: ActiveRun, opened: OpenedAgentSession): void {
		const pending = this.#require(taskId).messages.filter(
			(message) => message.deliveredAt == null && !run.steered.has(message.id),
		);
		if (pending.length === 0) return;
		for (const message of pending) run.steered.add(message.id);
		opened.session.steer(toMessagesInput(taskId, pending));
	}

	#resumeInput(taskId: string): AgentInputMessage {
		return { kind: "task_resume", text: JSON.stringify({ task_id: taskId }) };
	}

	#markMessagesDelivered(taskId: string, ids?: ReadonlySet<string>): Task {
		const deliveredAt = this.#timestamp();
		const task = this.#require(taskId);
		return this.#update(taskId, {
			messages: task.messages.map((message) =>
				message.deliveredAt == null && (ids === undefined || ids.has(message.id))
					? withDeliveredAt(message, deliveredAt)
					: message,
			),
		});
	}

	#fail(taskId: string, reason: string): void {
		const task = this.#require(taskId);
		if (isTerminalStatus(task.status)) return;
		const report: TaskReport = {
			seq: task.reports.length + 1,
			kind: "failure",
			summary: reason,
			artifacts: [],
			reportedAt: this.#timestamp(),
			deliveredAt: null,
		};
		this.#update(taskId, { reports: [...task.reports, report], status: "failed", outcome: reason });
		this.#deliver(taskId, report);
	}

	#deliver(taskId: string, report: TaskReport): void {
		// 受付停止後は配送せず未配送のまま残し、次回起動時の再配送に任せる。
		if (!this.#accepting) return;
		const task = this.#require(taskId);
		const event: LunaEvent = {
			id: this.dependencies.createId(),
			type: TASK_REPORTED_EVENT_TYPE,
			source: TASK_EVENT_SOURCE,
			subject: task.id,
			occurredAt: this.#timestamp(),
			// 結果を受け取る実行は新しいセッションのことがあるため、結果をどう扱うかを含む依頼文も届ける。
			data: {
				task: summarizeTask(task),
				instructions: task.instructions,
				report: toReportJson(report),
			},
		};
		const delivery = this.dependencies.delivery.deliver(task.replyTo, event).then(
			(outcome) => {
				if (outcome === "rejected") {
					this.dependencies.logger
						.child({ taskId })
						.warn("task.delivery_rejected", { reportSeq: report.seq });
					return;
				}
				const latest = this.#require(taskId);
				const deliveredAt = this.#timestamp();
				this.#update(taskId, {
					reports: latest.reports.map((candidate) =>
						candidate.seq === report.seq ? withDeliveredAt(candidate, deliveredAt) : candidate,
					),
				});
			},
			(error: unknown) => {
				this.dependencies.logger
					.child({ taskId })
					.error("task.delivery_failed", { error, reportSeq: report.seq });
			},
		);
		this.#background.track(delivery);
	}

	#stop(run: ActiveRun): void {
		const opened = run.opened;
		if (opened === undefined) return;
		void this.dependencies.releaseTools(opened.ownerId).catch((error: unknown) => {
			this.dependencies.logger.error("task.tools_release_failed", { error });
		});
		void opened.session.abort().catch((error: unknown) => {
			this.dependencies.logger.warn("task.abort_failed", { error });
		});
		void opened.session.stopBackground().catch((error: unknown) => {
			this.dependencies.logger.warn("task.background_stop_failed", { error });
		});
	}

	async #closeSession(opened: OpenedAgentSession): Promise<void> {
		await this.dependencies.releaseTools(opened.ownerId).catch((error: unknown) => {
			this.dependencies.logger.error("task.tools_release_failed", { error });
		});
		await opened.session.close().catch((error: unknown) => {
			this.dependencies.logger.error("task.session_close_failed", { error });
		});
	}

	#visibleTaskFor(origin: ToolOrigin, taskId: string): Task {
		const task = this.#tasks.get(taskId);
		if (task === undefined || !isVisibleTo(task, viewerOf(origin))) {
			throw new TaskError(`Task ${taskId} is not available here`);
		}
		return task;
	}

	#update(taskId: string, patch: Partial<Omit<Task, "id" | "version">>): Task {
		const task: Task = { ...this.#require(taskId), ...patch, updatedAt: this.#timestamp() };
		this.#tasks.set(taskId, task);
		const previous = this.#writes.get(taskId) ?? Promise.resolve();
		const write = previous.then(async () => {
			const latest = this.#tasks.get(taskId);
			if (latest === undefined) return;
			await this.dependencies.store.save(latest).catch((error: unknown) => {
				this.dependencies.logger.child({ taskId }).error("task.save_failed", { error });
			});
		});
		this.#writes.set(taskId, write);
		void write.then(() => {
			if (this.#writes.get(taskId) === write) this.#writes.delete(taskId);
		});
		return task;
	}

	async #persist(taskId: string): Promise<void> {
		if (!this.#writes.has(taskId)) this.#update(taskId, {});
		await this.#writes.get(taskId);
	}

	#require(taskId: string): Task {
		const task = this.#tasks.get(taskId);
		if (task === undefined) throw new TaskError(`Unknown task ${taskId}`);
		return task;
	}

	#timestamp(): string {
		return this.dependencies.now().toISOString();
	}
}

function viewerOf(origin: ToolOrigin): TaskViewer {
	if (origin.kind === "task") throw new TaskError("A background task cannot see other tasks");
	return origin.kind === "event"
		? { kind: "event" }
		: { kind: "conversation", sessionKey: origin.session.key };
}

function toTaskOrigin(origin: ToolOrigin): TaskOrigin {
	if (origin.kind === "task") throw new TaskError("A background task cannot make requests");
	return origin.kind === "event"
		? { kind: "event", eventId: origin.eventId, eventType: origin.eventType }
		: origin;
}

const STATUS_AFTER_REPORT: Readonly<Record<TaskReportKind, TaskStatus | undefined>> = {
	progress: undefined,
	milestone: undefined,
	question: "waiting_input",
	result: "completed",
	failure: "failed",
};

function statusAfterReport(status: TaskStatus, kind: TaskReportKind): TaskStatus {
	return STATUS_AFTER_REPORT[kind] ?? status;
}

// cancelや停止は別の非同期処理から書き換えるため、await後に改めて読む。
function isStopped(run: ActiveRun): boolean {
	return run.stopReason !== undefined;
}

function withDeliveredAt<Item extends { deliveredAt: string | null }>(
	item: Item,
	deliveredAt: string,
): Item {
	return { ...item, deliveredAt };
}

function toReportJson(report: TaskReport): JsonObject {
	return {
		seq: report.seq,
		kind: report.kind,
		summary: report.summary,
		artifacts: report.artifacts,
		reported_at: report.reportedAt,
	};
}

function toMessagesInput(taskId: string, messages: readonly TaskMessage[]): AgentInputMessage {
	return {
		kind: "task_message",
		text: JSON.stringify({ task_id: taskId, messages: messages.map(toMessageJson) }),
	};
}

function toMessageJson(message: TaskMessage): JsonObject {
	return { id: message.id, text: message.text, received_at: message.receivedAt };
}
