import {
	calculateCost,
	collapseSystemMessages,
	createAssistantMessageEventStream,
	getCurrentTools,
} from "@earendil-works/pi-ai";
import type {
	AssistantMessage,
	AssistantMessageEventStream,
	Model,
	SimpleStreamOptions,
	TextContent,
	ThinkingContent,
	TranscriptContext,
} from "@earendil-works/pi-ai";

import type { ProcessPool } from "../cli/process-pool";
import { runAntigravityGeneration } from "./agy-cli";
import type { AgyProcess } from "./agy-process";
import { buildGeminiRequest, buildUpstreamBody } from "./cloud-code";
import type { ResponsePart, StreamEnvelope, UsageMetadata } from "./cloud-code";
import { antigravitySelection } from "./model-catalog";
import type { API_ID } from "./model-catalog";

export type AntigravityRuntime = Readonly<{
	// agy の --gemini-dir。Luna 専用のログインと設定がここに入る。
	dataDir: string;
	upstream: string;
	pool: ProcessPool<AgyProcess>;
}>;

function emptyUsage(): AssistantMessage["usage"] {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function mapFinishReason(reason: string): "stop" | "length" | "error" {
	switch (reason) {
		case "STOP": {
			return "stop";
		}
		case "MAX_TOKENS": {
			return "length";
		}
		default: {
			return "error";
		}
	}
}

// Gemini の応答の部品を pi のイベントへ順に写す。pi-ai の google-generative-ai と同じ区切り方をする。
class EventTranslator {
	#current: TextContent | ThinkingContent | undefined;
	readonly #toolNames: ReadonlySet<string>;

	constructor(
		private readonly model: Model<typeof API_ID>,
		private readonly output: AssistantMessage,
		private readonly stream: AssistantMessageEventStream,
		toolNames: ReadonlySet<string>,
	) {
		this.#toolNames = toolNames;
	}

	envelope(envelope: StreamEnvelope): void {
		const response = envelope.response;
		this.output.responseId ??= response.responseId;
		const candidate = response.candidates?.[0];
		for (const part of candidate?.content?.parts ?? []) this.#part(part);
		if (candidate?.finishReason !== undefined) {
			this.output.rawStopReason = candidate.finishReason;
			const stopReason = mapFinishReason(candidate.finishReason);
			this.output.stopReason =
				stopReason === "stop" && this.output.content.some((block) => block.type === "toolCall")
					? "toolUse"
					: stopReason;
		}
		if (response.usageMetadata !== undefined) this.#usage(response.usageMetadata);
	}

	finish(): void {
		this.#closeBlock();
	}

	#index(): number {
		return this.output.content.length - 1;
	}

	#closeBlock(): void {
		const block = this.#current;
		if (block === undefined) return;
		if (block.type === "text") {
			this.stream.push({
				type: "text_end",
				contentIndex: this.#index(),
				content: block.text,
				partial: this.output,
			});
		} else {
			this.stream.push({
				type: "thinking_end",
				contentIndex: this.#index(),
				content: block.thinking,
				partial: this.output,
			});
		}
		this.#current = undefined;
	}

	#part(part: ResponsePart): void {
		if (part.text === undefined && part.functionCall === undefined) {
			throw new Error(
				`Antigravity returned an unsupported response part: ${Object.keys(part).join(", ")}`,
			);
		}
		if (part.text !== undefined)
			this.#text(part.text, part.thought ?? false, part.thoughtSignature);
		if (part.functionCall !== undefined)
			this.#functionCall(part.functionCall, part.thoughtSignature);
	}

	#text(text: string, thought: boolean, signature: string | undefined): void {
		const current = this.#current;
		if (
			current === undefined ||
			(thought ? current.type !== "thinking" : current.type !== "text")
		) {
			this.#closeBlock();
			if (thought) {
				this.#current = { type: "thinking", thinking: "" };
				this.output.content.push(this.#current);
				this.stream.push({
					type: "thinking_start",
					contentIndex: this.#index(),
					partial: this.output,
				});
			} else {
				this.#current = { type: "text", text: "" };
				this.output.content.push(this.#current);
				this.stream.push({ type: "text_start", contentIndex: this.#index(), partial: this.output });
			}
		}
		const block = this.#current;
		if (block === undefined) return;
		// 署名は同じ部品の後の差分で欠けることがある。空でない最後の値を残す。
		if (block.type === "thinking") {
			block.thinking += text;
			if (signature !== undefined && signature !== "") block.thinkingSignature = signature;
			this.stream.push({
				type: "thinking_delta",
				contentIndex: this.#index(),
				delta: text,
				partial: this.output,
			});
		} else {
			block.text += text;
			if (signature !== undefined && signature !== "") block.textSignature = signature;
			this.stream.push({
				type: "text_delta",
				contentIndex: this.#index(),
				delta: text,
				partial: this.output,
			});
		}
	}

	#functionCall(
		call: NonNullable<ResponsePart["functionCall"]>,
		signature: string | undefined,
	): void {
		this.#closeBlock();
		const id = call.id;
		// Gemini 3 以降は呼び出しごとに ID を返す。ID が無い・重複する応答は結果を対応づけられないので失敗にする。
		if (id === undefined || id === "")
			throw new Error(`Antigravity returned a call to ${call.name} without an ID`);
		if (this.output.content.some((block) => block.type === "toolCall" && block.id === id)) {
			throw new Error(`Antigravity returned a duplicate tool call ID ${id}`);
		}
		if (!this.#toolNames.has(call.name)) {
			throw new Error(`Antigravity called an unknown tool: ${call.name}`);
		}
		const toolCall = {
			type: "toolCall" as const,
			id,
			name: call.name,
			arguments: call.args ?? {},
			...(signature !== undefined && signature !== "" ? { thoughtSignature: signature } : {}),
		};
		this.output.content.push(toolCall);
		this.stream.push({ type: "toolcall_start", contentIndex: this.#index(), partial: this.output });
		this.stream.push({
			type: "toolcall_delta",
			contentIndex: this.#index(),
			delta: JSON.stringify(toolCall.arguments),
			partial: this.output,
		});
		this.stream.push({
			type: "toolcall_end",
			contentIndex: this.#index(),
			toolCall,
			partial: this.output,
		});
	}

	#usage(usage: UsageMetadata): void {
		const cached = usage.cachedContentTokenCount ?? 0;
		const thoughts = usage.thoughtsTokenCount ?? 0;
		this.output.usage = {
			input: (usage.promptTokenCount ?? 0) - cached,
			output: (usage.candidatesTokenCount ?? 0) + thoughts,
			cacheRead: cached,
			cacheWrite: 0,
			reasoning: thoughts,
			totalTokens: usage.totalTokenCount ?? 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};
		calculateCost(this.model, this.output.usage);
	}
}

export function streamAntigravity(
	model: Model<typeof API_ID>,
	context: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	runtime: AntigravityRuntime,
): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();
	const output: AssistantMessage = {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: emptyUsage(),
		stopReason: "pending",
		timestamp: Date.now(),
	};

	void (async () => {
		try {
			const selection = antigravitySelection(model.id, options?.reasoning);
			const gemini = buildGeminiRequest(model, context, selection, options);
			const toolNames = new Set(
				getCurrentTools(collapseSystemMessages(context).messages).map((tool) => tool.name),
			);
			const translator = new EventTranslator(model, output, stream, toolNames);
			stream.push({ type: "start", partial: output });
			const report = await runAntigravityGeneration({
				dataDir: runtime.dataDir,
				upstream: runtime.upstream,
				pool: runtime.pool,
				env: options?.env,
				signal: options?.signal,
				timeoutMs: options?.timeoutMs,
				selection,
				buildBody: (cli) => buildUpstreamBody(cli, gemini),
				onResponse: (status) => {
					void options?.onResponse?.({ status, headers: {} }, model);
				},
				onEnvelope: (envelope) => {
					translator.envelope(envelope);
				},
			});
			translator.finish();
			output.providerThinkingLevel = selection.configThought;
			output.diagnostics = [
				{
					type: "antigravity.relay",
					timestamp: Date.now(),
					details: {
						checkpoints: report.checkpoints,
						duplicateGenerations: report.duplicateGenerations,
					},
				},
			];
			const stopReason = output.stopReason;
			if (stopReason === "pending")
				throw new Error("Antigravity stream ended without a finish reason");
			if (stopReason === "error" || stopReason === "aborted") {
				throw new Error(`Antigravity stopped with: ${output.rawStopReason ?? "unknown"}`);
			}
			stream.push({ type: "done", reason: stopReason, message: output });
			stream.end();
		} catch (error) {
			output.stopReason = (options?.signal?.aborted ?? false) ? "aborted" : "error";
			output.errorMessage = error instanceof Error ? error.message : String(error);
			stream.push({ type: "error", reason: output.stopReason, error: output });
			stream.end();
		}
	})();

	return stream;
}
