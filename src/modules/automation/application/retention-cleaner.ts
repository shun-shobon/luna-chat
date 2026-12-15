import { ActiveExecutionSet } from "../../../shared/active-execution-set";
import type { LoggerPort } from "../../observability/ports/logger-port";
import type { AutomationClockPort, AutomationTimerHandle } from "../ports/automation-clock-port";
import type { RetentionPrunerPort } from "../ports/retention-pruner-port";

type RetentionSettings = Readonly<{
	cleanupIntervalMs: number;
	enabled: boolean;
	retentionMs: number;
}>;

// 保持期間を過ぎたものを、起動時と一定間隔ごとに消す。会話記録とワークスペースのゴミ箱で使う。
export class RetentionCleaner {
	readonly #clock: AutomationClockPort;
	readonly #executions = new ActiveExecutionSet();
	readonly #failureEvent: string;
	readonly #logger: LoggerPort;
	readonly #pruner: RetentionPrunerPort;

	#accepting = false;
	#pruning = false;
	#settings: RetentionSettings;
	#timer: AutomationTimerHandle | undefined;

	constructor(
		input: RetentionSettings & {
			clock: AutomationClockPort;
			failureEvent: string;
			logger: LoggerPort;
			pruner: RetentionPrunerPort;
		},
	) {
		this.#clock = input.clock;
		this.#failureEvent = input.failureEvent;
		this.#logger = input.logger;
		this.#pruner = input.pruner;
		this.#settings = {
			cleanupIntervalMs: input.cleanupIntervalMs,
			enabled: input.enabled,
			retentionMs: input.retentionMs,
		};
	}

	start(): void {
		this.#accepting = true;
		if (this.#settings.enabled) this.#runTracked();
	}

	stopIntake(): void {
		this.#accepting = false;
		this.#cancelTimer();
	}

	async drain(): Promise<void> {
		await this.#executions.drain();
	}

	reconfigure(settings: RetentionSettings): void {
		const previous = this.#settings;
		this.#settings = settings;
		// 掃除の最中なら、終わった時に新しい設定で次回を予約する。
		if (!this.#accepting || this.#pruning) return;
		if (!settings.enabled) {
			this.#cancelTimer();
			return;
		}
		if (!previous.enabled) {
			this.#runTracked();
			return;
		}
		if (settings.cleanupIntervalMs !== previous.cleanupIntervalMs) {
			this.#cancelTimer();
			this.#scheduleNext();
		}
	}

	#cancelTimer(): void {
		this.#timer?.cancel();
		this.#timer = undefined;
	}

	#scheduleNext(): void {
		if (!this.#accepting || !this.#settings.enabled) return;
		this.#timer = this.#clock.setTimer(this.#settings.cleanupIntervalMs, () => {
			this.#timer = undefined;
			this.#runTracked();
		});
	}

	#runTracked(): void {
		this.#pruning = true;
		const cleanup = this.#pruner
			.prune(this.#clock.now(), this.#settings.retentionMs)
			.catch((error: unknown) => {
				this.#logger.error(this.#failureEvent, { error });
			})
			.finally(() => {
				this.#pruning = false;
				this.#scheduleNext();
			});
		this.#executions.track(cleanup);
	}
}
