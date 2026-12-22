import type { LoggerPort } from "../../../../observability/ports/logger-port";
import type { ProviderUsage, UsageProvider } from "../../../ports/outbound/agent-session-port";

type UsagePollerInput = Readonly<{
	provider: UsageProvider;
	fetch: (signal: AbortSignal) => Promise<ProviderUsage>;
	intervalMs: number;
	logger: LoggerPort;
	onUsage: (usage: ProviderUsage) => void;
	onError: (message: string) => void;
}>;

// 1つの提供元の使用枠を定期的に取得する。提供元ごとに分け、遅い取得や失敗をほかの提供元へ広げない。
export class UsagePoller {
	readonly #controller = new AbortController();
	#timer: NodeJS.Timeout | undefined;
	#running: Promise<void> | undefined;

	constructor(private readonly input: UsagePollerInput) {}

	start(): void {
		this.#tick();
	}

	async stop(): Promise<void> {
		this.#controller.abort();
		clearTimeout(this.#timer);
		this.#timer = undefined;
		await this.#running;
	}

	#tick(): void {
		if (this.#controller.signal.aborted) return;
		this.#running = this.#poll().finally(() => {
			if (this.#controller.signal.aborted) return;
			this.#timer = setTimeout(() => this.#tick(), this.input.intervalMs);
		});
	}

	async #poll(): Promise<void> {
		try {
			const usage = await this.input.fetch(this.#controller.signal);
			if (this.#controller.signal.aborted) return;
			this.input.onUsage(usage);
		} catch (error: unknown) {
			if (this.#controller.signal.aborted) return;
			this.input.logger.warn("agent.usage_fetch_failed", { error, provider: this.input.provider });
			this.input.onError(error instanceof Error ? error.message : String(error));
		}
	}
}
