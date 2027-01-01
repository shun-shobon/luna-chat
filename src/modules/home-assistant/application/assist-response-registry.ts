export type AssistOutcome =
	| Readonly<{ kind: "response"; speech: string | null; continueConversation: boolean }>
	| Readonly<{ kind: "failed" }>;

export class AssistResponseRegistry {
	readonly #pending = new Map<string, (outcome: AssistOutcome) => void>();
	readonly #answering = new Set<string>();

	register(requestId: string): Promise<AssistOutcome> {
		return new Promise<AssistOutcome>((resolve) => {
			this.#pending.set(requestId, resolve);
		});
	}

	// 応答待ちであることを確かめてから perform を実行し、成功したら応答する。失敗したら応答待ちに戻す。
	async respond(
		requestId: string,
		answer: Readonly<{ speech: string; continueConversation: boolean }>,
		perform: () => Promise<void>,
	): Promise<void> {
		this.#requireWaiting(requestId);
		this.#answering.add(requestId);
		try {
			await perform();
		} finally {
			this.#answering.delete(requestId);
		}
		const resolve = this.#requireWaiting(requestId);
		this.#pending.delete(requestId);
		resolve({ kind: "response", ...answer });
	}

	complete(requestId: string, succeeded: boolean): void {
		const resolve = this.#pending.get(requestId);
		if (resolve === undefined) return;
		this.#pending.delete(requestId);
		resolve(
			succeeded
				? { kind: "response", speech: null, continueConversation: false }
				: { kind: "failed" },
		);
	}

	#requireWaiting(requestId: string): (outcome: AssistOutcome) => void {
		const resolve = this.#pending.get(requestId);
		if (resolve === undefined || this.#answering.has(requestId)) {
			throw new Error(`Assist request is not waiting for a response: ${requestId}.`);
		}
		return resolve;
	}

	failAll(): void {
		for (const requestId of this.#pending.keys()) this.complete(requestId, false);
	}
}
