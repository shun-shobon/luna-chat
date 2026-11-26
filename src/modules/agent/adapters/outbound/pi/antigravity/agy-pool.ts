// 会話の続き（ツールの結果を返す次の要求など）は数分以内に来ることが多い。Claude Code のプロセスの保持と同じ長さにする。
export const AGY_PROCESS_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

// プールが常駐プロセスに求めるもの。
export type PooledProcess = Readonly<{
	broken: boolean;
	close(): Promise<void>;
}>;

type Waiter = { resolve(): void; reject(error: Error): void };

type Slot<P> = {
	process: P | undefined;
	held: boolean;
	waiters: Waiter[];
	idleTimer: NodeJS.Timeout | undefined;
};

// 専有している間だけ触れる、そのキーの常駐プロセス。
export type HeldProcess<P> = Readonly<{
	// 使える常駐プロセス。壊れていれば片付けて undefined を返す。
	current(): Promise<P | undefined>;
	// 起動したプロセスを常駐させる。プールが閉じた後なら、プロセスを片付けの対象にしたうえで投げる。
	keep(process: P): void;
	discard(): Promise<void>;
}>;

class AgyProcessPoolClosedError extends Error {
	override name = "AgyProcessPoolClosedError";
	constructor() {
		super("Antigravity process pool is closed");
	}
}

function abortReason(signal: AbortSignal): Error {
	const reason: unknown = signal.reason;
	return reason instanceof Error ? reason : new Error("Antigravity request aborted");
}

// 起動条件のキーごとに agy acp を1つ常駐させ、要求を1つずつ順に通す。
export class AgyProcessPool<P extends PooledProcess> {
	readonly #slots = new Map<string, Slot<P>>();
	readonly #active = new Set<Promise<void>>();
	readonly #idleTimeoutMs: number;
	#closing: Promise<void> | undefined;

	constructor(options: Readonly<{ idleTimeoutMs: number }>) {
		this.#idleTimeoutMs = options.idleTimeoutMs;
	}

	// 順番を待つ間は中断だけを見る。時間切れは専有してから数える。前の要求が長い生成を流している間に、待っている要求を時間切れにしないため。
	async use<T>(
		key: string,
		signal: AbortSignal | undefined,
		task: (held: HeldProcess<P>) => Promise<T>,
	): Promise<T> {
		if (this.#closing !== undefined) throw new AgyProcessPoolClosedError();
		signal?.throwIfAborted();
		// 順番待ちから追う。close が、順番を得た直後でまだ動き出していない要求も待てるようにする。
		const running = this.#acquireAndRun(key, signal, task);
		const settled = running.then(
			() => {},
			() => {},
		);
		this.#active.add(settled);
		void settled.finally(() => this.#active.delete(settled));
		return await running;
	}

	// 閉じた後は新しい要求を受けず、待っている要求を失敗にする。常駐プロセスはすべて止め（使用中のものも止めて、その要求を失敗にする）、
	// 起動の途中だったものは起動の後で片付ける。使用中の要求が終わるまで待って戻る。
	close(): Promise<void> {
		this.#closing ??= this.#shutdown();
		return this.#closing;
	}

	async #shutdown(): Promise<void> {
		const slots = [...this.#slots.values()];
		const discards: Promise<void>[] = [];
		for (const slot of slots) {
			clearTimeout(slot.idleTimer);
			for (const waiter of slot.waiters.splice(0)) waiter.reject(new AgyProcessPoolClosedError());
			discards.push(this.#discard(slot));
		}
		const results = await Promise.allSettled([...discards, ...this.#active]);
		this.#slots.clear();
		const failures = results.flatMap((result): unknown[] =>
			result.status === "rejected" ? [result.reason] : [],
		);
		if (failures.length > 0) {
			throw new AggregateError(failures, "Antigravity process pool did not close cleanly");
		}
	}

	async #acquireAndRun<T>(
		key: string,
		signal: AbortSignal | undefined,
		task: (held: HeldProcess<P>) => Promise<T>,
	): Promise<T> {
		const slot = this.#slot(key);
		try {
			await this.#acquire(slot, signal);
		} catch (error) {
			this.#forgetIfUnused(key, slot);
			throw error;
		}
		try {
			if (this.#closing !== undefined) throw new AgyProcessPoolClosedError();
			return await task({
				current: async () => {
					if (slot.process?.broken ?? false) await this.#discard(slot);
					return slot.process;
				},
				keep: (process) => {
					slot.process = process;
					if (this.#closing !== undefined) throw new AgyProcessPoolClosedError();
				},
				discard: async () => {
					await this.#discard(slot);
				},
			});
		} finally {
			try {
				if (this.#closing !== undefined || (slot.process?.broken ?? false)) {
					await this.#discard(slot);
				}
			} finally {
				// 片付けに失敗しても順番は次へ渡す。渡さないと待っている要求が終わらない。
				this.#release(key, slot);
			}
		}
	}

	#slot(key: string): Slot<P> {
		const existing = this.#slots.get(key);
		if (existing !== undefined) return existing;
		const slot: Slot<P> = { process: undefined, held: false, waiters: [], idleTimer: undefined };
		this.#slots.set(key, slot);
		return slot;
	}

	#forgetIfUnused(key: string, slot: Slot<P>): void {
		if (slot.held || slot.process !== undefined || slot.waiters.length > 0) return;
		if (this.#slots.get(key) === slot) this.#slots.delete(key);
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
		if (slot.process === undefined || this.#closing !== undefined) {
			if (this.#slots.get(key) === slot) this.#slots.delete(key);
			return;
		}
		slot.idleTimer = setTimeout(() => {
			this.#expire(key, slot);
		}, this.#idleTimeoutMs);
		slot.idleTimer.unref();
	}

	#expire(key: string, slot: Slot<P>): void {
		if (slot.held) return;
		if (this.#slots.get(key) === slot) this.#slots.delete(key);
		// 待機の期限切れの片付けの失敗を受け取る要求は無い。作業ディレクトリは空なので残っても中身は漏れない。
		void this.#discard(slot).catch(() => {});
	}

	async #discard(slot: Slot<P>): Promise<void> {
		const process = slot.process;
		slot.process = undefined;
		await process?.close();
	}
}
