import { randomUUID } from "node:crypto";

import { cleanupSessionResources, normalizeContext } from "@earendil-works/pi-ai";
import type {
	Api,
	Message,
	Model,
	Models,
	SimpleStreamOptions,
	TranscriptContext,
} from "@earendil-works/pi-ai";

import type {
	ModelStream,
	ModelStreamEvent,
	ModelStreamPort,
	ModelStreamSpec,
} from "../../../ports/outbound/model-stream-port";
import { PROVIDER_ID as CLAUDE_CODE_PROVIDER_ID } from "./claude-code/model-catalog";
import type { PrepareRequest } from "./cli/provider";
import { resolveModel } from "./pi-agent-session";

type PiModelStreamsOptions = Readonly<{
	models: Models;
	prepareRequest: PrepareRequest;
	requestTimeoutMs: number;
}>;

export class PiModelStreams implements ModelStreamPort {
	constructor(private readonly options: PiModelStreamsOptions) {}

	open(spec: ModelStreamSpec): ModelStream {
		return new PiModelStream(this.options, spec);
	}
}

class PiModelStream implements ModelStream {
	readonly #model: Model<Api>;
	// 次の要求に使うセッションID。
	#sessionId = randomUUID();

	constructor(
		private readonly options: PiModelStreamsOptions,
		private readonly spec: ModelStreamSpec,
	) {
		this.#model = resolveModel(options.models, spec.model);
		this.#prepare();
	}

	async *stream(prompt: string, signal: AbortSignal): AsyncIterable<ModelStreamEvent> {
		const sessionId = this.#sessionId;
		// 要求は毎回独立していて、Claude Code のプロセスは前の要求の続きしか受けられない。
		// 要求ごとにセッションを分け、今の要求が流れている間に次の要求の分を用意する。
		const separate = this.#model.provider === CLAUDE_CODE_PROVIDER_ID;
		if (separate) {
			this.#sessionId = randomUUID();
			this.#prepare();
		}
		try {
			yield* this.#request(sessionId, prompt, signal);
		} finally {
			if (separate) cleanupSessionResources(sessionId);
		}
	}

	async close(): Promise<void> {
		cleanupSessionResources(this.#sessionId);
		await Promise.resolve();
	}

	#prepare(): void {
		this.options.prepareRequest(
			this.#model,
			this.#context([]),
			this.#streamOptions(this.#sessionId),
		);
	}

	async *#request(
		sessionId: string,
		prompt: string,
		signal: AbortSignal,
	): AsyncIterable<ModelStreamEvent> {
		const events = this.options.models.streamSimple(
			this.#model,
			this.#context([{ role: "user", content: prompt, timestamp: Date.now() }]),
			{
				...this.#streamOptions(sessionId),
				signal,
				// 返事は待てないので、失敗したら呼び出し側で打ち切る。
				maxRetries: 0,
			},
		);
		for await (const event of events) {
			if (event.type === "text_delta") {
				yield { type: "text", delta: event.delta };
			} else if (event.type === "toolcall_end") {
				yield { type: "tool_call", name: event.toolCall.name, arguments: event.toolCall.arguments };
			} else if (event.type === "error") {
				signal.throwIfAborted();
				throw new Error(event.error.errorMessage ?? `model stream ended with ${event.reason}`);
			}
		}
	}

	#context(messages: Message[]): TranscriptContext {
		return normalizeContext({
			systemPrompt: this.spec.systemPrompt,
			messages,
			tools: this.spec.tools.map((tool) => ({
				name: tool.name,
				description: tool.description,
				parameters: tool.parameters,
			})),
		});
	}

	#streamOptions(sessionId: string): SimpleStreamOptions {
		const { thinking } = this.spec.model;
		return {
			sessionId,
			timeoutMs: this.options.requestTimeoutMs,
			...(thinking === "off" ? {} : { reasoning: thinking }),
		};
	}
}
