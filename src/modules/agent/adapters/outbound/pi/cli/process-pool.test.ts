import { describe, expect, it, onTestFinished, vi } from "vitest";

import { settleMicrotasks } from "../../../../../../shared/testing/settle-microtasks";
import { ProcessPool } from "./process-pool";

describe("ProcessPool", () => {
	it("使用中の要求があるときの close は、そのプロセスを止め、要求が終わるまで待つ", async () => {
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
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
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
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

		await expect(queued).rejects.toThrow("The process was closed");
		task.resolve(undefined);
		await closing;
		await active;
		expect(queuedTask).not.toHaveBeenCalled();
		// 閉じた後の要求は、新しい枠で受ける。
		await expect(pool.use("k", undefined, async (held) => await held.current())).resolves.toBe(
			undefined,
		);
	});

	it("起動の途中に close したら、起動したプロセスを常駐させずに止め、close はそれを待つ", async () => {
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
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
		await expect(starting).rejects.toThrow("The process was closed");
		expect(process.close).toHaveBeenCalledTimes(1);
	});

	it("壊れたプロセスの片付けに失敗しても、順番は次の要求へ渡す", async () => {
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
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
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const failing = fakeProcess(new Error("kill failed"));
		const healthy = fakeProcess();
		await pool.use("a", undefined, async (held) => {
			held.keep(failing);
		});
		await pool.use("b", undefined, async (held) => {
			held.keep(healthy);
		});

		await expect(pool.close()).rejects.toThrow("The process pool did not close cleanly");

		expect(failing.close).toHaveBeenCalledTimes(1);
		expect(healthy.close).toHaveBeenCalledTimes(1);
	});

	it("中断済みの要求は順番を取らずに失敗にする", async () => {
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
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
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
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

	it("失敗した要求のプロセスは捨て、要求の失敗を片付けの失敗より優先して返す", async () => {
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const process = fakeProcess(new Error("rm failed"));

		await expect(
			pool.use("k", undefined, async (held) => {
				held.keep(process);
				throw new Error("upstream failed");
			}),
		).rejects.toThrow("upstream failed");

		expect(process.close).toHaveBeenCalledOnce();
		expect(pool.size).toBe(0);
	});

	it("続きの用意は結果を返した後に行い、次の要求はそれを待って用意したプロセスを受け取る", async () => {
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const prepared = fakeProcess();
		const preparing = Promise.withResolvers<undefined>();

		await expect(
			pool.use("k", undefined, async (held) => {
				held.continueWith(async () => {
					held.keep(prepared);
					await preparing.promise;
				});
				return "first";
			}),
		).resolves.toBe("first");
		const controller = new AbortController();
		const aborted = pool.use("k", controller.signal, async () => {});
		const next = pool.use("k", undefined, async (held) => await held.current());
		controller.abort(new Error("stop"));
		await expect(aborted).rejects.toThrow("stop");
		preparing.resolve(undefined);

		await expect(next).resolves.toBe(prepared);
		await pool.close();
	});

	it("続きの用意に失敗したら、そのプロセスを捨てて次の要求へ順番を渡す", async () => {
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const failed = fakeProcess();
		await pool.use("k", undefined, async (held) => {
			held.continueWith(async () => {
				held.keep(failed);
				await Promise.reject(new Error("replay failed"));
			});
		});

		await expect(pool.use("k", undefined, async (held) => await held.current())).resolves.toBe(
			undefined,
		);
		expect(failed.close).toHaveBeenCalledOnce();
	});

	it("warm で用意したプロセスを次の要求へ渡し、使用中と失敗した時は何もしない", async () => {
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const process = fakeProcess();
		const ignored = vi.fn(async () => {});

		pool.warm("k", async (held) => {
			held.keep(process);
			await Promise.resolve();
		});
		pool.warm("k", ignored);
		await expect(
			pool.use("k", undefined, async (held) => {
				pool.warm("k", ignored);
				return await held.current();
			}),
		).resolves.toBe(process);
		pool.warm("other", async () => await Promise.reject(new Error("not installed")));
		await settleMicrotasks();

		expect(ignored).not.toHaveBeenCalled();
		expect(pool.size).toBe(1);
		await pool.close();
	});

	it("待機の上限を超えたら、最後に使ってから長いものを片付ける。使用中のものは数えない", async () => {
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000, maxIdle: 2 });
		const processes = { a: fakeProcess(), b: fakeProcess(), c: fakeProcess(), busy: fakeProcess() };
		const keep = (key: keyof typeof processes) =>
			pool.use(key, undefined, async (held) => {
				held.keep((await held.current()) ?? processes[key]);
			});
		const busy = Promise.withResolvers<undefined>();
		const running = pool.use("busy", undefined, async (held) => {
			held.keep(processes.busy);
			await busy.promise;
		});

		await keep("a");
		await keep("b");
		await keep("a");
		expect(pool.size).toBe(3);
		await keep("c");

		expect(processes.b.close).toHaveBeenCalledOnce();
		expect(processes.a.close).not.toHaveBeenCalled();
		busy.resolve(undefined);
		await running;
		expect(processes.a.close).toHaveBeenCalledOnce();
		expect(processes.busy.close).not.toHaveBeenCalled();
		await pool.close();
	});

	it("キーを指定して閉じると、その枠だけを閉じ、用意の途中だったものも残さない", async () => {
		const pool = new ProcessPool<FakeProcess>({ idleTimeoutMs: 60_000 });
		const other = fakeProcess();
		const late = fakeProcess();
		const launching = Promise.withResolvers<undefined>();
		await pool.use("other", undefined, async (held) => held.keep(other));
		pool.warm("k", async (held) => {
			await launching.promise;
			held.keep(late);
		});

		await settleMicrotasks();

		const closing = pool.close("k");
		launching.resolve(undefined);
		await closing;

		expect(late.close).toHaveBeenCalledOnce();
		expect(other.close).not.toHaveBeenCalled();
		expect(pool.size).toBe(1);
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
