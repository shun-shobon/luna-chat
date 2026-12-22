import { describe, expect, it, onTestFinished, vi } from "vitest";

import { settleMicrotasks } from "../../../../../../shared/testing/settle-microtasks";
import { AgyProcessPool } from "./agy-pool";

describe("AgyProcessPool", () => {
	it("使用中の要求があるときの close は、そのプロセスを止め、要求が終わるまで待つ", async () => {
		const pool = new AgyProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const process = fakeProcess();
		const task = Promise.withResolvers<undefined>();
		let kept = false;
		const active = pool.use("k", undefined, async (held) => {
			held.keep(process);
			kept = true;
			await task.promise;
			return "done";
		});
		await settleMicrotasks();
		expect(kept).toBe(true);
		let closed = false;

		const closing = pool.close().then(() => {
			closed = true;
		});
		await settleMicrotasks();
		expect(process.close).toHaveBeenCalled();
		await settleMicrotasks();

		expect(closed).toBe(false);
		task.resolve(undefined);
		await closing;
		await expect(active).resolves.toBe("done");
		expect(process.close).toHaveBeenCalledTimes(1);
	});

	it("順番を待っている要求は close で失敗にし、プロセスを起動させない", async () => {
		const pool = new AgyProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const task = Promise.withResolvers<undefined>();
		let started = false;
		const active = pool.use("k", undefined, async () => {
			started = true;
			await task.promise;
		});
		await settleMicrotasks();
		expect(started).toBe(true);
		const queuedTask = vi.fn(async () => {});
		const queued = pool.use("k", undefined, queuedTask);

		const closing = pool.close();

		await expect(queued).rejects.toThrow("Antigravity process pool is closed");
		task.resolve(undefined);
		await closing;
		await active;
		expect(queuedTask).not.toHaveBeenCalled();
		await expect(pool.use("k", undefined, queuedTask)).rejects.toThrow(
			"Antigravity process pool is closed",
		);
	});

	it("起動の途中に close したら、起動したプロセスを常駐させずに止め、close はそれを待つ", async () => {
		const pool = new AgyProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const process = fakeProcess();
		const started = Promise.withResolvers<undefined>();
		let launching = false;
		const starting = pool.use("k", undefined, async (held) => {
			launching = true;
			await started.promise;
			held.keep(process);
			return "unreachable";
		});
		await settleMicrotasks();
		expect(launching).toBe(true);
		let closed = false;

		const closing = pool.close().then(() => {
			closed = true;
		});
		await settleMicrotasks();

		expect(closed).toBe(false);
		started.resolve(undefined);
		await closing;
		await expect(starting).rejects.toThrow("Antigravity process pool is closed");
		expect(process.close).toHaveBeenCalledTimes(1);
	});

	it("壊れたプロセスの片付けに失敗しても、順番は次の要求へ渡す", async () => {
		const pool = new AgyProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const process = fakeProcess(new Error("rm failed"));
		const task = Promise.withResolvers<undefined>();
		const first = pool.use("k", undefined, async (held) => {
			held.keep(process);
			process.broken = true;
			await task.promise;
		});
		const next = vi.fn(async () => "next");
		const second = pool.use("k", undefined, next);

		task.resolve(undefined);

		await expect(first).rejects.toThrow("rm failed");
		await expect(second).resolves.toBe("next");
		await pool.close();
	});

	it("close は片付けの失敗を集めて報告し、ほかのプロセスも止める", async () => {
		const pool = new AgyProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const failing = fakeProcess(new Error("kill failed"));
		const healthy = fakeProcess();
		await pool.use("a", undefined, async (held) => {
			held.keep(failing);
		});
		await pool.use("b", undefined, async (held) => {
			held.keep(healthy);
		});

		await expect(pool.close()).rejects.toThrow("Antigravity process pool did not close cleanly");

		expect(failing.close).toHaveBeenCalledTimes(1);
		expect(healthy.close).toHaveBeenCalledTimes(1);
	});

	it("中断済みの要求は順番を取らずに失敗にする", async () => {
		const pool = new AgyProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const task = vi.fn(async () => {});

		await expect(pool.use("k", AbortSignal.abort(new Error("stop")), task)).rejects.toThrow("stop");

		expect(task).not.toHaveBeenCalled();
		await expect(pool.use("k", undefined, async () => "free")).resolves.toBe("free");
		await pool.close();
	});

	it("待機が期限を過ぎたプロセスを止め、次の要求には渡さない", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const pool = new AgyProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const process = fakeProcess();
		await pool.use("k", undefined, async (held) => {
			held.keep(process);
		});

		await vi.advanceTimersByTimeAsync(60_000);
		expect(process.close).toHaveBeenCalledTimes(1);
		await expect(pool.use("k", undefined, async (held) => await held.current())).resolves.toBe(
			undefined,
		);
		await pool.close();
	});
});

type FakeProcess = {
	broken: boolean;
	close: ReturnType<typeof vi.fn<() => Promise<void>>>;
};

function fakeProcess(closeError?: Error): FakeProcess {
	return {
		broken: false,
		close: vi.fn(async () => {
			if (closeError !== undefined) throw closeError;
		}),
	};
}
