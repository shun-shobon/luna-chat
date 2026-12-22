import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import { settleMicrotasks } from "../../../shared/testing/settle-microtasks";
import type { EventExecutionPort } from "../../event/ports/event-execution-port";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { AutomationClockPort, AutomationTimerHandle } from "../ports/automation-clock-port";
import type { AutomationWorkspacePort } from "../ports/automation-workspace-port";
import { HeartbeatController } from "./heartbeat-controller";

describe("HeartbeatController", () => {
	it("抽選した間隔後にchecklistを読み、完了後だけ次回を予約する", async () => {
		const clock = new FakeClock();
		const completion = createDeferred<void>();
		const executor = createExecutor(async () => {
			await completion.promise;
			return { status: "completed" };
		});
		const controller = new HeartbeatController({
			clock,
			createEventId: () => "heartbeat-event-1",
			enabled: true,
			executor,
			logger: createRecordingLogger(),
			nextDelayMs: () => 15,
			workspace: createWorkspace(),
		});

		controller.start();
		expect(clock.delays).toEqual([15]);
		const tick = clock.fireNext();
		await settleMicrotasks();
		expect(executor.execute).toHaveBeenCalledWith({
			id: "heartbeat-event-1",
			type: "system.heartbeat.fired.v1",
			source: "system/heartbeat",
			occurredAt: "2026-01-01T00:00:00.000Z",
			data: { checklist: "checklist", agenda: "agenda" },
		});
		expect(clock.delays).toEqual([]);

		completion.resolve();
		await tick;
		await settleMicrotasks();
		expect(clock.delays).toEqual([15]);
	});

	it("予約中は次回発火時刻を返し、実行中と停止後は返さない", async () => {
		const clock = new FakeClock();
		const completion = createDeferred<void>();
		const controller = new HeartbeatController({
			clock,
			enabled: true,
			executor: createExecutor(async () => {
				await completion.promise;
				return { status: "completed" };
			}),
			logger: createRecordingLogger(),
			nextDelayMs: () => 60_000,
			workspace: createWorkspace(),
		});

		controller.start();
		expect(controller.snapshot()).toEqual({
			enabled: true,
			nextFireAt: "2026-01-01T00:01:00.000Z",
		});
		const tick = clock.fireNext();
		expect(controller.snapshot().nextFireAt).toBeNull();
		completion.resolve();
		await tick;
		await settleMicrotasks();
		expect(controller.snapshot().nextFireAt).not.toBeNull();
		controller.stopIntake();
		expect(controller.snapshot().nextFireAt).toBeNull();
	});

	it("checklistまたはagendaの読込失敗を記録し、次回を予約する", async () => {
		const clock = new FakeClock();
		const logger = createRecordingLogger();
		const executor = createExecutor();
		const workspace = createWorkspace({
			readHeartbeatContext: vi.fn(async () => {
				throw new Error("unreadable");
			}),
		});
		const controller = new HeartbeatController({
			clock,
			createEventId: () => "heartbeat-event-read-failure",
			enabled: true,
			executor,
			logger,
			nextDelayMs: () => 10,
			workspace,
		});

		controller.start();
		await clock.fireNext();
		await settleMicrotasks();
		expect(clock.delays).toEqual([10]);
		expect(executor.execute).not.toHaveBeenCalled();
		expect(logger.entries).toContainEqual({
			level: "error",
			event: "automation.heartbeat.context_read_failed",
			context: {},
			details: { error: expect.any(Error) },
		});
	});

	it("無効時は開始せず、stop後はactive実行完了を待っても再予約しない", async () => {
		const disabledClock = new FakeClock();
		new HeartbeatController({
			clock: disabledClock,
			createEventId: () => "heartbeat-event-disabled",
			enabled: false,
			executor: createExecutor(),
			logger: createRecordingLogger(),
			nextDelayMs: () => 10,
			workspace: createWorkspace(),
		}).start();
		expect(disabledClock.delays).toEqual([]);

		const clock = new FakeClock();
		const completion = createDeferred<void>();
		const controller = new HeartbeatController({
			clock,
			createEventId: () => "heartbeat-event-drain",
			enabled: true,
			executor: createExecutor(async () => {
				await completion.promise;
				return { status: "completed" };
			}),
			logger: createRecordingLogger(),
			nextDelayMs: () => 10,
			workspace: createWorkspace(),
		});
		controller.start();
		const tick = clock.fireNext();
		controller.stopIntake();
		const draining = controller.drain();
		completion.resolve();
		await Promise.all([tick, draining]);
		expect(clock.delays).toEqual([]);
	});

	it("有効にした時点から次回を予約し、無効にすると予約を取り消す", () => {
		const clock = new FakeClock();
		const controller = new HeartbeatController({
			clock,
			enabled: false,
			executor: createExecutor(),
			logger: createRecordingLogger(),
			nextDelayMs: () => 10,
			workspace: createWorkspace(),
		});
		controller.start();
		expect(clock.delays).toEqual([]);
		controller.setEnabled(true);
		expect(clock.delays).toEqual([10]);
		expect(controller.snapshot()).toEqual({
			enabled: true,
			nextFireAt: "2026-01-01T00:00:00.010Z",
		});

		controller.setEnabled(false);
		expect(clock.delays).toEqual([]);
		expect(controller.snapshot()).toEqual({ enabled: false, nextFireAt: null });
	});

	it("実行中に無効から有効へ戻しても、次回の予約は実行が終わった時の1つだけにする", async () => {
		const clock = new FakeClock();
		const completion = createDeferred<void>();
		const controller = new HeartbeatController({
			clock,
			enabled: true,
			executor: createExecutor(async () => {
				await completion.promise;
				return { status: "completed" };
			}),
			logger: createRecordingLogger(),
			nextDelayMs: () => 10,
			workspace: createWorkspace(),
		});
		controller.start();
		const tick = clock.fireNext();

		controller.setEnabled(false);
		controller.setEnabled(true);
		expect(clock.delays).toEqual([]);
		completion.resolve();
		await tick;
		await controller.drain();

		expect(clock.delays).toEqual([10]);
	});

	it("実行中に無効にすると、実行が終わっても次回を予約しない", async () => {
		const clock = new FakeClock();
		const completion = createDeferred<void>();
		const controller = new HeartbeatController({
			clock,
			enabled: true,
			executor: createExecutor(async () => {
				await completion.promise;
				return { status: "completed" };
			}),
			logger: createRecordingLogger(),
			nextDelayMs: () => 10,
			workspace: createWorkspace(),
		});
		controller.start();
		const tick = clock.fireNext();

		controller.setEnabled(false);
		completion.resolve();
		await tick;
		await controller.drain();

		expect(clock.delays).toEqual([]);
	});
});

class FakeClock implements AutomationClockPort {
	readonly #timers: Array<{
		callback: () => void;
		delayMs: number;
		handle: AutomationTimerHandle;
	}> = [];
	readonly now = vi.fn(() => new Date("2026-01-01T00:00:00.000Z"));

	get delays(): number[] {
		return this.#timers.map((timer) => timer.delayMs);
	}

	setTimer(delayMs: number, callback: () => void): AutomationTimerHandle {
		const handle = {
			cancel: vi.fn(() => {
				const index = this.#timers.findIndex((timer) => timer.handle === handle);
				if (index >= 0) {
					this.#timers.splice(index, 1);
				}
			}),
		};
		this.#timers.push({ callback, delayMs, handle });
		return handle;
	}

	async fireNext(): Promise<void> {
		const timer = this.#timers.shift();
		if (timer === undefined) {
			throw new Error("No timer is scheduled.");
		}
		timer.callback();
		await Promise.resolve();
	}
}

function createExecutor(
	implementation: EventExecutionPort["execute"] = async () => ({ status: "completed" }),
): { execute: Mock<EventExecutionPort["execute"]> } {
	return { execute: vi.fn(implementation) };
}

function createWorkspace(
	overrides: Partial<AutomationWorkspacePort> = {},
): AutomationWorkspacePort {
	return {
		readHeartbeatContext: vi.fn(async () => ({ checklist: "checklist", agenda: "agenda" })),
		readSchedule: vi.fn(async () => ({ jobs: [] })),
		removeScheduleJob: vi.fn(),
		...overrides,
	};
}

function createDeferred<Value>(): {
	promise: Promise<Value>;
	resolve: (value: Value | PromiseLike<Value>) => void;
} {
	let resolve!: (value: Value | PromiseLike<Value>) => void;
	const promise = new Promise<Value>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}
