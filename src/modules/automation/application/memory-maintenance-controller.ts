import { randomUUID } from "node:crypto";

import { ActiveExecutionSet } from "../../../shared/active-execution-set";
import { formatLocalDate } from "../../../shared/local-date";
import type { EventExecutionPort } from "../../event/ports/event-execution-port";
import type { AutomationClockPort } from "../ports/automation-clock-port";
import type {
	AutomationScheduleTimerPort,
	ScheduledAutomationJob,
} from "../ports/automation-schedule-port";
import type { MemoryMaintenanceStatus } from "../ports/automation-status";

export class MemoryMaintenanceController {
	readonly #clock: AutomationClockPort;
	readonly #createEventId: () => string;
	readonly #executions: ActiveExecutionSet;
	readonly #executor: EventExecutionPort;
	readonly #scheduleTimer: AutomationScheduleTimerPort;

	#accepting = false;
	#cron: string;
	#enabled: boolean;
	#timer: ScheduledAutomationJob | undefined;

	constructor(input: {
		clock: AutomationClockPort;
		createEventId?: (() => string) | undefined;
		cron: string;
		enabled: boolean;
		executions?: ActiveExecutionSet;
		executor: EventExecutionPort;
		scheduleTimer: AutomationScheduleTimerPort;
	}) {
		this.#clock = input.clock;
		this.#createEventId = input.createEventId ?? randomUUID;
		this.#cron = input.cron;
		this.#enabled = input.enabled;
		this.#executions = input.executions ?? new ActiveExecutionSet();
		this.#executor = input.executor;
		this.#scheduleTimer = input.scheduleTimer;
	}

	start(): void {
		this.#accepting = true;
		this.#schedule();
	}

	stopIntake(): void {
		this.#accepting = false;
		this.#timer?.stop();
		this.#timer = undefined;
	}

	// 実行中の整理は止めず、次回からの予約だけを変える。
	reconfigure(settings: Readonly<{ cron: string; enabled: boolean }>): void {
		if (settings.cron === this.#cron && settings.enabled === this.#enabled) return;
		this.#cron = settings.cron;
		this.#enabled = settings.enabled;
		this.#timer?.stop();
		this.#timer = undefined;
		this.#schedule();
	}

	snapshot(): MemoryMaintenanceStatus {
		return {
			cron: this.#cron,
			enabled: this.#enabled,
			nextFireAt: this.#timer?.nextRunAt()?.toISOString() ?? null,
		};
	}

	async drain(): Promise<void> {
		await this.#executions.drain();
	}

	#schedule(): void {
		if (!this.#accepting || !this.#enabled) return;
		this.#timer = this.#scheduleTimer.schedule(this.#cron, async () => {
			if (!this.#accepting) {
				return;
			}
			const now = this.#clock.now();
			const execution = this.#executor
				.execute({
					id: this.#createEventId(),
					type: "system.memory_maintenance.fired.v1",
					source: "system/memory-maintenance",
					occurredAt: now.toISOString(),
					data: { date: formatLocalDate(now) },
				})
				.then(() => undefined);
			this.#executions.track(execution);
			await execution;
		});
	}
}
