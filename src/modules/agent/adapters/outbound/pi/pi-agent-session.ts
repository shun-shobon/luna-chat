import { Agent } from "@earendil-works/pi-agent-core";
import type {
	AgentEvent,
	AgentMessage,
	AgentRequestUpdate,
	AgentTool as PiAgentTool,
	PrepareRequestContext,
	StreamFn,
} from "@earendil-works/pi-agent-core";
import {
	cleanupSessionResources,
	createInitialSystemMessage,
	toToolDeclaration,
} from "@earendil-works/pi-ai";
import type { Api, Message, Model, Models, SystemMessage } from "@earendil-works/pi-ai";
import { shouldCompact } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

import type { LoggerPort } from "../../../../observability/ports/logger-port";
import type {
	AgentInputMessage,
	AgentRunFailureReason,
	AgentRunResult,
	AgentSession,
	AgentSessionActivity,
	AgentSessionPhase,
	AgentSessionSpec,
	AgentSessionStatus,
	ModelSelection,
} from "../../../ports/outbound/agent-session-port";
import { createLunaInputMessage, toLlmMessages } from "./luna-input-message";
import {
	applyCompaction,
	createCompactionState,
	findLastPromptUsage,
	selectCutIndex,
} from "./pi-compaction";
import type { CompactionState } from "./pi-compaction";
import {
	classifyAgentError,
	EMPTY_REQUEST_FAILURE_SIGNALS,
	parseProviderErrorEvent,
} from "./pi-error-classification";
import type { RequestFailureSignals } from "./pi-error-classification";
import { createSectionUpdate } from "./pi-prompt-sections";
import type { TranscriptWriter } from "./pi-transcript";
import type { RestoredConversation } from "./pi-transcript-restore";

const FAST_SERVICE_TIER = "priority";
// openai-codex のリクエスト本文。知らない項目はそのまま送り返し、service_tier だけを足す。
const RequestPayloadSchema = z.looseObject({});

export type PiCompactionSettings = Readonly<{
	reserveTokens: number;
	keepRecentTokens: number;
}>;

// pi は引数をスキーマで検証してから execute へ渡すため、ツールごとの引数型を混ぜて持てる AgentTool<any> で受ける（pi-agent-core の AgentState.tools と同じ）。
export type AnyPiAgentTool = PiAgentTool<any>;

export type HarnessBackground = Readonly<{
	count(): number;
	stopAll(): Promise<void>;
}>;

export type HarnessBackgroundListener = Readonly<{
	// 終了したバックグラウンド実行の background_exit 入力。止めたものには呼ばない。
	exited(message: AgentInputMessage): void;
	// 通知を出さずに止まった時に呼ぶ。
	stopped(): void;
}>;

export type HarnessToolSet = Readonly<{
	tools: readonly AnyPiAgentTool[];
	background: HarnessBackground;
	dispose(): Promise<void>;
}>;

export class SessionClosedError extends Error {
	constructor(sessionId: string) {
		super(`Agent session is closed: ${sessionId}`);
		this.name = "SessionClosedError";
	}
}

export class SessionBusyError extends Error {
	constructor(sessionId: string) {
		super(`Agent session is already running: ${sessionId}`);
		this.name = "SessionBusyError";
	}
}

export function resolveModel(models: Models, selection: ModelSelection): Model<Api> {
	const model = models.getModel(selection.provider, selection.model);
	if (model === undefined) {
		throw new Error(`Unknown model: ${selection.provider}/${selection.model}`);
	}
	return model;
}

export type PiAgentSessionInput = Readonly<{
	id: string;
	spec: AgentSessionSpec;
	tools: readonly AnyPiAgentTool[];
	harness: HarnessToolSet;
	models: Models;
	retryDelaysMs: readonly number[];
	requestTimeoutMs: number;
	compaction: PiCompactionSettings;
	transcript: TranscriptWriter;
	// 記録から開き直す時の会話。なければ空の会話で開く。
	restored: RestoredConversation | undefined;
	logger: LoggerPort;
	now(): Date;
	onRunCompleted(): void;
	onRunFailed(reason: AgentRunFailureReason, message: string): void;
	onClosed(sessionId: string): void;
}>;

export class PiAgentSession implements AgentSession {
	readonly id: string;
	readonly #agent: Agent;
	readonly #compactionSettings: PiCompactionSettings;
	readonly #harness: HarnessToolSet;
	readonly #input: PiAgentSessionInput;
	readonly #logger: LoggerPort;
	readonly #models: Models;
	readonly #spec: AgentSessionSpec;
	readonly #transcript: TranscriptWriter;

	#abortRequested = false;
	#activityListeners: Array<(activity: AgentSessionActivity) => void> = [];
	#backgroundWaiters: Array<(arrived: boolean) => void> = [];
	#closed = false;
	#compaction: CompactionState | undefined;
	// 圧縮した後も直前の assistant の usage は大きいままなので、同じ usage で二度圧縮しないよう覚えておく。
	#compactionCheckedUsage: AgentMessage | undefined;
	#modelSelection: ModelSelection;
	// 実行していない間に届いた完了通知。次の run の入力の前に入れる。
	#pendingBackground: AgentInputMessage[] = [];
	#phase: AgentSessionPhase = "idle";
	#phaseSince: string;
	#retries = 0;
	#retryWait: { cancel(): void } | undefined;
	#runSettled: Promise<void> | undefined;
	#running = false;
	#signals: RequestFailureSignals = EMPTY_REQUEST_FAILURE_SIGNALS;

	constructor(input: PiAgentSessionInput) {
		this.id = input.id;
		this.#input = input;
		this.#compactionSettings = input.compaction;
		this.#harness = input.harness;
		this.#logger = input.logger;
		this.#models = input.models;
		this.#spec = input.spec;
		this.#transcript = input.transcript;
		this.#modelSelection = input.spec.model;
		this.#phaseSince = input.now().toISOString();

		this.#agent = new Agent({
			initialState: {
				messages: [createSystemMessage(input.spec, input.tools)],
				model: resolveModel(input.models, input.spec.model),
				thinkingLevel: input.spec.model.thinking,
				tools: [...input.tools],
			},
			convertToLlm: toLlmMessages,
			transformContext: (messages) => Promise.resolve(this.#transformContext(messages)),
			streamFn: this.#streamFn,
			prepareNextTurnWithContext: ({ context }) =>
				Promise.resolve({ messages: this.#sectionUpdates(context.messages) }),
			prepareRequest: (request) => Promise.resolve(this.#prepareRequest(request)),
			steeringMode: "all",
			followUpMode: "all",
			// openai-codex では prompt_cache_key と WebSocket の接続キーを兼ねるため、セッションの間は変えない。
			sessionId: input.id,
		});
		this.#agent.subscribe((event) => {
			this.#recordEvent(event);
		});

		this.#transcript.append({
			type: input.restored === undefined ? "session_open" : "session_restore",
			at: this.#phaseSince,
			sessionId: this.id,
			kind: input.spec.kind,
			label: input.spec.label,
			model: input.spec.model,
		});
		// 先頭の system には message_end が出ないため、開いた時点で書く。
		for (const message of this.#agent.state.messages) {
			this.#transcript.append({ type: "message", at: this.#phaseSince, message });
		}
		if (input.restored !== undefined) {
			this.#agent.state.messages = [...this.#agent.state.messages, ...input.restored.messages];
			const compaction = input.restored.compaction;
			if (compaction !== undefined) {
				this.#compaction = this.#createCompaction(
					this.#agent.state.messages,
					compaction.firstKeptMessage,
					compaction.at,
				);
			}
		}
	}

	async run(messages: readonly AgentInputMessage[]): Promise<AgentRunResult> {
		this.#assertOpen();
		if (this.#running) {
			throw new SessionBusyError(this.id);
		}
		const input = [...this.#pendingBackground, ...messages];
		if (input.length === 0) {
			throw new Error(`Agent run requires input: ${this.id}`);
		}
		this.#pendingBackground = [];
		this.#running = true;
		const settled = Promise.withResolvers<void>();
		this.#runSettled = settled.promise;
		try {
			return await this.#execute(input);
		} finally {
			this.#running = false;
			if (!this.#closed) {
				this.#setPhase("idle");
			}
			settled.resolve();
		}
	}

	steer(message: AgentInputMessage): void {
		this.#assertOpen();
		this.#agent.steer(createLunaInputMessage(message, this.#input.now().getTime()));
	}

	observe(listener: (activity: AgentSessionActivity) => void): void {
		this.#activityListeners.push(listener);
	}

	hasBackground(): boolean {
		return this.#pendingBackground.length > 0 || this.#harness.background.count() > 0;
	}

	waitForBackground(): Promise<boolean> {
		if (this.#pendingBackground.length > 0) {
			return Promise.resolve(true);
		}
		if (this.#closed || this.#harness.background.count() === 0) {
			return Promise.resolve(false);
		}
		return new Promise((resolve) => {
			this.#backgroundWaiters.push(resolve);
		});
	}

	async stopBackground(): Promise<void> {
		this.#pendingBackground = [];
		await this.#harness.background.stopAll();
		this.onBackgroundStopped();
	}

	// 汎用ツールのバックグラウンド実行が終了した時に呼ばれる。
	// 実行中かどうかは run の持ち主ではなくここで判定し、run の完了直後に届いた通知を取りこぼさない。
	onBackgroundExit(message: AgentInputMessage): void {
		if (this.#closed) {
			return;
		}
		this.#notifyActivity({ kind: "background_exit" });
		if (this.#running) {
			this.steer(message);
			return;
		}
		this.#pendingBackground.push(message);
		this.#settleBackgroundWaiters(true);
	}

	onBackgroundStopped(): void {
		if (this.#pendingBackground.length === 0 && this.#harness.background.count() === 0) {
			this.#settleBackgroundWaiters(false);
		}
	}

	// web_run と image_gen が直近の会話を参照するため、LLMへ送る形の履歴を返す。
	llmMessages(): Message[] {
		return toLlmMessages(this.#agent.state.messages);
	}

	async abort(): Promise<void> {
		if (!this.#running) {
			return;
		}
		this.#abortRequested = true;
		this.#retryWait?.cancel();
		this.#agent.abort();
		await this.#runSettled;
	}

	setModel(selection: ModelSelection): void {
		this.#assertOpen();
		const model = resolveModel(this.#models, selection);
		// 実行中でも次のリクエストから効くよう、prepareRequest で state の値を毎回渡している。
		this.#agent.state.model = model;
		this.#agent.state.thinkingLevel = selection.thinking;
		this.#modelSelection = selection;
		this.#transcript.append({
			type: "model_change",
			at: this.#input.now().toISOString(),
			model: selection,
		});
	}

	async close(): Promise<void> {
		if (this.#closed) {
			return;
		}
		this.#closed = true;
		await this.abort();
		this.#setPhase("closed");
		this.#settleBackgroundWaiters(false);
		cleanupSessionResources(this.id);
		try {
			await this.#transcript.flush();
			await this.#harness.dispose();
		} finally {
			this.#input.onClosed(this.id);
		}
	}

	status(): AgentSessionStatus {
		return {
			id: this.id,
			kind: this.#spec.kind,
			label: this.#spec.label,
			model: this.#modelSelection,
			phase: this.#phase,
			phaseSince: this.#phaseSince,
			retries: this.#retries,
		};
	}

	async #execute(messages: readonly AgentInputMessage[]): Promise<AgentRunResult> {
		this.#abortRequested = false;
		this.#retries = 0;
		this.#signals = EMPTY_REQUEST_FAILURE_SIGNALS;
		this.#setPhase("running");

		const timestamp = this.#input.now().getTime();
		await this.#agent.prompt([
			...this.#sectionUpdates(this.#agent.state.messages),
			...messages.map((message) => createLunaInputMessage(message, timestamp)),
		]);

		let transientAttempts = 0;
		while (true) {
			const last = this.#agent.state.messages.at(-1);
			if (
				this.#isAbortRequested() ||
				(last?.role === "assistant" && last.stopReason === "aborted")
			) {
				return { status: "aborted" };
			}
			if (last?.role !== "assistant" || last.stopReason !== "error") {
				// 最後のリクエストの後に steer されたものはキューに残るので、この run の中で続けて処理する。
				if (this.#agent.hasQueuedMessages()) {
					await this.#agent.continue();
					continue;
				}
				this.#input.onRunCompleted();
				return { status: "completed", finalText: extractFinalText(last) };
			}

			const errorMessage = last.errorMessage ?? "unknown error";
			const kind = classifyAgentError(last, this.#signals);
			if (kind !== "transient") {
				return this.#fail(kind, errorMessage);
			}
			const delayMs = this.#input.retryDelaysMs[transientAttempts];
			if (delayMs === undefined) {
				return this.#fail("transient_exhausted", errorMessage);
			}
			transientAttempts += 1;
			this.#retries += 1;
			this.#logger.warn("agent.pi.retry_scheduled", {
				attempt: transientAttempts,
				delayMs,
				error: errorMessage,
				sessionId: this.id,
			});
			if (!(await this.#waitForRetry(delayMs))) {
				return { status: "aborted" };
			}
			// error の assistant を残したまま continue すると、最後が assistant なので pi が受け付けない。
			this.#agent.state.messages = this.#agent.state.messages.slice(
				0,
				this.#agent.state.messages.lastIndexOf(last),
			);
			this.#signals = EMPTY_REQUEST_FAILURE_SIGNALS;
			this.#setPhase("running");
			await this.#agent.continue();
		}
	}

	#settleBackgroundWaiters(arrived: boolean): void {
		for (const resolve of this.#backgroundWaiters.splice(0)) {
			resolve(arrived);
		}
	}

	#fail(reason: AgentRunFailureReason, message: string): AgentRunResult {
		this.#logger.warn("agent.pi.run_failed", {
			error: message,
			reason,
			sessionId: this.id,
		});
		this.#input.onRunFailed(reason, message);
		return { status: "failed", reason, message };
	}

	#waitForRetry(delayMs: number): Promise<boolean> {
		if (this.#abortRequested) {
			return Promise.resolve(false);
		}
		this.#setPhase("retry_wait");
		return new Promise<boolean>((resolve) => {
			const timer = setTimeout(() => {
				this.#retryWait = undefined;
				resolve(true);
			}, delayMs);
			this.#retryWait = {
				cancel: () => {
					clearTimeout(timer);
					this.#retryWait = undefined;
					resolve(false);
				},
			};
		});
	}

	readonly #streamFn: StreamFn = (model, context, options) => {
		this.#signals = EMPTY_REQUEST_FAILURE_SIGNALS;
		return this.#models.streamSimple(model, context, {
			...options,
			timeoutMs: this.#input.requestTimeoutMs,
			// 再試行はこのセッションが待機時間の列に従って行う。pi-ai 側でも重ねると待ち時間が読めなくなる。
			maxRetries: 0,
			onPayload: async (payload, payloadModel) => {
				const next = (await options?.onPayload?.(payload, payloadModel)) ?? payload;
				if (!this.#spec.fastMode()) return next;
				return { ...RequestPayloadSchema.parse(next), service_tier: FAST_SERVICE_TIER };
			},
			onResponse: async (response, responseModel) => {
				this.#signals = { ...this.#signals, httpStatus: response.status };
				await options?.onResponse?.(response, responseModel);
			},
			onProviderStreamEvent: async (raw, eventModel) => {
				const event = parseProviderErrorEvent(raw);
				if (event !== undefined) {
					this.#signals = {
						...this.#signals,
						providerErrorStatus: event.status ?? this.#signals.providerErrorStatus,
						providerErrorCode: event.code ?? this.#signals.providerErrorCode,
					};
				}
				await options?.onProviderStreamEvent?.(raw, eventModel);
			},
		});
	};

	#prepareRequest(request: PrepareRequestContext): AgentRequestUpdate {
		this.#compactIfNeeded(request.context.messages);
		return { model: this.#agent.state.model, thinkingLevel: this.#agent.state.thinkingLevel };
	}

	// 先頭の system は書き換えず末尾に足し、そこまでのプロンプトキャッシュを保つ。
	#sectionUpdates(messages: readonly AgentMessage[]): AgentMessage[] {
		const update = createSectionUpdate(
			messages,
			this.#spec.promptSections(),
			this.#input.now().getTime(),
		);
		return update === undefined ? [] : [update];
	}

	// 圧縮を重ねても引き継ぎが劣化しないよう、前回の引き継ぎではなく元のメッセージから毎回作り直す。
	#compactIfNeeded(messages: readonly AgentMessage[]): void {
		const usage = findLastPromptUsage(messages);
		if (usage === undefined) {
			return;
		}
		const usageMessage = messages[usage.index];
		if (
			usageMessage === this.#compactionCheckedUsage ||
			!shouldCompact(usage.tokens, this.#agent.state.model.contextWindow, {
				enabled: true,
				...this.#compactionSettings,
			})
		) {
			return;
		}
		this.#compactionCheckedUsage = usageMessage;
		const cutIndex = selectCutIndex(
			messages,
			this.#compaction,
			this.#compactionSettings.keepRecentTokens,
		);
		const firstKeptMessage = cutIndex === undefined ? undefined : messages[cutIndex];
		if (cutIndex === undefined || firstKeptMessage === undefined) {
			this.#logger.warn("agent.pi.compaction_skipped", {
				sessionId: this.id,
				tokens: usage.tokens,
			});
			return;
		}

		const at = this.#input.now();
		this.#compaction = this.#createCompaction(messages, firstKeptMessage, at.getTime());
		this.#transcript.append({
			type: "compaction",
			at: at.toISOString(),
			firstKeptIndex: cutIndex,
			tokensBefore: usage.tokens,
		});
		this.#logger.info("agent.pi.compaction_completed", {
			firstKeptIndex: cutIndex,
			sessionId: this.id,
			tokensBefore: usage.tokens,
		});
	}

	#createCompaction(
		messages: readonly AgentMessage[],
		firstKeptMessage: AgentMessage,
		timestamp: number,
	): CompactionState {
		return createCompactionState({
			messages,
			firstKeptMessage,
			transcriptPath: this.#transcript.filePath,
			timestamp,
		});
	}

	#transformContext(messages: AgentMessage[]): AgentMessage[] {
		if (this.#compaction === undefined) {
			return messages;
		}
		const compacted = applyCompaction(messages, this.#compaction);
		if (compacted === undefined) {
			// 記録から消すのは末尾の error だけで、切り口には選ばれないため起きないはず。
			throw new Error(`Compaction cut point is missing from the transcript: ${this.id}`);
		}
		return compacted;
	}

	#notifyActivity(activity: AgentSessionActivity): void {
		for (const listener of this.#activityListeners) {
			listener(activity);
		}
	}

	#recordEvent(event: AgentEvent): void {
		if (event.type === "tool_execution_start") {
			this.#notifyActivity({ kind: "tool_call", toolName: event.toolName });
			return;
		}
		if (event.type !== "message_end") {
			return;
		}
		this.#transcript.append({
			type: "message",
			at: this.#input.now().toISOString(),
			message: event.message,
		});
		// pi-ai は WebSocket から SSE への切り替えなど、成功した応答の裏で起きた障害を diagnostics にだけ残す。
		// claude-code は再生用の状態や使用枠も diagnostics に載せるため、障害を伴うものだけを記録する。
		if (event.message.role === "assistant") {
			for (const diagnostic of event.message.diagnostics ?? []) {
				if (diagnostic.error === undefined) {
					continue;
				}
				this.#logger.warn("agent.pi.provider_diagnostic", {
					details: diagnostic.details,
					error: diagnostic.error.message,
					sessionId: this.id,
					type: diagnostic.type,
				});
			}
		}
	}

	#setPhase(phase: AgentSessionPhase): void {
		if (this.#phase === phase) {
			return;
		}
		this.#phase = phase;
		this.#phaseSince = this.#input.now().toISOString();
	}

	// await をまたいで abort() が書き換えるため、フィールドを直接読むと型の絞り込みで常に false と扱われる。
	#isAbortRequested(): boolean {
		return this.#abortRequested;
	}

	#assertOpen(): void {
		if (this.#closed) {
			throw new SessionClosedError(this.id);
		}
	}
}

function createSystemMessage(
	spec: AgentSessionSpec,
	tools: readonly AnyPiAgentTool[],
): SystemMessage {
	const message = createInitialSystemMessage(spec.systemPrompt, tools.map(toToolDeclaration));
	if (message === undefined) throw new Error("Agent session needs a system prompt");
	return { ...message, sections: spec.promptSections() };
}

function extractFinalText(message: AgentMessage | undefined): string | null {
	if (message?.role !== "assistant") {
		return null;
	}
	const text = message.content
		.flatMap((block) => (block.type === "text" ? [block.text] : []))
		.join("\n");
	return text === "" ? null : text;
}
