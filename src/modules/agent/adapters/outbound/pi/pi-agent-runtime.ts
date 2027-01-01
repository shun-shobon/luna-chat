import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { Message, ModelThinkingLevel, Models } from "@earendil-works/pi-ai";

import type { LoggerPort } from "../../../../observability/ports/logger-port";
import type {
	AgentModel,
	AgentRunFailureReason,
	AgentRuntimePort,
	AgentRuntimeStatus,
	AgentSession,
	AgentSessionSpec,
	SubagentStatus,
	ThinkingLevel,
	ProviderUsage,
	ProviderUsageStatus,
	UsageProvider,
} from "../../../ports/outbound/agent-session-port";
import type { PrepareRequest } from "./cli/provider";
import { saveLongResults } from "./long-result-file";
import { PiAgentSession, resolveModel } from "./pi-agent-session";
import type {
	HarnessBackgroundListener,
	HarnessToolSet,
	PiCompactionSettings,
} from "./pi-agent-session";
import { toPiAgentTool } from "./pi-tool-adapter";
import {
	findTranscriptFile,
	listTranscriptFiles,
	pruneTranscripts,
	TranscriptWriter,
	transcriptFilePath,
} from "./pi-transcript";
import { TranscriptImageStore } from "./pi-transcript-images";
import { readRestoredConversation } from "./pi-transcript-restore";
import type { RestoredConversation } from "./pi-transcript-restore";
import type { OpenSubagent } from "./subagent-pool";

const USAGE_PROVIDERS: readonly UsageProvider[] = ["claude-code", "openai-codex", "antigravity"];

export type PiAgentRuntimeOptions = Readonly<{
	models: Models;
	transcriptDir: string;
	// セッションごとの一時ディレクトリを作る親ディレクトリ。消すのはOSに任せる。
	scratchRoot: string;
	retryDelaysMs: readonly number[];
	// 設定の読み直しで変わるため、セッションを開くたびに呼ぶ。開いたセッションは閉じるまで同じ値を使う。
	sessionSettings(): Readonly<{ requestTimeoutMs: number; compaction: PiCompactionSettings }>;
	createHarnessTools(spec: AgentSessionSpec, context: HarnessToolContext): HarnessToolSet;
	hasCredentials(): boolean;
	prepareRequest: PrepareRequest;
	logger: LoggerPort;
	now(): Date;
}>;

// 汎用ツールはセッションより先に作るため、セッションの履歴は呼び出し時に引く。
export type HarnessToolContext = Readonly<{
	sessionId: string;
	scratchDir: string;
	conversation: () => readonly Message[];
	background: HarnessBackgroundListener;
	openSubagent: OpenSubagent;
	// 長い結果の全文を置く場所。
	resultDir: string;
}>;

export class PiAgentRuntime implements AgentRuntimePort {
	readonly #options: PiAgentRuntimeOptions;
	readonly #sessions = new Map<string, PiAgentSession>();
	readonly #transcriptImages: TranscriptImageStore;

	#authFailed = false;
	#lastFailure: { at: string; message: string } | null = null;
	readonly #usage = new Map<UsageProvider, ProviderUsageStatus>(
		USAGE_PROVIDERS.map((provider) => [provider, { provider, usage: null, lastError: null }]),
	);

	constructor(options: PiAgentRuntimeOptions) {
		this.#options = options;
		this.#transcriptImages = new TranscriptImageStore({
			root: path.join(options.transcriptDir, "blobs"),
			logger: options.logger,
		});
	}

	open(spec: AgentSessionSpec): AgentSession {
		return this.#openNew(spec);
	}

	#openNew(spec: AgentSessionSpec): PiAgentSession {
		const id = randomUUID();
		return this.#openSession(spec, id, {
			filePath: transcriptFilePath(this.#options.transcriptDir, this.#options.now(), id),
			restored: undefined,
		});
	}

	async restore(spec: AgentSessionSpec, sessionId: string): Promise<AgentSession | undefined> {
		this.#assertClosed(sessionId);
		const filePath = await findTranscriptFile(this.#options.transcriptDir, sessionId);
		if (filePath === undefined) {
			return undefined;
		}
		const restored = await readRestoredConversation(filePath, this.#transcriptImages);
		// 記録を読んでいる間に同じIDで開かれていないか、開く直前に確かめ直す。
		this.#assertClosed(sessionId);
		return this.#openSession(spec, sessionId, { filePath, restored });
	}

	#assertClosed(sessionId: string): void {
		if (this.#sessions.has(sessionId)) {
			throw new Error(`Agent session is still open: ${sessionId}`);
		}
	}

	#openSession(
		spec: AgentSessionSpec,
		id: string,
		transcript: Readonly<{ filePath: string; restored: RestoredConversation | undefined }>,
	): PiAgentSession {
		// 存在しないモデルで汎用ツールを作らないよう、先に解決しておく。
		resolveModel(this.#options.models, spec.model);
		const scratchDir = path.join(this.#options.scratchRoot, id);
		mkdirSync(scratchDir, { recursive: true, mode: 0o700 });
		const resultDir = path.join(scratchDir, "tool-results");
		let opened: PiAgentSession | undefined;
		const harness = this.#options.createHarnessTools(spec, {
			sessionId: id,
			scratchDir,
			conversation: () => opened?.llmMessages() ?? [],
			background: {
				exited: (message) => opened?.onBackgroundExit(message),
				stopped: () => opened?.onBackgroundStopped(),
			},
			openSubagent: (kind, title) => {
				if (spec.createSubagentSpec === undefined) {
					throw new Error(`Session cannot start subagents: ${id}`);
				}
				return this.#openNew(spec.createSubagentSpec(kind, { parentSessionId: id, title }));
			},
			resultDir,
		});
		const tools = [
			...spec.tools.map((tool) => toPiAgentTool(saveLongResults(tool, resultDir))),
			...harness.tools,
		];
		const duplicated = findDuplicatedName(tools.map((tool) => tool.name));
		if (duplicated !== undefined) {
			void harness.dispose().catch((error: unknown) => {
				this.#options.logger.error("agent.pi.harness_dispose_failed", {
					error: error instanceof Error ? error.message : String(error),
				});
			});
			throw new Error(`Duplicated agent tool name: ${duplicated}`);
		}

		const session = new PiAgentSession({
			id,
			spec,
			tools,
			harness,
			models: this.#options.models,
			retryDelaysMs: this.#options.retryDelaysMs,
			...this.#options.sessionSettings(),
			transcript: new TranscriptWriter({
				filePath: transcript.filePath,
				images: this.#transcriptImages,
				logger: this.#options.logger,
				sessionId: id,
			}),
			restored: transcript.restored,
			logger: this.#options.logger,
			now: this.#options.now,
			prepareRequest: this.#options.prepareRequest,
			onRunCompleted: () => {
				this.#authFailed = false;
			},
			onRunFailed: (reason, message) => {
				this.#recordFailure(reason, message);
			},
			onClosed: (sessionId) => {
				this.#sessions.delete(sessionId);
			},
		});
		opened = session;
		this.#sessions.set(id, session);
		return session;
	}

	listModels(): readonly AgentModel[] {
		return this.#options.models.getModels().map((model) => ({
			provider: model.provider,
			model: model.id,
			displayName: model.name,
			supportedThinkingLevels: getSupportedThinkingLevels(model).filter(isLunaThinkingLevel),
		}));
	}

	status(): AgentRuntimeStatus {
		return {
			auth: !this.#options.hasCredentials()
				? "missing"
				: this.#authFailed
					? "auth_required"
					: "ready",
			usage: [...this.#usage.values()],
			lastFailure: this.#lastFailure,
			sessions: [...this.#sessions.values()].map((session) => session.status()),
			subagents: [...this.#sessions.values()].flatMap((session) => this.#subagentsOf(session)),
		};
	}

	#subagentsOf(parent: PiAgentSession): readonly SubagentStatus[] {
		const parentLabel = parent.status().label;
		return parent.runningSubagents().flatMap((subagent) => {
			// 閉じ終えて結果を渡す直前のものは、もうセッションがない。
			const session = this.#sessions.get(subagent.id);
			return session === undefined
				? []
				: [{ ...subagent, parentLabel, model: session.status().model }];
		});
	}

	setUsage(provider: UsageProvider, usage: ProviderUsage): void {
		this.#usage.set(provider, { provider, usage, lastError: null });
	}

	// 前に取得できた結果は残し、古い値であることを示せるようにする。
	setUsageError(provider: UsageProvider, message: string): void {
		this.#usage.set(provider, {
			provider,
			usage: this.#usage.get(provider)?.usage ?? null,
			lastError: { at: this.#options.now().toISOString(), message },
		});
	}

	// 再ログインの直後に、次の run を待たずに認証済みの表示へ戻すため。
	clearAuthFailure(): void {
		this.#authFailed = false;
	}

	async pruneTranscripts(now: Date, retentionMs: number): Promise<number> {
		const root = this.#options.transcriptDir;
		const removed = await pruneTranscripts(root, now, retentionMs);
		await this.#transcriptImages.prune(
			now.getTime() - retentionMs,
			await listTranscriptFiles(root),
		);
		return removed;
	}

	#recordFailure(reason: AgentRunFailureReason, message: string): void {
		this.#lastFailure = { at: this.#options.now().toISOString(), message };
		if (reason === "auth_required") {
			this.#authFailed = true;
		}
	}
}

function isLunaThinkingLevel(level: ModelThinkingLevel): level is ThinkingLevel {
	return level !== "max";
}

function findDuplicatedName(names: readonly string[]): string | undefined {
	const seen = new Set<string>();
	for (const name of names) {
		if (seen.has(name)) {
			return name;
		}
		seen.add(name);
	}
	return undefined;
}
