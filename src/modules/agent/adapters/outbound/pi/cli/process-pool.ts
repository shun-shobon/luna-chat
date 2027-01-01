import { abortReason } from "./cli-support";

// プールが常駐プロセスに求めるもの。
export type PooledProcess = Readonly<{
	// 真なら二度と使わない。
	broken: boolean;
	close(): Promise<void>;
}>;

type Waiter = { resolve(): void; reject(error: Error): void };

type Slot<P> = {
	process: P | undefined;
	held: boolean;
	// 閉じられたら、使用中の要求が終わった後にプロセスを残さない。次の要求は新しい枠を使う。
	closed: boolean;
	waiters: Waiter[];
	idleTimer: NodeJS.Timeout | undefined;
	readonly active: Set<Promise<void>>;
};

// 専有している間だけ触れる、そのキーの常駐プロセス。
export type HeldProcess<P> = Readonly<{
	// 使える常駐プロセス。壊れていれば片付けて undefined を返す。
	current(): Promise<P | undefined>;
	// 起動したプロセスを常駐させる。枠が閉じられた後なら、プロセスを片付けの対象にしたうえで投げる。
	keep(process: P): void;
	discard(): Promise<void>;
	// 結果を呼び出し元へ返した後も専有を続けて、次の要求の用意をする。次の要求は用意が終わるのを待つ。失敗は報告しない。
	continueWith(task: () => Promise<void>): void;
}>;

class ProcessPoolClosedError extends Error {
	override name = "ProcessPoolClosedError";
	constructor() {
		super("The process was closed while the request was using or waiting for it");
	}
}

// キーごとにプロセスを1つ常駐させ、要求を1つずつ順に通す。要求が失敗したら、そのプロセスは信用せずに捨てる。
export class ProcessPool<P extends PooledProcess> {
	// 最後に使った順に並べる。
	readonly #slots = new Map<string, Slot<P>>();
	readonly #idleTimeoutMs: number;
	readonly #maxIdle: number;

	constructor(
		options: Readonly<{
			idleTimeoutMs: number;
			// 待機させておく数の上限。超えたら、最後に使ってから長いものを片付ける。
			maxIdle?: number;
		}>,
	) {
		this.#idleTimeoutMs = options.idleTimeoutMs;
		this.#maxIdle = options.maxIdle ?? Number.POSITIVE_INFINITY;
	}

	// 常駐しているプロセスの数。
	get size(): number {
		return [...this.#slots.values()].filter((slot) => slot.process !== undefined).length;
	}

	// 順番を待つ間は中断だけを見る。時間切れは専有してから数える。前の要求が長い生成を流している間に、待っている要求を時間切れにしないため。
	async use<T>(
		key: string,
		signal: AbortSignal | undefined,
		task: (held: HeldProcess<P>) => Promise<T>,
	): Promise<T> {
		signal?.throwIfAborted();
		const slot = this.#slot(key);
		// 順番待ちから追う。close が、順番を得た直後でまだ動き出していない要求も待てるようにする。
		return await this.#track(slot, this.#acquireAndRun(key, slot, signal, task));
	}

	// 要求が来る前に task で用意する。使用中なら、その要求が必要な用意をするので何もしない。失敗は次の要求が自分で報告する。
	warm(key: string, task: (held: HeldProcess<P>) => Promise<void>): void {
		if (this.#slots.get(key)?.held ?? false) return;
		void this.use(key, undefined, task).catch(() => {});
	}

	// key の枠、省けばすべての枠を閉じる。使用中のプロセスも止めてその要求を失敗にし、待っている要求も失敗にする。
	// 起動の途中だったものは起動の後で片付ける。使用中の要求が終わるまで待って戻る。
	async close(key?: string): Promise<void> {
		const closing = [...this.#slots].filter(
			([candidate]) => key === undefined || candidate === key,
		);
		const discards = closing.map(async ([candidate, slot]) => {
			slot.closed = true;
			this.#slots.delete(candidate);
			clearTimeout(slot.idleTimer);
			for (const waiter of slot.waiters.splice(0)) waiter.reject(new ProcessPoolClosedError());
			await this.#discard(slot);
		});
		const active = closing.map(async ([, slot]) => {
			await Promise.all(slot.active);
		});
		const results = await Promise.allSettled([...discards, ...active]);
		const failures = results.flatMap((result): unknown[] =>
			result.status === "rejected" ? [result.reason] : [],
		);
		if (failures.length > 0) {
			throw new AggregateError(failures, "The process pool did not close cleanly");
		}
	}

	async #track<T>(slot: Slot<P>, running: Promise<T>): Promise<T> {
		const settled = running.then(
			() => {},
			() => {},
		);
		slot.active.add(settled);
		void settled.finally(() => slot.active.delete(settled));
		return await running;
	}

	async #acquireAndRun<T>(
		key: string,
		slot: Slot<P>,
		signal: AbortSignal | undefined,
		task: (held: HeldProcess<P>) => Promise<T>,
	): Promise<T> {
		await this.#acquire(slot, signal);
		let next: (() => Promise<void>) | undefined;
		try {
			assertOpen(slot);
			const result = await task({
				current: async () => {
					if (slot.process?.broken ?? false) await this.#discard(slot);
					return slot.process;
				},
				keep: (process) => {
					slot.process = process;
					assertOpen(slot);
				},
				discard: async () => {
					await this.#discard(slot);
				},
				continueWith: (following) => {
					next = following;
				},
			});
			if (next === undefined || slot.closed) await this.#finish(key, slot);
			else void this.#track(slot, this.#continue(key, slot, next));
			return result;
		} catch (error) {
			await this.#fail(key, slot);
			throw error;
		}
	}

	async #continue(key: string, slot: Slot<P>, task: () => Promise<void>): Promise<void> {
		try {
			await task();
			await this.#finish(key, slot);
		} catch {
			await this.#fail(key, slot);
		}
	}

	async #fail(key: string, slot: Slot<P>): Promise<void> {
		// 片付けの失敗より、要求が失敗した理由を呼び出し元へ返す。
		await this.#discard(slot).catch(() => {});
		this.#release(key, slot);
	}

	async #finish(key: string, slot: Slot<P>): Promise<void> {
		if (slot.closed || (slot.process?.broken ?? false)) await this.#discard(slot);
		this.#release(key, slot);
	}

	#slot(key: string): Slot<P> {
		const existing = this.#slots.get(key);
		if (existing !== undefined) return existing;
		const slot: Slot<P> = {
			process: undefined,
			held: false,
			closed: false,
			waiters: [],
			idleTimer: undefined,
			active: new Set(),
		};
		this.#slots.set(key, slot);
		return slot;
	}

	async #acquire(slot: Slot<P>, signal: AbortSignal | undefined): Promise<void> {
		if (!slot.held) {
			slot.held = true;
			clearTimeout(slot.idleTimer);
			return;
		}
		await new Promise<void>((resolve, reject) => {
			// 待っているだけの要求の中断は、その要求だけを外す。使用中のプロセスには触れない。
			const onAbort = () => {
				slot.waiters = slot.waiters.filter((candidate) => candidate !== waiter);
				if (signal) reject(abortReason(signal));
			};
			const waiter: Waiter = {
				resolve: () => {
					signal?.removeEventListener("abort", onAbort);
					resolve();
				},
				reject: (error) => {
					signal?.removeEventListener("abort", onAbort);
					reject(error);
				},
			};
			signal?.addEventListener("abort", onAbort, { once: true });
			slot.waiters.push(waiter);
		});
	}

	#release(key: string, slot: Slot<P>): void {
		const next = slot.waiters.shift();
		if (next !== undefined) {
			next.resolve();
			return;
		}
		slot.held = false;
		if (slot.closed) return;
		this.#slots.delete(key);
		if (slot.process === undefined) return;
		this.#slots.set(key, slot);
		slot.idleTimer = setTimeout(() => {
			this.#evict(key, slot);
		}, this.#idleTimeoutMs);
		slot.idleTimer.unref();
		const idle = [...this.#slots].filter(([, candidate]) => !candidate.held);
		for (const [oldKey, old] of idle.slice(0, Math.max(0, idle.length - this.#maxIdle))) {
			this.#evict(oldKey, old);
		}
	}

	#evict(key: string, slot: Slot<P>): void {
		this.#slots.delete(key);
		clearTimeout(slot.idleTimer);
		// 待機中の片付けの失敗を受け取る要求は無い。
		void this.#discard(slot).catch(() => {});
	}

	async #discard(slot: Slot<P>): Promise<void> {
		const process = slot.process;
		slot.process = undefined;
		await process?.close();
	}
}

function assertOpen(slot: Readonly<{ closed: boolean }>): void {
	if (slot.closed) throw new ProcessPoolClosedError();
}
