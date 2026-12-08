import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import type { ModelSelection } from "../modules/agent/ports/outbound/agent-session-port";
import { ConversationCoordinator } from "../modules/conversation/application/conversation-coordinator";
import type {
	AcceptedConversationEvent,
	ConversationSession,
} from "../modules/conversation/domain/conversation-session";
import type { ConversationStatus } from "../modules/conversation/domain/conversation-status";
import type { ConversationHistoryPort } from "../modules/conversation/ports/conversation-history-port";
import type { ConversationIntentPort } from "../modules/conversation/ports/conversation-intent-port";
import type { ConversationTaskBoardPort } from "../modules/conversation/ports/conversation-task-board-port";
import { EventExecutor } from "../modules/event/application/event-executor";
import type { LunaEvent } from "../modules/event/domain/luna-event";
import type {
	EventExecutionHooks,
	EventExecutionResult,
	EventExecutionStatus,
} from "../modules/event/ports/event-execution-port";
import type { EventTaskBoardPort } from "../modules/event/ports/event-task-board-port";

// 会話とイベントの実行が見るタスクの一覧。タスクのプラグインが登録する。
export type TaskBoardView = ConversationTaskBoardPort & EventTaskBoardPort;

// 会話の調停とイベントの実行。セッションの source ごとの履歴、集約を待たない入力、タスクの一覧、
// 話題の予定の照合は、それを持つプラグインが登録する。登録がなければ、それぞれ無いものとして扱う。
export class ConversationService extends Service {
	static readonly inject = ["log", "agent", "tools", "workspace", "lifecycle"];

	private readonly coordinator: ConversationCoordinator;
	private readonly executor: EventExecutor;
	private readonly histories = new Map<string, ConversationHistoryPort>();
	private readonly immediateTypes = new Set<string>();
	private readonly registered: {
		taskBoard: TaskBoardView | undefined;
		intents: ConversationIntentPort | undefined;
	} = { taskBoard: undefined, intents: undefined };

	constructor(ctx: Context) {
		super(ctx, "conversation");

		const { workspace, tools } = ctx;
		const logger = ctx.log.logger;
		const { openSession } = ctx.agent;
		const releaseTools = async (ownerId: string): Promise<void> => await tools.release(ownerId);
		const registered = this.registered;
		const histories = this.histories;
		const immediateTypes = this.immediateTypes;

		this.coordinator = new ConversationCoordinator(
			{
				intents: { match: (events) => registered.intents?.match(events) ?? [] },
				history: {
					fetchBefore: async (session, beforeEvent, limit) =>
						(await histories.get(session.source)?.fetchBefore(session, beforeEvent, limit)) ?? [],
				},
				logger,
				now: () => new Date(),
				onBatchSettled: (eventIds, succeeded) => {
					ctx.emit("conversation/batch-settled", eventIds, succeeded);
				},
				openSession,
				releaseTools,
				tasks: { listFor: (session) => registered.taskBoard?.listFor(session) ?? [] },
			},
			{
				debounceMs: workspace.config.discord.debounceMs,
				isImmediate: (event) => immediateTypes.has(event.type),
				initialHistoryLimit: workspace.config.discord.initialHistoryLimit,
				sessionMemoryEnabled: workspace.config.memory.enabled,
				sessionIdleMs: workspace.config.discord.sessionIdleMs,
				typingIdleMs: workspace.config.discord.typingIdleMs,
			},
		);
		this.executor = new EventExecutor({
			logger,
			now: () => new Date(),
			openSession,
			releaseTools,
			tasks: { listAll: () => registered.taskBoard?.listAll() ?? [] },
		});

		const coordinator = this.coordinator;
		const executor = this.executor;
		ctx.lifecycle.register({
			stopIntake: async () => {
				coordinator.stopIntake();
				await executor.stopActivities();
			},
			drain: async () => await coordinator.drain(),
		});
	}

	accept(input: AcceptedConversationEvent): boolean {
		return this.coordinator.accept(input);
	}

	acceptFollowUp(input: AcceptedConversationEvent, targetId: string): void {
		this.coordinator.acceptFollowUp(input, targetId);
	}

	remember(sessionKey: string, id: string): void {
		this.coordinator.remember(sessionKey, id);
	}

	configure(session: ConversationSession, settings: ModelSelection): boolean {
		return this.coordinator.configure(session, settings);
	}

	endSession(sessionKey: string): boolean {
		return this.coordinator.endSession(sessionKey);
	}

	typing(session: ConversationSession, participantId: string): void {
		this.coordinator.typing(session, participantId);
	}

	hasSession(sessionKey: string): boolean {
		return this.coordinator.hasSession(sessionKey);
	}

	async execute(event: LunaEvent, hooks?: EventExecutionHooks): Promise<EventExecutionResult> {
		return await this.executor.execute(event, hooks);
	}

	snapshot(): readonly ConversationStatus[] {
		return this.coordinator.snapshot();
	}

	eventsSnapshot(): readonly EventExecutionStatus[] {
		return this.executor.snapshot();
	}

	// 以下の登録は this.ctx が呼び出し元のプラグインの ctx に解決されるため、そのプラグインを外すと消える。
	history(source: string, port: ConversationHistoryPort): () => Promise<void> {
		return this.ctx.effect(() => {
			if (this.histories.has(source)) throw new Error(`Duplicate conversation history: ${source}`);
			this.histories.set(source, port);
			return () => {
				this.histories.delete(source);
			};
		}, "ctx.conversation.history()");
	}

	immediate(eventType: string): () => Promise<void> {
		return this.ctx.effect(() => {
			if (this.immediateTypes.has(eventType)) {
				throw new Error(`Duplicate immediate event type: ${eventType}`);
			}
			this.immediateTypes.add(eventType);
			return () => {
				this.immediateTypes.delete(eventType);
			};
		}, "ctx.conversation.immediate()");
	}

	taskBoard(port: TaskBoardView): () => Promise<void> {
		return this.ctx.effect(() => {
			if (this.registered.taskBoard !== undefined)
				throw new Error("Task board is already registered");
			this.registered.taskBoard = port;
			return () => {
				this.registered.taskBoard = undefined;
			};
		}, "ctx.conversation.taskBoard()");
	}

	intents(port: ConversationIntentPort): () => Promise<void> {
		return this.ctx.effect(() => {
			if (this.registered.intents !== undefined) throw new Error("Intents are already registered");
			this.registered.intents = port;
			return () => {
				this.registered.intents = undefined;
			};
		}, "ctx.conversation.intents()");
	}
}
