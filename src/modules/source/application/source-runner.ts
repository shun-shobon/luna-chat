import { retryDelaySeconds } from "../domain/source";
import type { SourceDefinition, SourceExit, SourceRunStatus } from "../domain/source";
import type { SourceOutput, SourceProcess, SourceProcessPort } from "../ports/source-process-port";

const STEADY_RUN_MS = 10 * 60_000;
const FAILURES_TO_REPORT = 5;

type Timer = Readonly<{ cancel(): void }>;

export type SourceClock = Readonly<{
	now(): Date;
	setTimer(delayMs: number, callback: () => void): Timer;
}>;

type SourceRunnerDependencies = Readonly<{
	clock: SourceClock;
	output: SourceOutput;
	process: SourceProcessPort;
	onChange(): void;
	onFailure(reason: string, consecutiveFailures: number): void;
	// 失敗が続いて、動いていないとみなした時に1度だけ呼ぶ。
	onKeepsFailing(reason: string): void;
}>;

// 1つの source を、止められるまで実行し直し続ける。
export class SourceRunner {
	#process: SourceProcess | undefined;
	#running: Promise<void> | undefined;
	#nextRun: Timer | undefined;
	#stopped = false;
	#status: SourceRunStatus = {
		status: "waiting",
		pid: null,
		startedAt: null,
		nextRunAt: null,
		consecutiveFailures: 0,
		lastFailure: null,
	};

	constructor(
		readonly definition: SourceDefinition,
		private readonly dependencies: SourceRunnerDependencies,
	) {}

	get status(): SourceRunStatus {
		return this.#status;
	}

	start(): void {
		this.#running = this.#run();
	}

	async stop(): Promise<void> {
		this.#stopped = true;
		this.#nextRun?.cancel();
		this.#process?.stop();
		await this.#running;
		this.#update({ nextRunAt: null });
	}

	async #run(): Promise<void> {
		const { clock, output, process } = this.dependencies;
		const running = process.start(this.definition.command, output);
		this.#process = running;
		this.#update({
			status: "running",
			pid: running.pid,
			startedAt: clock.now().toISOString(),
			nextRunAt: null,
		});
		const steady = clock.setTimer(STEADY_RUN_MS, () => this.#update({ consecutiveFailures: 0 }));
		const exit = await running.exited;
		steady.cancel();
		this.#process = undefined;
		this.#update({ status: "waiting", pid: null });
		if (!this.#stopped) this.#scheduleNext(exit);
	}

	#scheduleNext(exit: SourceExit): void {
		const { clock } = this.dependencies;
		const delaySeconds = this.#recordExit(exit);
		const delayMs = delaySeconds * 1000;
		this.#update({ nextRunAt: new Date(clock.now().getTime() + delayMs).toISOString() });
		this.#nextRun = clock.setTimer(delayMs, () => this.start());
	}

	// 次の実行までの秒数を返す。
	#recordExit(exit: SourceExit): number {
		const { intervalSeconds } = this.definition;
		if (exit.failure == null && intervalSeconds != null) {
			this.#update({ consecutiveFailures: 0 });
			return intervalSeconds;
		}

		const { clock, onFailure, onKeepsFailing } = this.dependencies;
		const reason = exit.failure ?? "exited with code 0 although it has no interval_seconds";
		const consecutiveFailures = this.#status.consecutiveFailures + 1;
		this.#update({
			consecutiveFailures,
			lastFailure: { at: clock.now().toISOString(), reason, stderr: exit.stderr },
		});
		onFailure(reason, consecutiveFailures);
		if (consecutiveFailures === FAILURES_TO_REPORT) onKeepsFailing(reason);
		return retryDelaySeconds(this.definition, consecutiveFailures);
	}

	#update(changes: Partial<SourceRunStatus>): void {
		this.#status = { ...this.#status, ...changes };
		this.dependencies.onChange();
	}
}
