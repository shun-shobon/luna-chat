import { ActiveExecutionSet } from "../../../shared/active-execution-set";
import type { JsonObject } from "../../../shared/json";
import type {
	AgentInputMessage,
	AgentSessionActivity,
} from "../../agent/ports/outbound/agent-session-port";
import type { LunaEvent } from "../../event/domain/luna-event";
import { toEventMessage } from "../../event/ports/event-message";
import { workerLabel, workerParty } from "../../messaging/domain/session-address";
import type { SessionParty } from "../../messaging/domain/session-address";
import { createSessionMessageEvent } from "../../messaging/domain/session-event";
import type {
	SessionMail,
	WorkerCaller,
	WorkerMailboxPort,
} from "../../messaging/ports/worker-mailbox-port";
import type { LoggerPort } from "../../observability/ports/logger-port";
import { describeRunFailure } from "../../tool/ports/agent-session-factory-port";
import type {
	OpenAgentSession,
	OpenedAgentSession,
	RestoreAgentSession,
} from "../../tool/ports/agent-session-factory-port";
import {
	describeWorker,
	matchesSearch,
	pendingMessagesOf,
	summarizeWorker,
	toBoardEntry,
	toMessageJson,
	waitingSendersOf,
	workerModelOf,
} from "../domain/worker";
import type {
	Worker,
	WorkerBoardStatus,
	WorkerChoice,
	WorkerMessage,
	WorkerSearch,
	WorkerStop,
} from "../domain/worker";
import type { WorkerStopNotifierPort } from "../ports/worker-stop-notifier-port";
import type { WorkerStorePort } from "../ports/worker-store-port";

const MAX_INTERRUPTIONS = 5;
const BOARD_RECENT_MS = 86_400_000;
const BOARD_LIMIT = 20;
const DASHBOARD_LIMIT = 50;
const LAST_TEXT_LIMIT = 20_000;
const MESSAGE_TOOL_NAME = "session_message";

type WorkerServiceDependencies = Readonly<{
	createId: () => string;
	logger: LoggerPort;
	notifier: WorkerStopNotifierPort;
	now: () => Date;
	openSession: OpenAgentSession;
	releaseTools: (ownerId: string) => Promise<void>;
	restoreSession: RestoreAgentSession;
	store: WorkerStorePort;
}>;

type ActiveRun = {
	halted: boolean;
	lastText: string | null;
	opened: OpenedAgentSession | undefined;
	// 最後にメッセージを送ってから、ほかの作業をしていない相手。
	reported: Set<string>;
	running: boolean;
	// 割り込みで渡したメッセージ。モデルが読む前に中断されうるため、実行が最後まで終わってから配送済みにする。
	steered: Set<string>;
	// バックグラウンド実行の終了を待っている間に届いた入力で待ちを解く。
	wake: (() => void) | undefined;
};

type StopCause = Readonly<{
	reason: WorkerStop["reason"];
	detail: string | null;
	by?: SessionParty;
}>;

class WorkerError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "WorkerError";
	}
}

export class WorkerService implements WorkerMailboxPort {
	readonly #background = new ActiveExecutionSet();
	// メッセージに数えない知らせは配送し直さないため、保存せずに次の入力まで持つ。
	readonly #notices = new Map<string, AgentInputMessage[]>();
	readonly #runs = new Map<string, ActiveRun>();
	readonly #workers = new Map<string, Worker>();
	readonly #writes = new Map<string, Promise<void>>();
	#accepting = false;

	constructor(private readonly dependencies: WorkerServiceDependencies) {}

	async start(): Promise<void> {
		for (const worker of await this.dependencies.store.loadAll()) {
			this.#workers.set(worker.id, worker);
		}
		this.#accepting = true;
		for (const worker of [...this.#workers.values()].filter(({ running }) => running)) {
			const interruptions = worker.interruptions + 1;
			this.#update(worker.id, { interruptions });
			if (interruptions >= MAX_INTERRUPTIONS) {
				this.#settle(worker.id, undefined, {
					reason: "interrupted",
					detail: `Worker was interrupted ${String(MAX_INTERRUPTIONS)} times in a row.`,
				});
			}
		}
		this.#pump();
	}

	stopIntake(): void {
		this.#accepting = false;
		for (const run of this.#runs.values()) this.#halt(run);
	}

	async drain(): Promise<void> {
		this.stopIntake();
		await this.#background.drain();
		while (this.#writes.size > 0) await Promise.allSettled(this.#writes.values());
	}

	async begin(
		caller: WorkerCaller,
		startedBy: SessionParty,
		input: Readonly<{ title: string; instructions: string; worker: WorkerChoice }>,
	): Promise<Worker> {
		this.#assertAccepting();
		this.#assertCurrent(caller);
		const now = this.#timestamp();
		const worker: Worker = {
			version: 1,
			id: this.dependencies.createId(),
			title: input.title,
			instructions: input.instructions,
			worker: { name: input.worker.name, ...input.worker.model },
			startedBy,
			running: true,
			interruptions: 0,
			createdAt: now,
			updatedAt: now,
			messages: [],
			lastStop: null,
			sessionId: null,
		};
		this.#workers.set(worker.id, worker);
		await this.#persist(worker.id);
		this.#pump();
		return worker;
	}

	titleOfCaller(caller: WorkerCaller): string {
		this.#assertCurrent(caller);
		if (caller.origin.kind !== "worker") throw new WorkerError("The caller is not a worker");
		return this.#require(caller.origin.workerId).title;
	}

	async receive(workerId: string, mail: SessionMail): Promise<void> {
		this.#assertAccepting();
		const worker = this.#require(workerId);
		const message: WorkerMessage = {
			id: mail.id,
			from: mail.from,
			to: workerParty(workerId),
			text: mail.text,
			sentAt: mail.sentAt,
			deliveredAt: null,
		};
		this.#update(workerId, { messages: [...worker.messages, message] });
		const run = this.#steerable(workerId);
		if (run !== undefined) {
			run.steered.add(message.id);
			this.#steer(run, this.#messageInput(message));
		}
		this.#awaken(workerId);
		await this.#persist(workerId);
	}

	receiveEvent(workerId: string, event: LunaEvent): void {
		this.#assertAccepting();
		this.#require(workerId);
		const input = toEventMessage(event);
		const run = this.#steerable(workerId);
		if (run !== undefined) {
			this.#steer(run, input);
			return;
		}
		this.#notices.set(workerId, [...(this.#notices.get(workerId) ?? []), input]);
		this.#awaken(workerId);
	}

	recordSent(caller: WorkerCaller, sent: SessionMail & Readonly<{ to: SessionParty }>): void {
		if (caller.origin.kind !== "worker") throw new WorkerError("The caller is not a worker");
		const { workerId } = caller.origin;
		this.#update(workerId, {
			messages: [
				...this.#require(workerId).messages,
				{
					id: sent.id,
					from: sent.from,
					to: sent.to,
					text: sent.text,
					sentAt: sent.sentAt,
					deliveredAt: sent.sentAt,
				},
			],
		});
		this.#runs.get(workerId)?.reported.add(sent.to.label);
	}

	async stop(
		caller: WorkerCaller,
		by: SessionParty,
		workerId: string,
		reason: string | null,
	): Promise<void> {
		this.#assertAccepting();
		this.#assertCurrent(caller);
		if (by.label === workerLabel(workerId)) {
			throw new WorkerError("A worker cannot stop itself; finish instead");
		}
		if (!this.#require(workerId).running) {
			throw new WorkerError(`Worker ${workerId} is not running`);
		}
		const run = this.#runs.get(workerId);
		this.#settle(workerId, run, { reason: "stopped", detail: reason, by });
		if (run !== undefined) this.#halt(run);
		await this.#persist(workerId);
	}

	search(search: WorkerSearch): readonly JsonObject[] {
		return this.#sorted()
			.filter((worker) => matchesSearch(worker, search))
			.slice(0, search.limit)
			.map(summarizeWorker);
	}

	show(workerId: string): JsonObject {
		const worker = this.#require(workerId);
		return {
			worker: describeWorker(worker),
			instructions: worker.instructions,
			messages: worker.messages.map(toMessageJson),
		};
	}

	recent(): readonly JsonObject[] {
		return this.#board();
	}

	snapshot(): WorkerBoardStatus {
		return {
			running: [...this.#workers.values()].filter((worker) => worker.running).length,
			workers: this.#recentWorkers().slice(0, DASHBOARD_LIMIT),
		};
	}

	#sorted(): Worker[] {
		return [...this.#workers.values()].toSorted(
			(left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt),
		);
	}

	// 更新の順に並べると、報告のたびに順番が変わって渡し直すことになる。
	#board(excludedId?: string): readonly JsonObject[] {
		return this.#recentWorkers()
			.filter(({ id }) => id !== excludedId)
			.slice(0, BOARD_LIMIT)
			.toSorted((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
			.map(toBoardEntry);
	}

	#recentWorkers(): Worker[] {
		const nowMs = this.dependencies.now().getTime();
		return this.#sorted().filter(
			(worker) => worker.running || nowMs - Date.parse(worker.updatedAt) < BOARD_RECENT_MS,
		);
	}

	#steerable(workerId: string): ActiveRun | undefined {
		const run = this.#runs.get(workerId);
		return run !== undefined && run.running && !run.halted ? run : undefined;
	}

	#steer(run: ActiveRun, input: AgentInputMessage): void {
		run.reported.clear();
		run.opened?.session.steer(input);
	}

	// 止まっていれば動かし、バックグラウンド実行を待っていれば待ちを解く。
	#awaken(workerId: string): void {
		if (!this.#require(workerId).running) this.#update(workerId, { running: true });
		this.#runs.get(workerId)?.wake?.();
		this.#pump();
	}

	#pump(): void {
		if (!this.#accepting) return;
		for (const worker of this.#workers.values()) {
			if (!worker.running || this.#runs.has(worker.id)) continue;
			const run: ActiveRun = {
				halted: false,
				lastText: null,
				opened: undefined,
				reported: new Set(),
				running: false,
				steered: new Set(),
				wake: undefined,
			};
			this.#runs.set(worker.id, run);
			this.#background.track(this.#drive(worker.id, run));
		}
	}

	async #drive(workerId: string, run: ActiveRun): Promise<void> {
		try {
			const { opened, restored } = await this.#open(this.#require(workerId));
			run.opened = opened;
			opened.session.observe((activity) => {
				if (isWork(activity)) run.reported.clear();
			});
			// 止めた実行のためにメッセージを配送済みにしたり、入力を渡していないセッションを保存したりしないよう、入力は停止を確かめてから作る。
			if (isHalted(run)) return;
			let inputs: readonly AgentInputMessage[] | undefined = this.#firstInputs(workerId, restored);
			this.#update(workerId, { sessionId: opened.session.id });
			while (inputs !== undefined) inputs = await this.#runOnce(workerId, run, opened, inputs);
		} catch (error: unknown) {
			if (isHalted(run)) return;
			this.dependencies.logger.child({ workerId }).error("worker.run_failed", { error });
			this.#settle(workerId, run, {
				reason: "run_failed",
				detail: error instanceof Error ? error.message : String(error),
			});
		} finally {
			// 次の実行が同じセッションを記録から開き直すため、閉じ終えてから実行枠を外す。
			if (run.opened !== undefined) await this.#closeSession(run.opened);
			this.#runs.delete(workerId);
			this.#pump();
		}
	}

	async #open(
		worker: Worker,
	): Promise<Readonly<{ opened: OpenedAgentSession; restored: boolean }>> {
		const restored = worker.sessionId == null ? undefined : await this.#restore(worker);
		if (restored !== undefined) return { opened: restored, restored: true };
		const opened = await this.dependencies.openSession(
			{ kind: "worker", workerId: worker.id },
			workerModelOf(worker),
		);
		return { opened, restored: false };
	}

	async #restore(worker: Worker): Promise<OpenedAgentSession | undefined> {
		const { sessionId } = worker;
		if (sessionId == null) return undefined;
		const logger = this.dependencies.logger.child({ workerId: worker.id });
		try {
			const restored = await this.dependencies.restoreSession(
				{ kind: "worker", workerId: worker.id },
				sessionId,
				workerModelOf(worker),
			);
			if (restored === undefined) {
				logger.warn("worker.session_restore_failed", { sessionId, reason: "transcript_missing" });
			}
			return restored;
		} catch (error: unknown) {
			logger.warn("worker.session_restore_failed", { sessionId, error });
			return undefined;
		}
	}

	#firstInputs(workerId: string, restored: boolean): readonly AgentInputMessage[] {
		const worker = this.#require(workerId);
		const resume = resumeOf(worker);
		const board: AgentInputMessage = {
			kind: "worker_board",
			text: JSON.stringify(this.#board(workerId)),
		};
		if (!restored) {
			this.#markDelivered(workerId);
			const assignment: AgentInputMessage = {
				kind: "worker_assignment",
				text: JSON.stringify({
					workerId,
					title: worker.title,
					instructions: worker.instructions,
					from: worker.startedBy.address,
					createdAt: worker.createdAt,
					resume,
					messages: worker.messages.map(toMessageJson),
				}),
			};
			return [assignment, ...this.#takeNotices(workerId), board];
		}
		return [
			...(resume == null ? [] : [{ kind: "worker_resume", text: JSON.stringify(resume) }]),
			...this.#takePending(workerId),
			board,
		];
	}

	// 次の実行の入力を返す。undefinedならこの作業エージェントは止まっている。
	async #runOnce(
		workerId: string,
		run: ActiveRun,
		opened: OpenedAgentSession,
		inputs: readonly AgentInputMessage[],
	): Promise<readonly AgentInputMessage[] | undefined> {
		run.running = true;
		run.reported.clear();
		const result = await opened.session.run(inputs).finally(() => {
			run.running = false;
		});
		if (isHalted(run)) return undefined;
		if (result.status !== "completed") throw new Error(describeRunFailure(result));
		run.lastText = result.finalText ?? run.lastText;
		this.#markDelivered(workerId, run.steered);
		run.steered.clear();
		this.#update(workerId, { interruptions: 0 });

		const arrived = this.#takePending(workerId);
		if (arrived.length > 0) return arrived;
		if (opened.session.hasBackground()) {
			const exited = await this.#waitForBackgroundOrInput(run, opened);
			if (isHalted(run)) return undefined;
			const pending = this.#takePending(workerId);
			// 届いた完了通知は次の run の入力の前にセッションが入れる。
			if (exited || pending.length > 0) return pending;
		}
		this.#settle(workerId, run, { reason: "finished", detail: null });
		return undefined;
	}

	async #waitForBackgroundOrInput(run: ActiveRun, opened: OpenedAgentSession): Promise<boolean> {
		const woken = Promise.withResolvers<boolean>();
		run.wake = () => woken.resolve(false);
		try {
			return await Promise.race([opened.session.waitForBackground(), woken.promise]);
		} finally {
			run.wake = undefined;
		}
	}

	#messageInput(message: WorkerMessage): AgentInputMessage {
		const sender = message.from.address;
		return toEventMessage(
			createSessionMessageEvent({
				id: message.id,
				from: message.from,
				workerTitle:
					sender.kind === "worker" ? (this.#workers.get(sender.workerId)?.title ?? null) : null,
				text: message.text,
				occurredAt: message.sentAt,
			}),
		);
	}

	#takePending(workerId: string): readonly AgentInputMessage[] {
		const messages = pendingMessagesOf(this.#require(workerId));
		if (messages.length > 0) this.#markDelivered(workerId);
		return [
			...messages.map((message) => this.#messageInput(message)),
			...this.#takeNotices(workerId),
		];
	}

	#takeNotices(workerId: string): readonly AgentInputMessage[] {
		const notices = this.#notices.get(workerId) ?? [];
		this.#notices.delete(workerId);
		return notices;
	}

	#markDelivered(workerId: string, ids?: ReadonlySet<string>): void {
		const deliveredAt = this.#timestamp();
		this.#update(workerId, {
			messages: this.#require(workerId).messages.map((message) =>
				message.deliveredAt == null && (ids === undefined || ids.has(message.id))
					? withDeliveredAt(message, deliveredAt)
					: message,
			),
		});
	}

	// 止まった印を付け、待っている相手へ知らせる。
	#settle(workerId: string, run: ActiveRun | undefined, cause: StopCause): void {
		const worker = this.#require(workerId);
		const lastText = run?.lastText?.slice(0, LAST_TEXT_LIMIT) ?? null;
		this.#update(workerId, {
			running: false,
			interruptions: 0,
			lastStop: {
				at: this.#timestamp(),
				reason: cause.reason,
				detail: cause.detail,
				lastText,
				by: cause.by?.label ?? null,
				messageCount: worker.messages.length,
			},
		});
		for (const sender of waitingSendersOf(worker)) {
			if (sender.label === cause.by?.label) continue;
			if (cause.reason === "finished" && (run?.reported.has(sender.label) ?? false)) continue;
			this.#background.track(
				this.dependencies.notifier
					.notifyStopped(sender.address, workerParty(workerId), {
						worker: { kind: "worker", workerId },
						workerTitle: worker.title,
						reason: cause.reason,
						detail: cause.detail,
						lastText,
						messages: sender.messages,
					})
					.catch((error: unknown) => {
						this.dependencies.logger
							.child({ workerId })
							.warn("worker.stop_notice_failed", { error, to: sender.label });
					}),
			);
		}
	}

	#halt(run: ActiveRun): void {
		run.halted = true;
		run.wake?.();
		const { opened } = run;
		if (opened === undefined) return;
		void this.dependencies.releaseTools(opened.ownerId).catch((error: unknown) => {
			this.dependencies.logger.error("worker.tools_release_failed", { error });
		});
		void opened.session.abort().catch((error: unknown) => {
			this.dependencies.logger.warn("worker.abort_failed", { error });
		});
		void opened.session.stopBackground().catch((error: unknown) => {
			this.dependencies.logger.warn("worker.background_stop_failed", { error });
		});
	}

	async #closeSession(opened: OpenedAgentSession): Promise<void> {
		await this.dependencies.releaseTools(opened.ownerId).catch((error: unknown) => {
			this.dependencies.logger.error("worker.tools_release_failed", { error });
		});
		await opened.session.close().catch((error: unknown) => {
			this.dependencies.logger.error("worker.session_close_failed", { error });
		});
	}

	#assertAccepting(): void {
		if (!this.#accepting) throw new WorkerError("Worker intake is stopped");
	}

	// 止めた実行からの呼び出しが、続きの実行や相手に影響しないようにする。ownerId はセッションを開くたびに変わる。
	#assertCurrent(caller: WorkerCaller): void {
		if (caller.origin.kind !== "worker") return;
		const run = this.#runs.get(caller.origin.workerId);
		if (run === undefined || run.halted || run.opened?.ownerId !== caller.ownerId) {
			throw new WorkerError(`Worker ${caller.origin.workerId} is not running in this session`);
		}
	}

	#update(workerId: string, patch: Partial<Omit<Worker, "id" | "version">>): Worker {
		const worker: Worker = {
			...this.#require(workerId),
			...patch,
			updatedAt: this.#timestamp(),
		};
		this.#workers.set(workerId, worker);
		const previous = this.#writes.get(workerId) ?? Promise.resolve();
		const write = previous.then(async () => {
			const latest = this.#workers.get(workerId);
			if (latest === undefined) return;
			await this.dependencies.store.save(latest).catch((error: unknown) => {
				this.dependencies.logger.child({ workerId }).error("worker.save_failed", { error });
			});
		});
		this.#writes.set(workerId, write);
		void write.then(() => {
			if (this.#writes.get(workerId) === write) this.#writes.delete(workerId);
		});
		return worker;
	}

	async #persist(workerId: string): Promise<void> {
		if (!this.#writes.has(workerId)) this.#update(workerId, {});
		await this.#writes.get(workerId);
	}

	#require(workerId: string): Worker {
		const worker = this.#workers.get(workerId);
		if (worker === undefined) throw new WorkerError(`Unknown worker ${workerId}`);
		return worker;
	}

	#timestamp(): string {
		return this.dependencies.now().toISOString();
	}
}

// 止められた後か、中断した後に続ける時に、その事情を伝える。
function resumeOf(worker: Worker): JsonObject | null {
	if (worker.interruptions > 0 || worker.lastStop?.reason === "interrupted") {
		return { cause: "interrupted" };
	}
	if (worker.lastStop?.reason === "stopped") {
		return { cause: "stopped", by: worker.lastStop.by, reason: worker.lastStop.detail };
	}
	return null;
}

function isWork(activity: AgentSessionActivity): boolean {
	return activity.kind !== "tool_call" || activity.toolName !== MESSAGE_TOOL_NAME;
}

// 停止は別の非同期処理から書き換えるため、await後に改めて読む。
function isHalted(run: ActiveRun): boolean {
	return run.halted;
}

function withDeliveredAt(message: WorkerMessage, deliveredAt: string): WorkerMessage {
	return { ...message, deliveredAt };
}
