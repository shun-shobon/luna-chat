import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import type { LoggerPort } from "../../observability/ports/logger-port";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { AutomationClockPort, AutomationTimerHandle } from "../ports/automation-clock-port";
import type { RetentionPrunerPort } from "../ports/retention-pruner-port";
import { RetentionCleaner } from "./retention-cleaner";

const NOW = new Date("2026-11-14T00:00:00.000Z");

describe("RetentionCleaner", () => {
	it("起動直後に現在時刻と保持期間で記録を削除し、完了後に次回を予約する", async () => {
		const pruner = createPruner();
		const clock = new FakeClock(NOW);
		const cleaner = createCleaner({ clock, pruner });

		cleaner.start();
		await cleaner.drain();

		expect(pruner.prune).toHaveBeenCalledExactlyOnceWith(NOW, 100_000);
		expect(clock.delays).toEqual([1_000]);
		await clock.fireNext();
		await cleaner.drain();
		expect(pruner.prune).toHaveBeenCalledTimes(2);
		expect(clock.delays).toEqual([1_000]);
	});

	it("削除が終わるまで次回を予約しない", async () => {
		const pruning = createDeferred<undefined>();
		const pruner = createPruner(async () => await pruning.promise);
		const clock = new FakeClock(NOW);
		const cleaner = createCleaner({ clock, pruner });

		cleaner.start();
		await Promise.resolve();
		expect(clock.delays).toEqual([]);
		pruning.resolve(undefined);
		await cleaner.drain();

		expect(clock.delays).toEqual([1_000]);
	});

	it("削除の失敗を記録し、次回を予約して再試行する", async () => {
		const failure = new Error("prune failed");
		const pruner = createPruner();
		pruner.prune.mockRejectedValueOnce(failure);
		const clock = new FakeClock(NOW);
		const logger = createRecordingLogger();
		const cleaner = createCleaner({ clock, logger, pruner });

		cleaner.start();
		await cleaner.drain();

		expect(logger.entries).toEqual([
			{
				level: "error",
				event: "automation.transcript_retention.prune_failed",
				context: {},
				details: { error: failure },
			},
		]);
		expect(clock.delays).toEqual([1_000]);
		await clock.fireNext();
		await cleaner.drain();
		expect(pruner.prune).toHaveBeenCalledTimes(2);
	});

	it("停止後は予約を取り消し、実行中の削除をdrainで待つが次回を予約しない", async () => {
		const pruning = createDeferred<undefined>();
		const pruner = createPruner();
		const clock = new FakeClock(NOW);
		const cleaner = createCleaner({ clock, pruner });
		cleaner.start();
		await cleaner.drain();

		pruner.prune.mockImplementationOnce(async () => await pruning.promise);
		await clock.fireNext();
		cleaner.stopIntake();
		let drained = false;
		const draining = cleaner.drain().then(() => {
			drained = true;
		});
		await Promise.resolve();
		expect(drained).toBe(false);
		pruning.resolve(undefined);
		await draining;

		expect(clock.delays).toEqual([]);
	});

	it("予約中に停止すると予約を取り消す", async () => {
		const clock = new FakeClock(NOW);
		const cleaner = createCleaner({ clock, pruner: createPruner() });
		cleaner.start();
		await cleaner.drain();
		expect(clock.delays).toEqual([1_000]);

		cleaner.stopIntake();

		expect(clock.delays).toEqual([]);
	});

	it("無効なら起動時に削除せず、有効にした時点ですぐ削除して次回を予約する", async () => {
		const pruner = createPruner();
		const clock = new FakeClock(NOW);
		const cleaner = createCleaner({ clock, enabled: false, pruner });

		cleaner.start();
		await cleaner.drain();
		expect(pruner.prune).not.toHaveBeenCalled();
		expect(clock.delays).toEqual([]);

		cleaner.reconfigure({ cleanupIntervalMs: 1_000, enabled: true, retentionMs: 100_000 });
		await cleaner.drain();

		expect(pruner.prune).toHaveBeenCalledExactlyOnceWith(NOW, 100_000);
		expect(clock.delays).toEqual([1_000]);
	});

	it("無効にすると予約を取り消し、削除しない", async () => {
		const pruner = createPruner();
		const clock = new FakeClock(NOW);
		const cleaner = createCleaner({ clock, pruner });
		cleaner.start();
		await cleaner.drain();

		cleaner.reconfigure({ cleanupIntervalMs: 1_000, enabled: false, retentionMs: 100_000 });

		expect(clock.delays).toEqual([]);
		expect(pruner.prune).toHaveBeenCalledOnce();
	});

	it("間隔を変えるとその時点から新しい間隔で予約し直し、保持期間は次の削除から使う", async () => {
		const pruner = createPruner();
		const clock = new FakeClock(NOW);
		const cleaner = createCleaner({ clock, pruner });
		cleaner.start();
		await cleaner.drain();

		cleaner.reconfigure({ cleanupIntervalMs: 1_000, enabled: true, retentionMs: 50_000 });
		expect(clock.delays).toEqual([1_000]);
		cleaner.reconfigure({ cleanupIntervalMs: 2_000, enabled: true, retentionMs: 50_000 });
		expect(clock.delays).toEqual([2_000]);
		await clock.fireNext();
		await cleaner.drain();

		expect(pruner.prune.mock.calls).toEqual([
			[NOW, 100_000],
			[NOW, 50_000],
		]);
		expect(clock.delays).toEqual([2_000]);
	});

	it("削除の最中に設定を変えると、終わった後に新しい設定で次回を予約する", async () => {
		const pruning = createDeferred<undefined>();
		const pruner = createPruner(async () => await pruning.promise);
		const clock = new FakeClock(NOW);
		const cleaner = createCleaner({ clock, pruner });
		cleaner.start();

		cleaner.reconfigure({ cleanupIntervalMs: 3_000, enabled: true, retentionMs: 100_000 });
		expect(clock.delays).toEqual([]);
		pruning.resolve(undefined);
		await cleaner.drain();

		expect(pruner.prune).toHaveBeenCalledOnce();
		expect(clock.delays).toEqual([3_000]);
	});

	it("削除の最中に無効にすると、終わっても次回を予約しない", async () => {
		const pruning = createDeferred<undefined>();
		const pruner = createPruner(async () => await pruning.promise);
		const clock = new FakeClock(NOW);
		const cleaner = createCleaner({ clock, pruner });
		cleaner.start();

		cleaner.reconfigure({ cleanupIntervalMs: 1_000, enabled: false, retentionMs: 100_000 });
		pruning.resolve(undefined);
		await cleaner.drain();

		expect(clock.delays).toEqual([]);
	});
});

function createCleaner(input: {
	clock: AutomationClockPort;
	enabled?: boolean;
	logger?: LoggerPort;
	pruner: RetentionPrunerPort;
}): RetentionCleaner {
	return new RetentionCleaner({
		cleanupIntervalMs: 1_000,
		clock: input.clock,
		enabled: input.enabled ?? true,
		failureEvent: "automation.transcript_retention.prune_failed",
		logger: input.logger ?? createRecordingLogger(),
		pruner: input.pruner,
		retentionMs: 100_000,
	});
}

function createPruner(implementation: RetentionPrunerPort["prune"] = async () => undefined): {
	prune: Mock<RetentionPrunerPort["prune"]>;
} {
	return { prune: vi.fn(implementation) };
}

class FakeClock implements AutomationClockPort {
	readonly #timers: Array<{
		callback: () => void;
		delayMs: number;
		handle: AutomationTimerHandle;
	}> = [];
	readonly #now: Date;

	constructor(now: Date) {
		this.#now = now;
	}

	get delays(): number[] {
		return this.#timers.map((timer) => timer.delayMs);
	}

	now(): Date {
		return this.#now;
	}

	setTimer(delayMs: number, callback: () => void): AutomationTimerHandle {
		const handle = {
			cancel: () => {
				const index = this.#timers.findIndex((timer) => timer.handle === handle);
				if (index >= 0) this.#timers.splice(index, 1);
			},
		};
		this.#timers.push({ callback, delayMs, handle });
		return handle;
	}

	async fireNext(): Promise<void> {
		const timer = this.#timers.shift();
		if (timer === undefined) throw new Error("No timer is scheduled.");
		timer.callback();
		await Promise.resolve();
	}
}

function createDeferred<Value>(): {
	promise: Promise<Value>;
	resolve: (value: Value) => void;
} {
	let resolve!: (value: Value) => void;
	const promise = new Promise<Value>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}
