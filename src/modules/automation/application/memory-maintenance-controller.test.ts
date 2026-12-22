import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import { settleMicrotasks } from "../../../shared/testing/settle-microtasks";
import type { EventExecutionPort } from "../../event/ports/event-execution-port";
import type { AutomationClockPort, AutomationTimerHandle } from "../ports/automation-clock-port";
import type {
	AutomationScheduleTimerPort,
	ScheduledAutomationJob,
} from "../ports/automation-schedule-port";
import { MemoryMaintenanceController } from "./memory-maintenance-controller";

describe("MemoryMaintenanceController", () => {
	it("設定cronで専用automationを起動し、process local dateを渡す", async () => {
		const scheduleTimer = new FakeScheduleTimer();
		const executor = createExecutor();
		const controller = new MemoryMaintenanceController({
			clock: createClock(new Date(2026, 7, 1, 4, 0, 0)),
			createEventId: () => "memory-maintenance-event-1",
			cron: "0 4 * * *",
			enabled: true,
			executor,
			scheduleTimer,
		});

		controller.start();
		await scheduleTimer.fire();

		expect(scheduleTimer.cron).toBe("0 4 * * *");
		expect(executor.execute).toHaveBeenCalledWith({
			id: "memory-maintenance-event-1",
			type: "system.memory_maintenance.fired.v1",
			source: "system/memory-maintenance",
			occurredAt: new Date(2026, 7, 1, 4, 0, 0).toISOString(),
			data: { date: "2026-08-01" },
		});
	});

	it("開始後は次回発火時刻を返し、停止後は返さない", () => {
		const controller = new MemoryMaintenanceController({
			clock: createClock(new Date(2026, 7, 1, 4, 0, 0)),
			cron: "0 4 * * *",
			enabled: true,
			executor: createExecutor(),
			scheduleTimer: new FakeScheduleTimer(),
		});

		expect(controller.snapshot()).toEqual({ cron: "0 4 * * *", enabled: true, nextFireAt: null });
		controller.start();
		expect(controller.snapshot().nextFireAt).toBe("2026-01-02T04:00:00.000Z");
		controller.stopIntake();
		expect(controller.snapshot().nextFireAt).toBeNull();
	});

	it("先行実行の完了を待たず、次のtickも並行実行する", async () => {
		const scheduleTimer = new FakeScheduleTimer();
		const first = createDeferred<void>();
		const executor = createExecutor(async () => {
			if (executor.execute.mock.calls.length === 1) {
				await first.promise;
			}
			return { status: "completed" };
		});
		const controller = new MemoryMaintenanceController({
			clock: createClock(new Date(2026, 7, 1, 4, 0, 0)),
			createEventId: () => "memory-maintenance-event-concurrent",
			cron: "0 4 * * *",
			enabled: true,
			executor,
			scheduleTimer,
		});

		controller.start();
		const firstTick = scheduleTimer.fire();
		await settleMicrotasks();
		expect(executor.execute).toHaveBeenCalledTimes(1);
		await scheduleTimer.fire();

		expect(executor.execute).toHaveBeenCalledTimes(2);
		first.resolve();
		await firstTick;
	});

	it("無効時は登録せず、stop後はtickを無視してactive実行だけdrainする", async () => {
		const disabledTimer = new FakeScheduleTimer();
		new MemoryMaintenanceController({
			clock: createClock(new Date()),
			createEventId: () => "memory-maintenance-event-disabled",
			cron: "0 4 * * *",
			enabled: false,
			executor: createExecutor(),
			scheduleTimer: disabledTimer,
		}).start();
		expect(disabledTimer.cron).toBeUndefined();

		const scheduleTimer = new FakeScheduleTimer();
		const completion = createDeferred<void>();
		const executor = createExecutor(async () => {
			await completion.promise;
			return { status: "completed" };
		});
		const controller = new MemoryMaintenanceController({
			clock: createClock(new Date()),
			createEventId: () => "memory-maintenance-event-drain",
			cron: "0 4 * * *",
			enabled: true,
			executor,
			scheduleTimer,
		});
		controller.start();
		const tick = scheduleTimer.fire();
		await settleMicrotasks();
		expect(executor.execute).toHaveBeenCalledOnce();
		controller.stopIntake();
		const draining = controller.drain();
		await scheduleTimer.fire();
		expect(executor.execute).toHaveBeenCalledOnce();
		completion.resolve();
		await Promise.all([tick, draining]);
		expect(scheduleTimer.stop).toHaveBeenCalledOnce();
	});

	it("設定し直すと前の予約を止めて新しいcronで予約し、無効にすると予約しない", () => {
		const scheduleTimer = new FakeScheduleTimer();
		const controller = new MemoryMaintenanceController({
			clock: createClock(new Date()),
			cron: "0 4 * * *",
			enabled: false,
			executor: createExecutor(),
			scheduleTimer,
		});
		controller.reconfigure({ cron: "0 5 * * *", enabled: true });
		expect(scheduleTimer.cron).toBeUndefined();

		controller.start();
		expect(scheduleTimer.cron).toBe("0 5 * * *");
		controller.reconfigure({ cron: "0 5 * * *", enabled: true });
		expect(scheduleTimer.stop).not.toHaveBeenCalled();

		controller.reconfigure({ cron: "30 3 * * *", enabled: true });
		expect(scheduleTimer.stop).toHaveBeenCalledOnce();
		expect(scheduleTimer.cron).toBe("30 3 * * *");
		expect(controller.snapshot()).toEqual({
			cron: "30 3 * * *",
			enabled: true,
			nextFireAt: "2026-01-02T04:00:00.000Z",
		});

		controller.reconfigure({ cron: "30 3 * * *", enabled: false });
		expect(scheduleTimer.stop).toHaveBeenCalledTimes(2);
		expect(controller.snapshot()).toEqual({ cron: "30 3 * * *", enabled: false, nextFireAt: null });
	});

	it("設定し直しても実行中の整理は止めない", async () => {
		const scheduleTimer = new FakeScheduleTimer();
		const completion = createDeferred<void>();
		const executor = createExecutor(async () => {
			await completion.promise;
			return { status: "completed" };
		});
		const controller = new MemoryMaintenanceController({
			clock: createClock(new Date()),
			cron: "0 4 * * *",
			enabled: true,
			executor,
			scheduleTimer,
		});
		controller.start();
		const tick = scheduleTimer.fire();
		await settleMicrotasks();
		expect(executor.execute).toHaveBeenCalledOnce();

		controller.reconfigure({ cron: "0 4 * * *", enabled: false });
		const draining = controller.drain();
		completion.resolve();

		await expect(Promise.all([tick, draining])).resolves.toEqual([undefined, undefined]);
	});
});

class FakeScheduleTimer implements AutomationScheduleTimerPort {
	cron: string | undefined;
	readonly stop = vi.fn();
	#onTick: (() => Promise<void>) | undefined;

	schedule(cronTime: Date | string, onTick: () => Promise<void>): ScheduledAutomationJob {
		if (typeof cronTime !== "string") throw new TypeError("Unexpected one-shot schedule");
		this.cron = cronTime;
		this.#onTick = onTick;
		return { nextRunAt: () => new Date("2026-01-02T04:00:00.000Z"), stop: this.stop };
	}

	async fire(): Promise<void> {
		if (this.#onTick === undefined) {
			return;
		}
		await this.#onTick();
	}
}

function createClock(now: Date): AutomationClockPort {
	return {
		now: () => now,
		setTimer(): AutomationTimerHandle {
			throw new Error("Unexpected timer");
		},
	};
}

function createExecutor(
	implementation: EventExecutionPort["execute"] = async () => ({ status: "completed" }),
): { execute: Mock<EventExecutionPort["execute"]> } {
	return { execute: vi.fn(implementation) };
}

function createDeferred<Value>(): {
	promise: Promise<Value>;
	resolve(value?: Value | PromiseLike<Value>): void;
} {
	let resolvePromise: ((value: Value | PromiseLike<Value>) => void) | undefined;
	const promise = new Promise<Value>((resolve) => {
		resolvePromise = resolve;
	});
	return {
		promise,
		resolve(value) {
			if (resolvePromise === undefined) throw new Error("Deferred is unavailable");
			resolvePromise(value as Value | PromiseLike<Value>);
		},
	};
}
