import { randomUUID } from "node:crypto";

import { ActiveExecutionSet } from "../../../shared/active-execution-set";
import type { EventExecutionPort } from "../../event/ports/event-execution-port";
import type { LoggerPort } from "../../observability/ports/logger-port";
import type { AutomationClockPort, AutomationTimerHandle } from "../ports/automation-clock-port";
import type { HeartbeatStatus } from "../ports/automation-status";
import type { AutomationWorkspacePort } from "../ports/automation-workspace-port";

export class HeartbeatController {
	readonly #clock: AutomationClockPort;
	readonly #executions: ActiveExecutionSet;
	readonly #createEventId: () => string;
	readonly #executor: EventExecutionPort;
	readonly #logger: LoggerPort;
	readonly #nextDelayMs: () => number;
	readonly #workspace: AutomationWorkspacePort;

	#accepting = false;
	#enabled: boolean;
	#running = false;
	#nextFireAt: Date | undefined;
	#timer: AutomationTimerHandle | undefined;

	constructor(input: {
		clock: AutomationClockPort;
		createEventId?: (() => string) | undefined;
		enabled: boolean;
		executions?: ActiveExecutionSet;
		executor: EventExecutionPort;
		logger: LoggerPort;
		nextDelayMs: () => number;
		workspace: AutomationWorkspacePort;
	}) {
		this.#clock = input.clock;
		this.#createEventId = input.createEventId ?? randomUUID;
		this.#enabled = input.enabled;
		this.#executions = input.executions ?? new ActiveExecutionSet();
		this.#executor = input.executor;
		this.#logger = input.logger;
		this.#nextDelayMs = input.nextDelayMs;
		this.#workspace = input.workspace;
	}

	start(): void {
		this.#accepting = true;
		this.#scheduleNext();
	}

	stopIntake(): void {
		this.#accepting = false;
		this.#cancelTimer();
	}

	setEnabled(enabled: boolean): void {
		if (enabled === this.#enabled) return;
		this.#enabled = enabled;
		if (!enabled) this.#cancelTimer();
		// 実行中なら、終わった時に次回を予約する。
		else if (!this.#running) this.#scheduleNext();
	}

	snapshot(): HeartbeatStatus {
		return { enabled: this.#enabled, nextFireAt: this.#nextFireAt?.toISOString() ?? null };
	}

	async drain(): Promise<void> {
		await this.#executions.drain();
	}

	#cancelTimer(): void {
		this.#timer?.cancel();
		this.#timer = undefined;
		this.#nextFireAt = undefined;
	}

	#scheduleNext(): void {
		if (!this.#accepting || !this.#enabled) {
			return;
		}

		const delayMs = this.#nextDelayMs();
		this.#nextFireAt = new Date(this.#clock.now().getTime() + delayMs);
		this.#timer = this.#clock.setTimer(delayMs, () => {
			this.#timer = undefined;
			this.#nextFireAt = undefined;
			this.#running = true;
			const execution = this.#runOnce().finally(() => {
				this.#running = false;
				this.#scheduleNext();
			});
			this.#executions.track(execution);
		});
	}

	async #runOnce(): Promise<void> {
		let context: Readonly<{ checklist: string; agenda: string }>;
		try {
			context = await this.#workspace.readHeartbeatContext();
		} catch (error: unknown) {
			this.#logger.error("automation.heartbeat.context_read_failed", { error });
			return;
		}

		await this.#executor.execute({
			id: this.#createEventId(),
			type: "system.heartbeat.fired.v1",
			source: "system/heartbeat",
			occurredAt: this.#clock.now().toISOString(),
			data: { checklist: context.checklist, agenda: context.agenda },
		});
	}
}
