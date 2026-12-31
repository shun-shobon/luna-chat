import { isDeepStrictEqual } from "node:util";

import { ActiveExecutionSet } from "../../../shared/active-execution-set";
import { SerialQueue } from "../../../shared/serial-queue";
import type { AcceptedConversationEvent } from "../../conversation/domain/conversation-session";
import type { LunaEvent } from "../../event/domain/luna-event";
import type { EventExecutionPort } from "../../event/ports/event-execution-port";
import type { SessionAddress } from "../../messaging/domain/session-address";
import type { LoggerPort } from "../../observability/ports/logger-port";
import {
	createTriggerState,
	findTriggerProblem,
	isCoolingDown,
	isExpired,
	matchesTrigger,
	subjectOf,
} from "../domain/trigger";
import type { Trigger, TriggerSnapshot, TriggerState } from "../domain/trigger";
import type { TriggerEvent, TriggerEventType } from "../domain/trigger-event";
import type { TriggerEventPort } from "../ports/trigger-event-port";
import type { TriggerDefinitionPort, TriggerStatePort } from "../ports/trigger-storage-port";

const TRIGGER_FIRED_EVENT_TYPE = "luna.trigger.fired.v1";
const TRIGGER_EVENT_SOURCE = "luna/trigger";
// setTimeout が扱える上限（約24.8日）を超えないよう、遠い期限は途中で数え直す。
const MAX_TIMER_DELAY_MS = 20 * 24 * 60 * 60 * 1000;

type Timer = Readonly<{ cancel(): void }>;

type TriggerServiceDependencies = Readonly<{
	clock: Readonly<{ now(): Date; setTimer(delayMs: number, callback: () => void): Timer }>;
	conversation: Readonly<{ accept(input: AcceptedConversationEvent): boolean }>;
	createId: () => string;
	definitions: TriggerDefinitionPort;
	eventTypes: () => readonly TriggerEventType[];
	executor: EventExecutionPort;
	logger: LoggerPort;
	reloadDebounceMs: number;
	sessions: Readonly<{ deliverEvent(to: SessionAddress, event: LunaEvent): Promise<void> }>;
	states: TriggerStatePort;
	watcher: Readonly<{
		start(input: { onChange: () => void; onError: (error: unknown) => void }): Promise<void>;
		close(): Promise<void>;
	}>;
}>;

type Registered = { trigger: Trigger; state: TriggerState; problem: string | null };

type Reservation = Readonly<{ trigger: Trigger; previousFiredAt: string | null }>;

export class TriggerService implements TriggerEventPort {
	readonly #deliveries = new ActiveExecutionSet();
	readonly #executions = new ActiveExecutionSet();
	readonly #reloads = new SerialQueue();
	readonly #writes = new SerialQueue();
	#accepting = false;
	#error: string | null = null;
	#expiryTimer: Timer | undefined;
	#loadedAt: string | null = null;
	#registered: Registered[] = [];
	#reloadTimer: Timer | undefined;
	// triggers.toml が不正な間も失わないよう、読み込めた trigger とは別に持つ。
	#states = new Map<string, TriggerState>();

	constructor(private readonly dependencies: TriggerServiceDependencies) {}

	async start(): Promise<void> {
		const { logger, states, watcher } = this.dependencies;
		try {
			const saved = await states.load();
			this.#states = new Map(saved?.map((state) => [state.id, state]));
		} catch (error: unknown) {
			logger.error("trigger.state_invalid", { error });
		}
		this.#accepting = true;
		await this.reload();
		await watcher.start({
			onChange: () => this.#scheduleReload(),
			onError: (error) => logger.error("trigger.watcher_failed", { error }),
		});
	}

	stopIntake(): void {
		this.#accepting = false;
		this.#reloadTimer?.cancel();
		this.#expiryTimer?.cancel();
	}

	// 届け先が受け付けるまでを待つ。new で始めた実行の終わりは待たない。
	async settleDeliveries(): Promise<void> {
		await this.#deliveries.drain();
	}

	async drain(): Promise<void> {
		this.stopIntake();
		await this.dependencies.watcher.close();
		await this.#deliveries.drain();
		await this.#executions.drain();
		await this.#writes.run(() => undefined);
	}

	reload(): Promise<void> {
		return this.#reloads.run(async () => {
			if (!this.#accepting) return;
			try {
				this.#apply(await this.dependencies.definitions.read());
				this.#error = null;
			} catch (error: unknown) {
				this.#error = error instanceof Error ? error.message : String(error);
				this.dependencies.logger.error("trigger.config_invalid", { error: this.#error });
			}
			this.#loadedAt = this.#now().toISOString();
			this.#expire();
			this.#save();
		});
	}

	publish(event: TriggerEvent): void {
		if (!this.#accepting) return;
		const now = this.#now();
		const matched = this.#registered.filter(
			({ trigger, state, problem }) =>
				problem == null && matchesTrigger({ trigger, state, event, now }),
		);
		if (matched.length === 0) return;

		const groups = new Map<string, Registered[]>();
		for (const registered of matched) {
			const key = JSON.stringify(registered.trigger.to ?? "receiver");
			groups.set(key, [...(groups.get(key) ?? []), registered]);
		}
		for (const group of groups.values()) this.#fire(group, event, now);
		this.#save();
	}

	snapshot(): TriggerSnapshot {
		return {
			loadedAt: this.#loadedAt,
			error: this.#error,
			triggers: this.#registered.map(({ trigger, state, problem }) => ({
				id: trigger.id,
				on: trigger.on,
				memo: trigger.memo,
				expiresAt: trigger.expiresAt,
				status: state.status,
				problem,
				fires: state.fires,
				lastFiredAt: state.lastFiredAt,
				definition: trigger.definition,
			})),
		};
	}

	#apply(triggers: readonly Trigger[]): void {
		const now = this.#now();
		const eventTypes = this.dependencies.eventTypes();
		const knownProblems = new Map(
			this.#registered.map(({ trigger, problem }) => [trigger.id, problem]),
		);
		this.#registered = triggers.map((trigger) => {
			const known = this.#states.get(trigger.id);
			const state =
				known !== undefined && isDeepStrictEqual(known.definition, trigger.definition)
					? withoutCooledDown(trigger, known, now)
					: createTriggerState(trigger);
			const problem = findTriggerProblem(trigger, eventTypes);
			if (problem != null && problem !== knownProblems.get(trigger.id)) {
				this.dependencies.logger.warn("trigger.unavailable", { id: trigger.id, problem });
			}
			return { trigger, state, problem };
		});
		this.#states = new Map(this.#registered.map(({ state }) => [state.id, state]));
	}

	// 届け先の解決を待つ間に次のイベントが来ても once が2回発火しないよう、渡す前に進めておき、渡せなければ戻す。
	#fire(group: readonly Registered[], event: TriggerEvent, now: Date): void {
		const firedAt = now.toISOString();
		const reservations = group.map((registered): Reservation => {
			const { trigger, state } = registered;
			this.#setState(registered, {
				...state,
				status: trigger.once ? "done" : state.status,
				fires: state.fires + 1,
				lastFiredAt: firedAt,
				lastFiredBySubject: { ...state.lastFiredBySubject, [subjectOf(event)]: firedAt },
			});
			return { trigger, previousFiredAt: state.lastFiredAt };
		});
		const ids = group.map(({ trigger }) => trigger.id);
		const fired = this.#firedEvent({
			reason: "fired",
			ids,
			triggers: group.map(({ trigger }) => describe(trigger, trigger.memo)),
			event: event.event,
			// 同じバッチの中で、きっかけのメッセージより後に並べる。Discordとの時計のずれで前になるのを防ぐ。
			occurredAt: new Date(Math.max(now.getTime(), Date.parse(event.event.occurredAt) + 1)),
		});
		this.#track(ids, async () => {
			try {
				await this.#deliver(group[0]?.trigger.to, fired, event);
			} catch (error: unknown) {
				for (const { trigger, previousFiredAt } of reservations) {
					this.#release(trigger, { subject: subjectOf(event), firedAt, previousFiredAt });
				}
				this.#save();
				throw error;
			}
			this.dependencies.logger.info("trigger.fired", { ids, eventId: event.event.id }, fired);
		});
	}

	#release(
		trigger: Trigger,
		fire: Readonly<{ subject: string; firedAt: string; previousFiredAt: string | null }>,
	): void {
		// 配送を待つ間に読み直されていれば、同じ内容の今の trigger を戻す。
		const registered = this.#registered.find((candidate) =>
			isDeepStrictEqual(candidate.trigger.definition, trigger.definition),
		);
		if (registered === undefined) return;
		const { state } = registered;
		const lastFiredBySubject = { ...state.lastFiredBySubject };
		if (lastFiredBySubject[fire.subject] === fire.firedAt) delete lastFiredBySubject[fire.subject];
		this.#setState(registered, {
			...state,
			status: trigger.once ? "waiting" : state.status,
			fires: state.fires - 1,
			lastFiredAt: state.lastFiredAt === fire.firedAt ? fire.previousFiredAt : state.lastFiredAt,
			lastFiredBySubject,
		});
	}

	#expire(): void {
		this.#expiryTimer?.cancel();
		this.#expiryTimer = undefined;
		const now = this.#now();
		for (const registered of this.#registered) {
			const { trigger, state } = registered;
			if (state.status !== "waiting" || !isExpired(trigger, now)) continue;
			this.#setState(registered, { ...state, status: "expired" });
			if (state.fires === 0 && trigger.onExpire != null && trigger.to !== undefined) {
				const { to } = trigger;
				const expired = this.#firedEvent({
					reason: "expired",
					ids: [trigger.id],
					triggers: [describe(trigger, trigger.onExpire)],
					event: null,
					occurredAt: now,
				});
				this.#track([trigger.id], async () => await this.#deliver(to, expired, undefined));
			}
		}

		const next = Math.min(
			...this.#registered.flatMap(({ trigger, state }) =>
				state.status === "waiting" && trigger.expiresAt != null
					? [Date.parse(trigger.expiresAt)]
					: [],
			),
		);
		if (!Number.isFinite(next)) return;
		this.#expiryTimer = this.dependencies.clock.setTimer(
			Math.min(next - now.getTime(), MAX_TIMER_DELAY_MS),
			() => {
				if (!this.#accepting) return;
				this.#expire();
				this.#save();
			},
		);
	}

	async #deliver(
		to: Trigger["to"],
		event: LunaEvent,
		source: TriggerEvent | undefined,
	): Promise<void> {
		if (to === undefined) {
			const session = source?.receiver;
			if (session === undefined || !this.dependencies.conversation.accept({ session, event })) {
				throw new Error("Conversation intake is stopped");
			}
			return;
		}
		if (to.kind === "new") {
			// 実行を始めた時点で渡せたとみなす。実行の失敗は EventExecutor が記録する。
			this.#executions.track(this.dependencies.executor.execute(event).then(() => undefined));
			return;
		}
		await this.dependencies.sessions.deliverEvent(to, event);
	}

	#track(ids: readonly string[], deliver: () => Promise<void>): void {
		this.#deliveries.track(
			deliver().catch((error: unknown) => {
				this.dependencies.logger.warn("trigger.delivery_failed", { error, ids });
			}),
		);
	}

	#firedEvent(
		input: Readonly<{
			reason: "fired" | "expired";
			ids: readonly string[];
			triggers: ReturnType<typeof describe>[];
			event: LunaEvent | null;
			occurredAt: Date;
		}>,
	): LunaEvent {
		return {
			id: this.dependencies.createId(),
			type: TRIGGER_FIRED_EVENT_TYPE,
			source: TRIGGER_EVENT_SOURCE,
			subject: input.ids.join(", "),
			occurredAt: input.occurredAt.toISOString(),
			data: {
				reason: input.reason,
				triggers: input.triggers,
				event: input.event == null ? null : { ...input.event },
			},
		};
	}

	#setState(registered: Registered, state: TriggerState): void {
		registered.state = state;
		this.#states.set(state.id, state);
	}

	#save(): void {
		void this.#writes
			.run(async () => {
				const problems = new Map(
					this.#registered.map(({ trigger, problem }) => [trigger.id, problem]),
				);
				await this.dependencies.states.save({
					loadedAt: this.#loadedAt,
					error: this.#error,
					triggers: [...this.#states.values()].map((state) =>
						Object.assign({ problem: problems.get(state.id) ?? null }, state),
					),
				});
			})
			.catch((error: unknown) => {
				this.dependencies.logger.error("trigger.state_save_failed", { error });
			});
	}

	#scheduleReload(): void {
		if (!this.#accepting) return;
		this.#reloadTimer?.cancel();
		this.#reloadTimer = this.dependencies.clock.setTimer(this.dependencies.reloadDebounceMs, () => {
			this.#reloadTimer = undefined;
			void this.reload();
		});
	}

	#now(): Date {
		return this.dependencies.clock.now();
	}
}

function describe(trigger: Trigger, memo: string) {
	return { id: trigger.id, memo, once: trigger.once, expiresAt: trigger.expiresAt };
}

function withoutCooledDown(trigger: Trigger, state: TriggerState, now: Date): TriggerState {
	return {
		...state,
		lastFiredBySubject: Object.fromEntries(
			Object.entries(state.lastFiredBySubject).filter(([, firedAt]) =>
				isCoolingDown(trigger, firedAt, now),
			),
		),
	};
}
