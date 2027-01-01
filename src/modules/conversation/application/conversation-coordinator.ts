import { formatLocalDate } from "../../../shared/local-date";
import type {
	AgentInputMessage,
	AgentRunResult,
	ModelSelection,
} from "../../agent/ports/outbound/agent-session-port";
import type { LunaEvent } from "../../event/domain/luna-event";
import { toEventMessage } from "../../event/ports/event-message";
import type { LoggerPort } from "../../observability/ports/logger-port";
import { describeRunFailure } from "../../tool/ports/agent-session-factory-port";
import type {
	OpenAgentSession,
	OpenedAgentSession,
	RestoreAgentSession,
} from "../../tool/ports/agent-session-factory-port";
import { createConversationResumedEvent } from "../domain/conversation-resumed-event";
import type {
	AcceptedConversationEvent,
	ConversationSession,
} from "../domain/conversation-session";
import type {
	ConversationPhase,
	ConversationRunPurpose,
	ConversationStatus,
} from "../domain/conversation-status";
import type { ConversationHistoryPort } from "../ports/conversation-history-port";
import type { ConversationMemoryPort } from "../ports/conversation-memory-port";
import type {
	ConversationStatePort,
	OpenConversation,
	StoppedConversations,
} from "../ports/conversation-state-port";
import type { ConversationWorkerBoardPort } from "../ports/conversation-worker-board-port";

type ConversationSettings = Readonly<{
	debounceMs: number;
	initialHistoryLimit: number;
	sessionMemoryEnabled: boolean;
	sessionIdleMs: number;
	typingIdleMs: number;
}>;

type ConversationCoordinatorOptions = Readonly<{
	// 集約の待機（debounce・入力中の待機）をせずにすぐ実行へ渡す入力。音声の発話など。
	isImmediate: (event: LunaEvent) => boolean;
	// 集約の待機・記憶の保存と変化・作業一覧を省く会話。声の短いやり取りなど。
	isLightweight: (session: ConversationSession) => boolean;
	// 停止する時に終わらせず、次の起動で再開するか。応答を待つ接続がある会話は再開できない。
	isResumable: (session: ConversationSession) => boolean;
	// 前回の記憶の保存からこれだけ経ち、かつアイドルがこれだけ続いたら、会話の途中でも記憶を保存する。
	memoryCheckpointIntervalMs: number;
	memoryCheckpointIdleMs: number;
	// 入力より先に開いたセッションを、入力が届かないまま閉じるまでの時間。
	preparedIdleMs: number;
	// 設定の読み直しで変わるため、使うたびに呼ぶ。
	settings: () => ConversationSettings;
}>;

type ConversationDependencies = Readonly<{
	createId: () => string;
	history: ConversationHistoryPort;
	logger: LoggerPort;
	memory: ConversationMemoryPort;
	now: () => Date;
	onBatchSettled(eventIds: readonly string[], succeeded: boolean): void;
	openSession: OpenAgentSession;
	releaseTools: (ownerId: string) => Promise<void>;
	restoreSession: RestoreAgentSession;
	// その入力で発言した人。人ごとのメモを渡すために使う。
	speakersOf: (event: LunaEvent) => readonly string[];
	states: Pick<ConversationStatePort, "save">;
	workers: ConversationWorkerBoardPort;
}>;

type ScheduledTimeout = Readonly<{ cancel(): void }>;

export class ConversationCoordinator {
	readonly #actors = new Map<string, ConversationActor>();
	#accepting = true;

	constructor(
		private readonly dependencies: ConversationDependencies,
		private readonly options: ConversationCoordinatorOptions,
	) {}

	// 停止した時に開いていた会話をすべて開き直し、再開したことを伝えて動かす。
	resume(stopped: StoppedConversations): void {
		for (const conversation of stopped.conversations) {
			const { session } = conversation;
			const event = createConversationResumedEvent({
				id: this.dependencies.createId(),
				session,
				stoppedAt: stopped.stoppedAt,
				resumedAt: this.dependencies.now(),
			});
			this.#actorFor(session).resume(conversation, event);
		}
	}

	accept(input: AcceptedConversationEvent): boolean {
		if (!this.#accepting) return false;
		this.#actorFor(input.session).accept(input.event);
		return true;
	}

	// 入力が届く前にセッションを開き、次の実行を速く始められるようにする。
	prepare(session: ConversationSession): void {
		if (!this.#accepting) return;
		this.#actorFor(session).prepare();
	}

	acceptFollowUp(input: AcceptedConversationEvent, targetId: string): void {
		if (!this.#accepting) return;
		this.#actors.get(input.session.key)?.acceptFollowUp(input.event, targetId);
	}

	remember(sessionKey: string, id: string): void {
		if (!this.#accepting) return;
		this.#actors.get(sessionKey)?.remember(id);
	}

	configure(session: ConversationSession, settings: ModelSelection): boolean {
		if (!this.#accepting) return false;
		return this.#actorFor(session).configure(settings);
	}

	endSession(sessionKey: string): boolean {
		if (!this.#accepting) return false;
		const actor = this.#actors.get(sessionKey);
		if (actor === undefined || !actor.hasSession) return false;
		actor.end();
		return true;
	}

	typing(session: ConversationSession, participantId: string): void {
		if (!this.#accepting) return;
		this.#actorFor(session).typing(participantId);
	}

	stopIntake(): void {
		this.#accepting = false;
	}

	async drain(): Promise<void> {
		this.stopIntake();
		const stoppedAt = this.dependencies.now().toISOString();
		const actors = [...this.#actors.values()];
		await Promise.all(actors.map(async (actor) => await actor.shutdown()));
		await this.dependencies.states.save({
			stoppedAt,
			conversations: actors.flatMap((actor) => actor.leftOpen ?? []),
		});
	}

	snapshot(): readonly ConversationStatus[] {
		return [...this.#actors.values()].flatMap((actor) => actor.status() ?? []);
	}

	hasSession(sessionKey: string): boolean {
		return this.#actors.get(sessionKey)?.hasSession ?? false;
	}

	#actorFor(session: ConversationSession): ConversationActor {
		const existing = this.#actors.get(session.key);
		if (existing !== undefined) return existing;
		const actor = new ConversationActor(session, this.dependencies, this.options, () => {
			this.#actors.delete(session.key);
		});
		this.#actors.set(session.key, actor);
		return actor;
	}
}

type Command =
	| Readonly<{ kind: "configure"; settings: ModelSelection }>
	| Readonly<{ kind: "end" }>
	| Readonly<{ kind: "resume"; conversation: OpenConversation; event: LunaEvent }>
	| Readonly<{ kind: "prepare" }>
	| Readonly<{ kind: "accept"; event: LunaEvent }>
	| Readonly<{ kind: "accept_follow_up"; event: LunaEvent; targetId: string }>
	| Readonly<{ kind: "remember"; id: string }>
	| Readonly<{ kind: "typing"; userId: string }>
	| Readonly<{ kind: "typing_idle"; userId: string; token: number }>
	| Readonly<{ kind: "debounce"; token: number }>
	| Readonly<{ kind: "idle"; token: number }>
	| Readonly<{ kind: "memory_checkpoint"; token: number }>
	| Readonly<{ kind: "background"; token: number; arrived: boolean }>
	| Readonly<{
			kind: "session_ready";
			token: number;
			opened: OpenedAgentSession;
			history: readonly LunaEvent[];
			batch: readonly LunaEvent[];
	  }>
	| Readonly<{ kind: "operation_failed"; token: number; operation: string; error: unknown }>
	| Readonly<{ kind: "run_finished"; token: number; result: AgentRunResult }>
	| Readonly<{ kind: "close_finished"; token: number }>
	| Readonly<{ kind: "shutdown"; resolve: () => void }>;

class ConversationActor {
	#phase: ConversationPhase = "collecting";
	#phaseSince: Date;
	#idleDeadlineAt: Date | undefined;
	#mailbox = Promise.resolve();
	#openingBatch: LunaEvent[] = [];
	#queue: LunaEvent[] = [];
	#knownIds = new Set<string>();
	#opened: OpenedAgentSession | undefined;
	#lastWorkerBoard: string | undefined;
	#purpose: ConversationRunPurpose | undefined;
	#debounceReady = false;
	#debounceToken = 0;
	#immediatePending = false;
	#idleToken = 0;
	#operationToken = 0;
	#typingTokens = new Map<string, number>();
	#typingTimers = new Map<string, ScheduledTimeout>();
	#debounceTimer: ScheduledTimeout | undefined;
	#idleTimer: ScheduledTimeout | undefined;
	#checkpointTimer: ScheduledTimeout | undefined;
	// 前回の記憶の保存（なければセッションを開いた時）と、その後に会話の実行を終えたか。
	#memorySavedAt: Date | undefined;
	#unsavedConversation = false;
	#shutdownRequested = false;
	#shutdownWaiters: Array<() => void> = [];
	#sessionStarted = false;
	#endRequested = false;
	#endPending = false;
	#modelSettings: ModelSelection | undefined;
	// 再起動の前のセッション。次に開く時に、新しく開く代わりに開き直す。
	#previousSessionId: string | undefined;
	#leftOpen: OpenConversation | undefined;
	readonly #activeEventIds = new Set<string>();
	readonly #logger: LoggerPort;

	constructor(
		private readonly session: ConversationSession,
		private readonly dependencies: ConversationDependencies,
		private readonly options: ConversationCoordinatorOptions,
		private readonly onClosed: () => void,
	) {
		this.#phaseSince = dependencies.now();
		this.#logger = dependencies.logger.child({ conversationSession: session.key });
	}

	status(): ConversationStatus | undefined {
		if (this.#phase === "closed") return undefined;
		const agent = this.#opened?.session.status();
		const phase =
			this.#phase === "running" && (agent?.phase === "retry_wait" || agent?.phase === "compacting")
				? agent.phase
				: this.#phase;
		return {
			context: this.session.context,
			idleDeadlineAt:
				this.#phase === "idle" && this.#idleTimer !== undefined
					? (this.#idleDeadlineAt?.toISOString() ?? null)
					: null,
			key: this.session.key,
			modelSettings: this.#modelSettings ?? null,
			phase,
			phaseSince: this.#phaseSince.toISOString(),
			purpose: this.#purpose ?? null,
			queuedEvents: this.#openingBatch.length + this.#queue.length,
			retries: agent?.retries ?? 0,
			sessionId: agent?.id ?? null,
			source: this.session.source,
		};
	}

	// 停止のために閉じた時の状態。
	get leftOpen(): OpenConversation | undefined {
		return this.#leftOpen;
	}

	resume(conversation: OpenConversation, event: LunaEvent): void {
		this.#sessionStarted = true;
		this.#post({ kind: "resume", conversation, event });
	}

	accept(event: LunaEvent): void {
		this.#sessionStarted = true;
		this.#post({ kind: "accept", event });
	}

	prepare(): void {
		this.#sessionStarted = true;
		this.#post({ kind: "prepare" });
	}

	acceptFollowUp(event: LunaEvent, targetId: string): void {
		this.#post({ kind: "accept_follow_up", event, targetId });
	}

	remember(id: string): void {
		this.#post({ kind: "remember", id });
	}

	configure(settings: ModelSelection): boolean {
		if (
			this.#phase === "closing" ||
			this.#phase === "closed" ||
			this.#endPending ||
			this.#purpose === "session_memory"
		)
			return false;
		this.#sessionStarted = true;
		this.#post({ kind: "configure", settings });
		return true;
	}

	end(): void {
		this.#endPending = true;
		this.#post({ kind: "end" });
	}

	get hasSession(): boolean {
		return this.#sessionStarted && this.#phase !== "closed";
	}

	typing(userId: string): void {
		this.#post({ kind: "typing", userId });
	}

	async shutdown(): Promise<void> {
		if (this.#phase === "closed") return;
		await new Promise<void>((resolve) => {
			this.#post({ kind: "shutdown", resolve });
		});
	}

	#post(command: Command): void {
		this.#mailbox = this.#mailbox.then(() => {
			try {
				this.#handle(command);
			} catch (error: unknown) {
				this.#logError(error, "actor/mailbox");
				if (this.#opened !== undefined) this.#closeStale(this.#opened);
				this.#finishClose();
			}
		});
	}

	#handle(command: Command): void {
		if (command.kind === "session_ready" && !this.#matches(command.token, "opening")) {
			this.#closeStale(command.opened);
			return;
		}
		if (this.#phase === "closed") {
			if (command.kind === "shutdown") command.resolve();
			return;
		}
		switch (command.kind) {
			case "configure":
				this.#modelSettings = command.settings;
				this.#opened?.session.setModel(command.settings);
				if (
					this.#phase === "collecting" &&
					this.#opened === undefined &&
					this.#queue.length === 0
				) {
					this.#enter("idle");
					this.#armIdle();
				} else if (this.#phase === "idle") {
					this.#armIdle();
				}
				return;
			case "end":
				this.#endRequested = true;
				if (this.#phase === "idle") this.#preserveSessionMemory();
				else if (this.#phase === "collecting") {
					this.#debounceTimer?.cancel();
					this.#debounceTimer = undefined;
					this.#closeSession();
				}
				return;
			case "resume":
				this.#previousSessionId = command.conversation.sessionId ?? undefined;
				this.#modelSettings = command.conversation.modelSettings ?? undefined;
				for (const id of command.conversation.knownIds) this.#knownIds.add(id);
				this.#queue.push(command.event);
				this.#beginCollecting(true);
				return;
			case "prepare":
				if (this.#phase === "idle") this.#opened?.session.prepare();
				else if (this.#phase === "collecting" && this.#queue.length === 0) this.#openPrepared();
				return;
			case "accept":
				this.#knownIds.add(command.event.id);
				this.#handleAccept(command.event);
				return;
			case "accept_follow_up":
				// 終了処理に入ったセッションへ渡すと、次に開くセッションが知らないメッセージの話になる。
				if (
					this.#knownIds.has(command.targetId) &&
					!this.#endRequested &&
					this.#purpose !== "session_memory" &&
					this.#phase !== "closing"
				) {
					this.#handleAccept(command.event);
				}
				return;
			case "remember":
				this.#knownIds.add(command.id);
				return;
			case "typing":
				this.#handleTyping(command.userId);
				return;
			case "typing_idle":
				if (this.#typingTokens.get(command.userId) === command.token) {
					this.#typingTokens.delete(command.userId);
					this.#typingTimers.delete(command.userId);
					this.#tryBeginBatch();
					if (
						this.#typingTokens.size === 0 &&
						!this.#sessionStarted &&
						this.#phase === "collecting"
					) {
						this.#finishClose();
					}
				}
				return;
			case "debounce":
				if (command.token === this.#debounceToken && this.#phase === "collecting") {
					this.#debounceTimer = undefined;
					this.#debounceReady = true;
					this.#tryBeginBatch();
				}
				return;
			case "idle":
				if (command.token !== this.#idleToken) return;
				this.#cancelIdleTimers();
				if (this.#phase === "idle") this.#preserveSessionMemory();
				return;
			case "memory_checkpoint":
				if (command.token !== this.#idleToken || this.#phase !== "idle") return;
				this.#checkpointTimer = undefined;
				this.#saveMemoryCheckpoint();
				return;
			case "background":
				if (command.token !== this.#idleToken || this.#phase !== "idle") return;
				if (command.arrived) this.#startRun(this.#batchMessages([]), "conversation");
				else this.#resetIdleTimer();
				return;
			case "session_ready":
				this.#openingBatch = [];
				this.#opened = command.opened;
				this.#memorySavedAt = this.dependencies.now();
				for (const event of command.history) this.#knownIds.add(event.id);
				this.#logger.info("conversation.session_opened", {
					eventCount: command.batch.length,
					historyCount: command.history.length,
					sessionId: command.opened.session.id,
				});
				if (command.batch.length === 0) {
					this.#handlePrepared(command.opened);
					return;
				}
				this.#startRun(
					[
						...(command.history.length === 0
							? []
							: [{ kind: "history", text: JSON.stringify(command.history) }]),
						...this.#userNotes(command.opened, command.batch),
						...this.#batchMessages(command.batch),
					],
					"conversation",
				);
				return;
			case "operation_failed":
				if (command.token !== this.#operationToken) return;
				this.#logError(command.error, command.operation);
				this.#openingBatch = [];
				this.#settleActive(false);
				this.#closeSession();
				return;
			case "run_finished":
				if (command.token !== this.#operationToken || this.#phase !== "running") return;
				this.#handleRunFinished(command.result);
				return;
			case "close_finished":
				if (!this.#matches(command.token, "closing")) return;
				this.#resetSession();
				this.#logger.info("conversation.session_closed");
				this.#continueOrClose();
				return;
			case "shutdown":
				this.#shutdownWaiters.push(command.resolve);
				this.#shutdownRequested = true;
				this.#clearTypingTimers();
				if (this.#resumable) this.#leaveOpen();
				else if (this.#phase === "idle") this.#preserveSessionMemory();
				else if (this.#phase === "collecting") {
					this.#debounceReady = true;
					if (this.#queue.length > 0) this.#tryBeginBatch();
					else this.#closeSession();
				}
		}
	}

	#handleAccept(event: LunaEvent): void {
		// 記憶の保存中に届いた入力は、保存の実行に混ぜず、終わってから会話として渡す。
		// #purpose は次の実行まで残るため、途中の保存は実行中に限る。
		if (
			this.#endRequested ||
			this.#purpose === "session_memory" ||
			(this.#phase === "running" && this.#purpose === "memory_checkpoint") ||
			this.#phase === "closing"
		) {
			this.#queue.push(event);
			return;
		}
		this.#idleToken += 1;
		this.#cancelIdleTimers();
		if (this.#phase === "running" && this.#opened !== undefined) {
			this.#activeEventIds.add(event.id);
			for (const message of this.#contextFor(this.#opened, [event])) {
				this.#opened.session.steer(message);
			}
			this.#opened.session.steer(toEventMessage(event));
			return;
		}
		this.#queue.push(event);
		const immediate = this.#lightweight || this.options.isImmediate(event);
		if (immediate) this.#immediatePending = true;
		if (this.#phase === "idle") this.#beginCollecting(immediate);
		else if (this.#phase === "collecting") {
			if (this.#immediatePending) {
				this.#debounceTimer?.cancel();
				this.#debounceTimer = undefined;
				this.#debounceReady = true;
				this.#tryBeginBatch();
			} else this.#scheduleDebounce();
		}
	}

	#handleTyping(userId: string): void {
		const token = (this.#typingTokens.get(userId) ?? 0) + 1;
		this.#typingTokens.set(userId, token);
		this.#typingTimers.get(userId)?.cancel();
		this.#typingTimers.set(
			userId,
			scheduleTimeout(
				() => this.#post({ kind: "typing_idle", userId, token }),
				this.options.settings().typingIdleMs,
			),
		);
	}

	#scheduleDebounce(): void {
		this.#debounceReady = false;
		const token = ++this.#debounceToken;
		this.#debounceTimer?.cancel();
		this.#debounceTimer = scheduleTimeout(
			() => this.#post({ kind: "debounce", token }),
			this.options.settings().debounceMs,
		);
	}

	#tryBeginBatch(): void {
		if (
			this.#phase !== "collecting" ||
			!this.#debounceReady ||
			(this.#typingTokens.size > 0 && !this.#immediatePending) ||
			this.#queue.length === 0
		) {
			return;
		}
		this.#immediatePending = false;
		const batch = this.#queue.splice(0).toSorted(compareEvents);
		for (const event of batch) this.#activeEventIds.add(event.id);
		if (this.#opened !== undefined) {
			this.#startRun(
				[...this.#contextFor(this.#opened, batch), ...this.#batchMessages(batch)],
				"conversation",
			);
			return;
		}

		const token = ++this.#operationToken;
		this.#enter("opening");
		this.#openingBatch = [...batch];
		const beforeEvent = batch[0];
		if (beforeEvent === undefined) throw new Error("Conversation batch must not be empty");
		void this.#restoreOrOpen(beforeEvent)
			.then(([history, opened]) => {
				const batchIds = new Set(batch.map((event) => event.id));
				this.#post({
					kind: "session_ready",
					token,
					opened,
					history: history.filter((event) => !batchIds.has(event.id)).toSorted(compareEvents),
					batch,
				});
			})
			.catch((error: unknown) =>
				this.#post({ kind: "operation_failed", token, operation: "session/open", error }),
			);
	}

	// 開いている間に届いた入力は queue に積まれ、開き終えた時に渡す。
	#openPrepared(): void {
		const token = ++this.#operationToken;
		this.#enter("opening");
		void this.dependencies
			.openSession({ kind: "conversation", session: this.session }, this.#modelSettings)
			.then((opened) =>
				this.#post({ kind: "session_ready", token, opened, history: [], batch: [] }),
			)
			.catch((error: unknown) =>
				this.#post({ kind: "operation_failed", token, operation: "session/prepare", error }),
			);
	}

	#handlePrepared(opened: OpenedAgentSession): void {
		if (this.#queue.length > 0) {
			this.#beginCollecting(true);
			return;
		}
		if (this.#shutdownRequested || this.#endRequested) {
			this.#closeSession();
			return;
		}
		opened.session.prepare();
		this.#enter("idle");
		this.#resetIdleTimer(new Date(this.dependencies.now().getTime() + this.options.preparedIdleMs));
	}

	async #restoreOrOpen(
		beforeEvent: LunaEvent,
	): Promise<readonly [readonly LunaEvent[], OpenedAgentSession]> {
		const restored = await this.#restorePrevious();
		if (restored !== undefined) return [[], restored];
		return await Promise.all([
			this.dependencies.history
				.fetchBefore(this.session, beforeEvent, this.options.settings().initialHistoryLimit)
				.catch((error: unknown) => {
					this.#logError(error, "history/fetch");
					return [];
				}),
			this.dependencies.openSession(
				{ kind: "conversation", session: this.session },
				this.#modelSettings,
			),
		]);
	}

	async #restorePrevious(): Promise<OpenedAgentSession | undefined> {
		const sessionId = this.#previousSessionId;
		if (sessionId === undefined) return undefined;
		try {
			const restored = await this.dependencies.restoreSession(
				{ kind: "conversation", session: this.session },
				sessionId,
				this.#modelSettings,
			);
			if (restored !== undefined) return restored;
			this.#logger.warn("conversation.session_restore_failed", {
				sessionId,
				reason: "transcript_missing",
			});
		} catch (error: unknown) {
			this.#logger.warn("conversation.session_restore_failed", { sessionId, error });
		}
		return undefined;
	}

	#batchMessages(batch: readonly LunaEvent[]): readonly AgentInputMessage[] {
		const messages = batch.map(toEventMessage);
		if (this.#lightweight) return messages;
		// 更新がなくても、24時間を過ぎた作業が一覧から外れる。渡す本文そのものを比べる。
		const text = JSON.stringify(this.dependencies.workers.recent());
		if (text !== this.#lastWorkerBoard) {
			messages.push({ kind: "worker_board", text });
			this.#lastWorkerBoard = text;
		}
		return messages;
	}

	#startRun(messages: readonly AgentInputMessage[], purpose: ConversationRunPurpose): void {
		const opened = this.#opened;
		if (opened === undefined) throw new Error("Conversation run requires an open session");
		const token = ++this.#operationToken;
		this.#purpose = purpose;
		this.#enter("running");
		this.#logger.info("conversation.run_started", { purpose, sessionId: opened.session.id });
		opened.session.run(messages).then(
			(result) => this.#post({ kind: "run_finished", token, result }),
			(error: unknown) =>
				this.#post({ kind: "operation_failed", token, operation: "session/run", error }),
		);
	}

	#handleRunFinished(result: AgentRunResult): void {
		const opened = this.#opened;
		if (opened !== undefined) void this.#releaseTools(opened.ownerId);
		this.#logger.info(
			"conversation.run_finished",
			{ purpose: this.#purpose, sessionId: opened?.session.id, status: result.status },
			result,
		);
		if (result.status !== "completed") {
			this.#logError(new Error(describeRunFailure(result)), "session/run");
			this.#settleActive(false);
			this.#closeSession();
			return;
		}
		this.#settleActive(true);
		if (this.#purpose === "session_memory") {
			this.#closeSession();
			return;
		}
		const checkpointed = this.#purpose === "memory_checkpoint";
		if (!checkpointed) this.#unsavedConversation = true;
		if (this.#shutdownRequested || this.#endRequested) {
			this.#preserveSessionMemory();
			return;
		}
		if (this.#queue.length > 0) this.#beginCollecting(true);
		else {
			this.#enter("idle");
			// 記憶の保存は会話ではないため、アイドルの期限を延ばさない。
			this.#armIdle(checkpointed ? this.#idleDeadlineAt : undefined);
		}
	}

	get #lightweight(): boolean {
		return this.options.isLightweight(this.session);
	}

	get #savesMemory(): boolean {
		return !this.#lightweight && this.options.settings().sessionMemoryEnabled;
	}

	get #resumable(): boolean {
		return this.options.isResumable(this.session);
	}

	// 実行中でもすぐに閉じ、次の起動で再開する。
	#leaveOpen(): void {
		const closing = this.#phase === "closing";
		const sessionId = closing ? undefined : (this.#opened?.session.id ?? this.#previousSessionId);
		if (sessionId !== undefined || this.#queue.length > 0 || this.#phase === "opening") {
			this.#leftOpen = {
				session: this.session,
				sessionId: sessionId ?? null,
				modelSettings: closing ? null : (this.#modelSettings ?? null),
				knownIds: closing ? [] : [...this.#knownIds],
			};
		}
		if (!closing) this.#closeSession();
	}

	#preserveSessionMemory(): void {
		// 途中の保存の後に会話がなければ、保存するものが残っていない。
		if (this.#opened === undefined || !this.#savesMemory || !this.#unsavedConversation) {
			this.#closeSession();
			return;
		}
		this.#opened.session.stopBackground().catch((error: unknown) => {
			this.#logError(error, "background/stop");
		});
		const date = formatLocalDate(this.dependencies.now());
		const sessionId = this.#opened.session.id;
		this.#startRun(
			[{ kind: "session_end", text: JSON.stringify({ date, sessionId }) }],
			"session_memory",
		);
	}

	#saveMemoryCheckpoint(): void {
		const opened = this.#opened;
		if (opened === undefined) return;
		this.#cancelIdleTimers();
		this.#unsavedConversation = false;
		this.#memorySavedAt = this.dependencies.now();
		const date = formatLocalDate(this.#memorySavedAt);
		this.#startRun(
			[{ kind: "memory_checkpoint", text: JSON.stringify({ date, sessionId: opened.session.id }) }],
			"memory_checkpoint",
		);
	}

	// 入力の前に添える、記憶の変化と話している人のメモ。
	#contextFor(
		opened: OpenedAgentSession,
		events: readonly LunaEvent[],
	): readonly AgentInputMessage[] {
		return [...this.#memoryChanges(opened), ...this.#userNotes(opened, events)];
	}

	#userNotes(
		opened: OpenedAgentSession,
		events: readonly LunaEvent[],
	): readonly AgentInputMessage[] {
		try {
			const speakers = events.flatMap((event) => this.dependencies.speakersOf(event));
			const notes = this.dependencies.memory.notesFor(opened.session.id, speakers);
			return notes.length === 0 ? [] : [{ kind: "user_notes", text: JSON.stringify({ notes }) }];
		} catch (error: unknown) {
			this.#logError(error, "memory/read_notes");
			return [];
		}
	}

	#memoryChanges(opened: OpenedAgentSession): readonly AgentInputMessage[] {
		if (this.#lightweight) return [];
		try {
			const files = this.dependencies.memory.changesFor(opened.session.id);
			return files.length === 0
				? []
				: [{ kind: "memory_changed", text: JSON.stringify({ files }) }];
		} catch (error: unknown) {
			this.#logError(error, "memory/read");
			return [];
		}
	}

	// バックグラウンド実行が残っている間はアイドル時間を数えず、完了通知を待って同じセッションで続ける。
	#armIdle(deadline?: Date): void {
		const session = this.#opened?.session;
		if (session === undefined || !session.hasBackground()) {
			this.#resetIdleTimer(deadline);
			return;
		}
		const token = ++this.#idleToken;
		this.#cancelIdleTimers();
		void session.waitForBackground().then((arrived) => {
			this.#post({ kind: "background", token, arrived });
		});
	}

	#resetIdleTimer(deadline?: Date): void {
		if (this.#shutdownRequested) return;
		const token = ++this.#idleToken;
		this.#cancelIdleTimers();
		const now = this.dependencies.now().getTime();
		this.#idleDeadlineAt = deadline ?? new Date(now + this.options.settings().sessionIdleMs);
		const idleMs = Math.max(0, this.#idleDeadlineAt.getTime() - now);
		this.#idleTimer = scheduleTimeout(() => this.#post({ kind: "idle", token }), idleMs);
		this.#armMemoryCheckpoint(token, now, idleMs);
	}

	#armMemoryCheckpoint(token: number, now: number, idleMs: number): void {
		if (!this.#savesMemory || !this.#unsavedConversation || this.#memorySavedAt === undefined) {
			return;
		}
		const checkpointMs = Math.max(
			this.options.memoryCheckpointIdleMs,
			this.#memorySavedAt.getTime() + this.options.memoryCheckpointIntervalMs - now,
		);
		// アイドルの期限までに間に合わなければ、閉じる時の保存に任せる。
		if (checkpointMs >= idleMs) return;
		this.#checkpointTimer = scheduleTimeout(
			() => this.#post({ kind: "memory_checkpoint", token }),
			checkpointMs,
		);
	}

	#cancelIdleTimers(): void {
		this.#idleTimer?.cancel();
		this.#checkpointTimer?.cancel();
		this.#idleTimer = undefined;
		this.#checkpointTimer = undefined;
	}

	#beginCollecting(immediate: boolean): void {
		this.#enter("collecting");
		this.#debounceReady = immediate;
		if (immediate) this.#tryBeginBatch();
		else this.#scheduleDebounce();
	}

	#closeSession(): void {
		this.#settleActive(false);
		const opened = this.#opened;
		if (opened === undefined) {
			this.#resetSession();
			this.#continueOrClose();
			return;
		}
		const token = ++this.#operationToken;
		this.#enter("closing");
		this.dependencies.memory.forget(opened.session.id);
		void (async () => {
			await this.#releaseTools(opened.ownerId);
			await opened.session.close().catch((error: unknown) => {
				this.#logError(error, "session/close");
			});
		})().then(() => this.#post({ kind: "close_finished", token }));
	}

	#closeStale(opened: OpenedAgentSession): void {
		this.dependencies.memory.forget(opened.session.id);
		void (async () => {
			await this.#releaseTools(opened.ownerId);
			await opened.session.close();
		})().catch((error: unknown) => {
			this.#logError(error, "session/close");
		});
	}

	#resetSession(): void {
		// 閉じる間に届いた入力は次に開くセッションへ渡るため、そのIDだけを引き継ぐ。
		this.#knownIds = new Set(this.#queue.map((event) => event.id));
		this.#opened = undefined;
		this.#lastWorkerBoard = undefined;
		this.#previousSessionId = undefined;
		this.#purpose = undefined;
		this.#modelSettings = undefined;
		this.#memorySavedAt = undefined;
		this.#unsavedConversation = false;
		this.#endRequested = false;
		this.#endPending = false;
	}

	#continueOrClose(): void {
		const stopping = this.#shutdownRequested && this.#resumable;
		if (this.#queue.length > 0 && !stopping) this.#beginCollecting(true);
		else this.#finishClose();
	}

	#logError(error: unknown, operation: string): void {
		this.#logger.error("conversation.operation_failed", { error, operation });
	}

	#enter(phase: ConversationPhase): void {
		this.#phase = phase;
		this.#phaseSince = this.dependencies.now();
	}

	#matches(token: number, phase: ConversationPhase): boolean {
		return token === this.#operationToken && this.#phase === phase;
	}

	#finishClose(): void {
		if (this.#phase === "closed") return;
		this.#settleActive(false);
		this.#enter("closed");
		this.#clearTimers();
		this.onClosed();
		for (const resolve of this.#shutdownWaiters.splice(0)) resolve();
	}

	#clearTimers(): void {
		this.#clearTypingTimers();
		this.#debounceTimer?.cancel();
		this.#debounceTimer = undefined;
		this.#cancelIdleTimers();
	}

	#clearTypingTimers(): void {
		for (const timer of this.#typingTimers.values()) timer.cancel();
		this.#typingTimers.clear();
		this.#typingTokens.clear();
	}

	async #releaseTools(ownerId: string): Promise<void> {
		try {
			await this.dependencies.releaseTools(ownerId);
		} catch (error: unknown) {
			this.#logError(error, "tools/release");
		}
	}

	#settleActive(succeeded: boolean): void {
		if (this.#activeEventIds.size === 0) return;
		const eventIds = [...this.#activeEventIds];
		this.#activeEventIds.clear();
		this.dependencies.onBatchSettled(eventIds, succeeded);
	}
}

function compareEvents(left: LunaEvent, right: LunaEvent): number {
	const timestamp = Date.parse(left.occurredAt) - Date.parse(right.occurredAt);
	if (timestamp !== 0) return timestamp;
	return left.id.localeCompare(right.id);
}

function scheduleTimeout(callback: () => void, milliseconds: number): ScheduledTimeout {
	const timer = setTimeout(callback, milliseconds);
	return { cancel: () => clearTimeout(timer) };
}
