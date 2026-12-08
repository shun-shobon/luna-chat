import { resolve } from "node:path";

import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";
import type { Models } from "@earendil-works/pi-ai";

import type { PiAgentRuntime } from "../modules/agent/adapters/outbound/pi/pi-agent-runtime";
import { fetchUsage } from "../modules/agent/adapters/outbound/pi/usage";
import { UsagePoller } from "../modules/agent/adapters/outbound/pi/usage-poller";
import type {
	AgentModel,
	AgentRuntimeStatus,
	ModelSelection,
} from "../modules/agent/ports/outbound/agent-session-port";
import type { OpenAgentSession } from "../modules/tool/ports/agent-session-factory-port";
import { SkillUsageStore } from "../modules/workspace/adapters/skill-usage-store";
import { readWorkspaceSkillsPrompt } from "../modules/workspace/adapters/workspace-skills";
import {
	createAgentModels,
	createChatGptBackend,
	createPiAgentRuntime,
	modelSelectionsOf,
	validateModelSelections,
} from "./agent-runtime";
import { createSessionOpener, sessionProfileOf } from "./session-opener";

const USAGE_POLL_INTERVAL_MS = 600_000;

export type AgentServiceConfig = Readonly<{ parentEnvironment: NodeJS.ProcessEnv }>;

// pi のランタイムとモデル、使用枠、セッションの開き方。
// 開発者指示は prompt、ツールは tools の今の登録から、セッションを開く時に組み立てる。
export class AgentService extends Service {
	static readonly inject = ["log", "workspace", "tools", "prompt", "lifecycle"];

	readonly models: Models;
	readonly openSession: OpenAgentSession;
	private readonly runtime: PiAgentRuntime;

	constructor(ctx: Context, config: AgentServiceConfig) {
		super(ctx, "agent");

		const { workspace } = ctx;
		const logger = ctx.log.logger;
		const models = createAgentModels(workspace.lunaHomeDir);
		const backend = createChatGptBackend(models);
		const runtime = createPiAgentRuntime({
			backend,
			compactionModel: workspace.config.models.compaction,
			lunaHomeDir: workspace.lunaHomeDir,
			logger,
			models,
			parentEnvironment: config.parentEnvironment,
			requestTimeoutMs: workspace.config.agent.requestTimeoutMs,
			skillUsage: new SkillUsageStore(resolve(workspace.lunaHomeDir, "state", "skill-usage.json")),
		});
		validateModelSelections(runtime, modelSelectionsOf(workspace.config.models));
		const usage = new UsagePoller({
			fetch: async (signal) => await fetchUsage(backend, signal),
			filePath: resolve(workspace.lunaHomeDir, "state", "usage.json"),
			intervalMs: USAGE_POLL_INTERVAL_MS,
			logger,
			onUsage: (snapshot) => runtime.setUsage(snapshot),
		});
		ctx.lifecycle.register({
			start: () => usage.start(),
			close: async () => await usage.stop(),
		});

		const { tools, prompt } = ctx;
		this.models = models;
		this.runtime = runtime;
		this.openSession = createSessionOpener({
			agent: runtime,
			// 音声は任意のプラグインなので、読み込まれていなければ高速モードにしない。
			fastMode: (origin) =>
				origin.kind === "conversation" && (ctx.get("voice")?.isBound(origin.session.key) ?? false),
			profileOf: (origin) => sessionProfileOf(origin, workspace.config.models),
			developerInstructions: (profile) => prompt.developerInstructions(profile),
			bindTools: (profile, execution) => tools.bind(profile, execution),
			readSkillsPrompt: () => readWorkspaceSkillsPrompt(workspace.workspaceDir),
			workspaceDir: workspace.workspaceDir,
		});
	}

	// 設定のどの項目が不正かを key の名前で示す。
	validateModel(key: string, selection: ModelSelection): void {
		validateModelSelections(this.runtime, { [key]: selection });
	}

	listModels(): readonly AgentModel[] {
		return this.runtime.listModels();
	}

	status(): AgentRuntimeStatus {
		return this.runtime.status();
	}

	async pruneTranscripts(now: Date, retentionMs: number): Promise<void> {
		await this.runtime.pruneTranscripts(now, retentionMs);
	}
}
