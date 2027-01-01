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
	isContextOverflow,
	normalizeContext,
	toToolDeclaration,
} from "@earendil-works/pi-ai";
import type {
	Api,
	AssistantMessage,
	Message,
	Model,
	Models,
	SystemMessage,
} from "@earendil-works/pi-ai";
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
import type { PrepareRequest } from "./cli/provider";
import { createLunaInputMessage, toLlmMessages } from "./luna-input-message";
import {
	applyCompaction,
	countConversationTokens,
	createCompactionState,
	dropOldestToFit,
	exceedsCompactionThreshold,
	findLastReply,
	findUnreadIndex,
	measureTokenScale,
	selectCutIndex,
} from "./pi-compaction";
import type { CompactionState } from "./pi-compaction";
import { createSummaryRequest, readSummary } from "./pi-compaction-summary";
import {
	classifyAgentError,
	EMPTY_REQUEST_FAILURE_SIGNALS,
	parseProviderErrorEvent,
} from "./pi-error-classification";
import type { RequestFailureSignals } from "./pi-error-classification";
import { createSectionUpdate } from "./pi-prompt-sections";
import type { TranscriptWriter } from "./pi-transcript";
import type { RestoredConversation } from "./pi-transcript-restore";
import type { RunningSubagent } from "./subagent-pool";

const FAST_SERVICE_TIER = "priority";
// openai-codex のリクエスト本文。知らない項目はそのまま送り返し、service_tier だけを足す。
const RequestPayloadSchema = z.looseObject({});

export type PiCompactionSettings = Readonly<{
	minReserveTokens: number;
	keepRecentTokens: number;
	// 要約を頼む時に、要約の出力のために空けておく量。
	summaryTokens: number;
}>;

// pi は引数をスキーマで検証してから execute へ渡すため、ツールごとの引数型を混ぜて持てる AgentTool<any> で受ける（pi-agent-core の AgentState.tools と同じ）。
export type AnyPiAgentTool = PiAgentTool<any>;

export type HarnessBackground = Readonly<{
	count(): number;
	stopAll(): Promise<void>;
}>;

export type HarnessBackgroundListener = Readonly<{
	// 終了したバックグラウンド実行の background_exit か subagent_result の入力。止めたものには呼ばない。
	exited(message: AgentInputMessage): void;
	// 通知を出さずに止まった時に呼ぶ。
	stopped(): void;
}>;

export type HarnessToolSet = Readonly<{
	tools: readonly AnyPiAgentTool[];
	// シェルのバックグラウンド実行とサブエージェントを合わせたもの。
	background: HarnessBackground;
	runningSubagents(): readonly RunningSubagent[];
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
	prepareRequest: PrepareRequest;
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
	// 圧縮した後も最後の応答の usage は大きいままなので、同じ応答で二度圧縮しないよう覚えておく。
	#compactedReply: AssistantMessage | undefined;
	// この応答の次のリクエストが文脈長の超過で断られた。基準に届いていなくても圧縮する。
	#overflowReply: AssistantMessage | undefined;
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
	// 次のリクエストに入る入力へ、サブエージェントの状況をもう添えたか。
	#subagentStatusAttached = false;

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
			prepareRequest: (request, signal) => this.#prepareRequest(request, signal),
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
			...input.spec.subagentOrigin,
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
					compaction.summary,
					compaction.at,
				);
				this.#compactedReply = compaction.lastReply;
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
		input.push(...this.#takeSubagentStatus());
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
		const timestamp = this.#input.now().getTime();
		for (const input of [message, ...this.#takeSubagentStatus()]) {
			this.#agent.steer(createLunaInputMessage(input, timestamp));
		}
	}

	runningSubagents(): readonly RunningSubagent[] {
		return this.#harness.runningSubagents();
	}

	// 最後の、本文のある発言。エラーで途切れた応答の本文も含む。
	lastText(): string | null {
		for (const message of this.#agent.state.messages.toReversed()) {
			const text = extractFinalText(message);
			if (text != null) return text;
		}
		return null;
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

	prepare(): void {
		if (this.#closed || this.#running) {
			return;
		}
		const { thinkingLevel } = this.#agent.state;
		this.#input.prepareRequest(
			resolveModel(this.#models, this.#modelSelection),
			normalizeContext({ messages: this.#toSentMessages(this.#agent.state.messages) }),
			{
				sessionId: this.id,
				timeoutMs: this.#input.requestTimeoutMs,
				...(thinkingLevel === "off" ? {} : { reasoning: thinkingLevel }),
			},
		);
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

			if (this.#shouldCompactAfterOverflow(last)) {
				this.#dropFailedReply(last);
				await this.#agent.continue();
				continue;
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
			this.#dropFailedReply(last);
			this.#signals = EMPTY_REQUEST_FAILURE_SIGNALS;
			this.#setPhase("running");
			await this.#agent.continue();
		}
	}

	// 同じ応答の次で二度断られたら、圧縮しても収まらないとみなす。
	#shouldCompactAfterOverflow(failed: AssistantMessage): boolean {
		const reply = findLastReply(this.#agent.state.messages);
		if (
			!isContextOverflow(failed) ||
			reply === undefined ||
			reply === this.#compactedReply ||
			reply === this.#overflowReply
		) {
			return false;
		}
		this.#overflowReply = reply;
		return true;
	}

	// error の assistant を残したまま continue すると、最後が assistant なので pi が受け付けない。
	#dropFailedReply(failed: AssistantMessage): void {
		this.#agent.state.messages = this.#agent.state.messages.slice(
			0,
			this.#agent.state.messages.lastIndexOf(failed),
		);
	}

	#takeSubagentStatus(): readonly AgentInputMessage[] {
		const running = this.#harness.runningSubagents();
		if (running.length === 0 || this.#subagentStatusAttached) return [];
		this.#subagentStatusAttached = true;
		const now = this.#input.now().getTime();
		const status = running.map(({ id, agent, title, startedAt, toolCalls, lastTool }) => ({
			id,
			agent,
			title,
			elapsedSeconds: Math.round((now - Date.parse(startedAt)) / 1000),
			toolCalls,
			lastTool,
		}));
		return [{ kind: "subagent_status", text: JSON.stringify(status) }];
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

	async #prepareRequest(
		request: PrepareRequestContext,
		signal: AbortSignal | undefined,
	): Promise<AgentRequestUpdate> {
		// 圧縮を待つ間に届いた入力は次のリクエストに入るため、待つ前に戻す。
		this.#subagentStatusAttached = false;
		await this.#compactIfNeeded(request.context.messages, signal);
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

	async #compactIfNeeded(
		messages: readonly AgentMessage[],
		signal: AbortSignal | undefined,
	): Promise<void> {
		const reply = findLastReply(messages);
		if (reply === undefined || reply === this.#compactedReply) {
			return;
		}
		const tokens = countConversationTokens(reply);
		const model = resolveModel(this.#models, this.#modelSelection);
		const { keepRecentTokens, minReserveTokens, summaryTokens } = this.#compactionSettings;
		if (
			reply !== this.#overflowReply &&
			!exceedsCompactionThreshold(tokens, model.contextWindow, minReserveTokens)
		) {
			return;
		}

		const sent = this.#toSentMessages(messages.slice(0, messages.indexOf(reply) + 1));
		const tokenScale = measureTokenScale(sent, tokens);
		const cutIndex = selectCutIndex(messages, this.#compaction, keepRecentTokens / tokenScale);
		const firstKeptMessage = cutIndex === undefined ? undefined : messages[cutIndex];
		if (cutIndex === undefined || firstKeptMessage === undefined) {
			this.#compactedReply = reply;
			this.#logger.warn("agent.pi.compaction_skipped", { sessionId: this.id, tokens });
			return;
		}

		this.#setPhase("compacting");
		try {
			const source = dropOldestToFit({
				messages: this.#toSentMessages(messages.slice(0, findUnreadIndex(messages))),
				handoffMessage: this.#compaction?.handoffMessage,
				maxTokens: model.contextWindow - summaryTokens,
				tokenScale,
			});
			const summaryReply = await this.#requestSummary(model, source, signal);
			const summary = readSummary(summaryReply);

			const at = this.#input.now();
			this.#compaction = this.#createCompaction(messages, firstKeptMessage, summary, at.getTime());
			this.#compactedReply = reply;
			this.#transcript.append({
				type: "compaction",
				at: at.toISOString(),
				firstKeptIndex: cutIndex,
				summary,
				tokensBefore: tokens,
				model: { provider: summaryReply.provider, model: summaryReply.model },
				usage: summaryReply.usage,
			});
			this.#logger.info("agent.pi.compaction_completed", {
				durationMs: this.#input.now().getTime() - Date.parse(this.#phaseSince),
				firstKeptIndex: cutIndex,
				sessionId: this.id,
				tokensBefore: tokens,
			});
		} finally {
			this.#setPhase("running");
		}
	}

	// 送り済みの会話がプロンプトキャッシュから読まれるよう、通常のリクエストと同じ形で送り、末尾だけを変える。
	async #requestSummary(
		model: Model<Api>,
		source: readonly Message[],
		signal: AbortSignal | undefined,
	): Promise<AssistantMessage> {
		const { thinkingLevel } = this.#agent.state;
		const stream = await this.#streamFn(
			model,
			normalizeContext({
				messages: [...source, createSummaryRequest(this.#input.now().getTime())],
			}),
			{
				sessionId: this.id,
				transport: this.#agent.transport,
				...(thinkingLevel === "off" ? {} : { reasoning: thinkingLevel }),
				...(signal === undefined ? {} : { signal }),
			},
		);
		return await stream.result();
	}

	#createCompaction(
		messages: readonly AgentMessage[],
		firstKeptMessage: AgentMessage,
		summary: string,
		timestamp: number,
	): CompactionState {
		return createCompactionState({
			messages,
			firstKeptMessage,
			summary,
			transcriptPath: this.#transcript.filePath,
			timestamp,
		});
	}

	#toSentMessages(messages: AgentMessage[]): Message[] {
		return toLlmMessages(this.#transformContext(messages));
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
