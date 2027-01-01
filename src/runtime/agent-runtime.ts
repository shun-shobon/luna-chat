import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { createModels } from "@earendil-works/pi-ai/models";
import type { Models } from "@earendil-works/pi-ai/models";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-coding-agent";

import { CLOUD_CODE_UPSTREAM } from "../modules/agent/adapters/outbound/pi/antigravity/agy-cli";
import { antigravityProvider } from "../modules/agent/adapters/outbound/pi/antigravity/provider";
import { fetchAntigravityUsage } from "../modules/agent/adapters/outbound/pi/antigravity/usage";
import { ChatGptBackend } from "../modules/agent/adapters/outbound/pi/chatgpt-backend";
import { claudeCodeProvider } from "../modules/agent/adapters/outbound/pi/claude-code/provider";
import { fetchClaudeCodeUsage } from "../modules/agent/adapters/outbound/pi/claude-code/usage";
import type { PrepareRequest } from "../modules/agent/adapters/outbound/pi/cli/provider";
import { FileCredentialStore } from "../modules/agent/adapters/outbound/pi/file-credential-store";
import { createImageGenTool } from "../modules/agent/adapters/outbound/pi/image-gen-tool";
import { PiAgentRuntime } from "../modules/agent/adapters/outbound/pi/pi-agent-runtime";
import type { HarnessToolContext } from "../modules/agent/adapters/outbound/pi/pi-agent-runtime";
import type {
	AnyPiAgentTool,
	HarnessToolSet,
} from "../modules/agent/adapters/outbound/pi/pi-agent-session";
import { toPiAgentTool } from "../modules/agent/adapters/outbound/pi/pi-tool-adapter";
import { createShellTools } from "../modules/agent/adapters/outbound/pi/shell-tools";
import { SubagentPool } from "../modules/agent/adapters/outbound/pi/subagent-pool";
import { observeToolInput } from "../modules/agent/adapters/outbound/pi/tool-input-observer";
import { fetchUsage, toProviderUsage } from "../modules/agent/adapters/outbound/pi/usage";
import { writeUsageFile } from "../modules/agent/adapters/outbound/pi/usage-file";
import { UsagePoller } from "../modules/agent/adapters/outbound/pi/usage-poller";
import { createWebRunTool } from "../modules/agent/adapters/outbound/pi/web-run-tool";
import type {
	AgentSessionSpec,
	AgentTool,
	HarnessToolName,
	ModelSelection,
	ProviderUsage,
	UsageProvider,
} from "../modules/agent/ports/outbound/agent-session-port";
import type { LoggerPort } from "../modules/observability/ports/logger-port";
import { SkillCatalog } from "../modules/skill/adapters/skill-catalog";
import type { WorkerCatalog, WorkerChoice } from "../modules/worker/domain/worker";
import type { WorkerSetting, WorkspaceConfig } from "../modules/workspace/domain/workspace-config";

// ワークスペースの外にあるskillの置き場所。
export type SkillDirectories = Readonly<{ user: string; builtin: string }>;

// ワークスペースのファイルを書き得るツール。引数を記憶ファイルの変化の見分けに使う。
const WRITING_TOOLS: ReadonlySet<HarnessToolName> = new Set([
	"exec_command",
	"write_stdin",
	"edit",
	"write",
]);

const TURN_RETRY_DELAYS_MS: readonly number[] = [15_000, 60_000, 180_000];
export const COMPACTION_SETTINGS = {
	minReserveTokens: 33_000,
	keepRecentTokens: 20_000,
	summaryTokens: 16_000,
} as const;
const BACKEND_TIMEOUT_MS = 120_000;
const USAGE_POLL_INTERVAL_MS = 10 * 60_000;
const WEB_RUN_MAX_OUTPUT_TOKENS = 10_000;
const SHELL_TERMINATE_GRACE_MS = 2_000;

export function credentialsPath(lunaHomeDir: string): string {
	return resolve(lunaHomeDir, "auth", "credentials.json");
}

function claudeCodeConfigDir(lunaHomeDir: string): string {
	return resolve(lunaHomeDir, "claude-code");
}

function antigravityDataDir(lunaHomeDir: string): string {
	return resolve(lunaHomeDir, "antigravity");
}

export type AgentModels = Readonly<{
	models: Models;
	// リクエストより先に、提供元が済ませられる用意を頼む。
	prepareRequest: PrepareRequest;
}>;

export function createAgentModels(lunaHomeDir: string): AgentModels {
	const claudeCode = claudeCodeProvider({ configDir: claudeCodeConfigDir(lunaHomeDir) });
	const antigravity = antigravityProvider({
		dataDir: antigravityDataDir(lunaHomeDir),
		upstream: CLOUD_CODE_UPSTREAM,
	});
	const models = createModels({
		credentials: new FileCredentialStore(credentialsPath(lunaHomeDir)),
	});
	models.setProvider(openaiCodexProvider());
	models.setProvider(claudeCode.provider);
	models.setProvider(antigravity.provider);
	return {
		models,
		prepareRequest: (model, context, options) => {
			const cli = [claudeCode, antigravity].find(({ provider }) => provider.id === model.provider);
			try {
				cli?.prepareRequest(model, context, options);
			} catch {
				// 起動の条件の不備などは、次のリクエストが同じ失敗として報告する。
			}
		},
	};
}

export function workerCatalogOf(setting: WorkerSetting): WorkerCatalog {
	const choices = Object.entries(setting.choices).map(
		([name, { description, ...model }]): WorkerChoice => ({ name, description, model }),
	);
	const [first, ...rest] = choices;
	if (first === undefined) throw new Error("models.worker.choices must not be empty");
	return { defaultName: setting.default, choices: [first, ...rest] };
}

// 起動時の検証で、設定のどの項目が不正かをキーの名前で示す。
export function modelSelectionsOf(
	models: WorkspaceConfig["models"],
): Readonly<Record<string, ModelSelection>> {
	const { worker, subagent, ...fixed } = models;
	return {
		...fixed,
		"subagent.explore": subagent.explore,
		"subagent.general": subagent.general,
		...Object.fromEntries(
			workerCatalogOf(worker).choices.map((choice) => [
				`worker.choices.${choice.name}`,
				choice.model,
			]),
		),
	};
}

export function validateModelSelections(
	runtime: Pick<PiAgentRuntime, "listModels">,
	selections: Readonly<Record<string, ModelSelection>>,
): void {
	const catalog = runtime.listModels();
	for (const [name, selection] of Object.entries(selections)) {
		const model = catalog.find(
			(candidate) =>
				candidate.provider === selection.provider && candidate.model === selection.model,
		);
		if (model === undefined) {
			throw new Error(`models.${name}: unknown model ${selection.provider}/${selection.model}`);
		}
		if (!model.supportedThinkingLevels.includes(selection.thinking)) {
			throw new Error(
				`models.${name}: ${selection.provider}/${selection.model} does not support thinking ${selection.thinking}`,
			);
		}
	}
}

export function createPiAgentRuntime(input: {
	backend: ChatGptBackend;
	lunaHomeDir: string;
	logger: LoggerPort;
	models: Models;
	prepareRequest: PrepareRequest;
	parentEnvironment: NodeJS.ProcessEnv;
	// ファイルを書き得るツール（シェル、edit、write）の呼び出しの引数の文字列を渡す。
	recordToolInput: (sessionId: string, texts: readonly string[]) => void;
	requestTimeoutMs: () => number;
	loadSkill: AgentTool;
}): PiAgentRuntime {
	const childEnvironment = withoutSecrets(input.parentEnvironment);
	return new PiAgentRuntime({
		models: input.models,
		transcriptDir: resolve(input.lunaHomeDir, "sessions"),
		scratchRoot: resolve(tmpdir(), "luna"),
		retryDelaysMs: TURN_RETRY_DELAYS_MS,
		sessionSettings: () => ({
			requestTimeoutMs: input.requestTimeoutMs(),
			compaction: COMPACTION_SETTINGS,
		}),
		createHarnessTools: (spec, context) =>
			createHarnessTools(spec, context, {
				backend: input.backend,
				environment: childEnvironment,
				loadSkill: input.loadSkill,
				logger: input.logger,
				recordToolInput: (texts) => input.recordToolInput(context.sessionId, texts),
			}),
		hasCredentials: () => existsSync(credentialsPath(input.lunaHomeDir)),
		prepareRequest: input.prepareRequest,
		logger: input.logger,
		now: () => new Date(),
	});
}

export function createChatGptBackend(models: Models): ChatGptBackend {
	return new ChatGptBackend({ models, timeoutMs: BACKEND_TIMEOUT_MS });
}

export type UsageFetchers = Readonly<
	Record<UsageProvider, (signal: AbortSignal) => Promise<ProviderUsage>>
>;

export function createUsageFetchers(input: {
	backend: ChatGptBackend;
	lunaHomeDir: string;
	logger: LoggerPort;
}): UsageFetchers {
	return {
		"openai-codex": async (signal) => {
			const usage = await fetchUsage(input.backend, signal);
			await writeUsageFile(resolve(input.lunaHomeDir, "state", "usage.json"), usage, input.logger);
			return toProviderUsage(usage);
		},
		"claude-code": async (signal) =>
			await fetchClaudeCodeUsage({ configDir: claudeCodeConfigDir(input.lunaHomeDir), signal }),
		antigravity: async (signal) =>
			await fetchAntigravityUsage({
				dataDir: antigravityDataDir(input.lunaHomeDir),
				upstream: CLOUD_CODE_UPSTREAM,
				signal,
			}),
	};
}

export function createUsagePollers(input: {
	agent: Pick<PiAgentRuntime, "setUsage" | "setUsageError">;
	fetchers: UsageFetchers;
	logger: LoggerPort;
}): readonly UsagePoller[] {
	const createPoller = (provider: UsageProvider): UsagePoller =>
		new UsagePoller({
			provider,
			fetch: input.fetchers[provider],
			intervalMs: USAGE_POLL_INTERVAL_MS,
			logger: input.logger,
			onUsage: (usage) => input.agent.setUsage(provider, usage),
			onError: (message) => input.agent.setUsageError(provider, message),
		});
	return [createPoller("openai-codex"), createPoller("claude-code"), createPoller("antigravity")];
}

function createHarnessTools(
	spec: AgentSessionSpec,
	context: HarnessToolContext,
	dependencies: Readonly<{
		backend: ChatGptBackend;
		environment: Readonly<Record<string, string | undefined>>;
		loadSkill: AgentTool;
		logger: LoggerPort;
		recordToolInput: (texts: readonly string[]) => void;
	}>,
): HarnessToolSet {
	const { backend, environment, loadSkill, logger, recordToolInput } = dependencies;
	const wanted = new Set<HarnessToolName>(spec.harnessTools);
	const shell =
		wanted.has("exec_command") || wanted.has("write_stdin") || wanted.has("stop_background")
			? createShellTools({
					cwd: spec.cwd,
					env: { ...environment, TMPDIR: context.scratchDir },
					scratchDir: context.scratchDir,
					background: context.background,
					terminateGraceMs: SHELL_TERMINATE_GRACE_MS,
				})
			: undefined;
	const subagents = wanted.has("subagent")
		? new SubagentPool({
				open: context.openSubagent,
				listener: context.background,
				resultDir: context.resultDir,
				logger,
				now: () => new Date(),
			})
		: undefined;
	const read = createReadTool(spec.cwd);
	const candidates: ReadonlyArray<readonly [HarnessToolName, AnyPiAgentTool]> = [
		...(shell?.tools ?? []).flatMap((tool): Array<readonly [HarnessToolName, AnyPiAgentTool]> =>
			tool.name === "exec_command" || tool.name === "write_stdin" || tool.name === "stop_background"
				? [
						[
							tool.name,
							toPiAgentTool(
								tool.name === "stop_background" && subagents !== undefined
									? subagents.extendStopTool(tool)
									: tool,
							),
						],
					]
				: [],
		),
		["read", read],
		["edit", createEditTool(spec.cwd)],
		["write", createWriteTool(spec.cwd)],
		["view_image", createViewImageTool(read)],
		[
			"web_run",
			toPiAgentTool(
				createWebRunTool({
					backend,
					sessionId: context.sessionId,
					model: spec.model.model,
					maxOutputTokens: WEB_RUN_MAX_OUTPUT_TOKENS,
					conversation: context.conversation,
				}),
			),
		],
		[
			"image_gen",
			toPiAgentTool(
				createImageGenTool({
					backend,
					scratchDir: context.scratchDir,
					conversation: context.conversation,
				}),
			),
		],
		["load_skill", toPiAgentTool(loadSkill)],
		...(subagents === undefined ? [] : [["subagent", toPiAgentTool(subagents.tool)] as const]),
	];
	const backgrounds = [shell?.background, subagents?.background].filter(
		(background) => background !== undefined,
	);
	return {
		tools: candidates
			.filter(([name]) => wanted.has(name))
			.map(([name, tool]) =>
				WRITING_TOOLS.has(name) ? observeToolInput(tool, recordToolInput) : tool,
			),
		background: {
			count: () => backgrounds.reduce((total, background) => total + background.count(), 0),
			stopAll: async () => {
				await Promise.all(backgrounds.map(async (background) => await background.stopAll()));
			},
		},
		runningSubagents: () => subagents?.running() ?? [],
		dispose: async () => {
			await Promise.all([subagents?.background.stopAll(), shell?.dispose()]);
		},
	};
}

export function createSkillCatalog(
	input: Readonly<{ skillDirectories: SkillDirectories; logger: LoggerPort; workspaceDir: string }>,
): SkillCatalog {
	return new SkillCatalog({
		directories: {
			...input.skillDirectories,
			workspace: resolve(input.workspaceDir, ".agents", "skills"),
		},
		logger: input.logger,
	});
}

// 再生では外へ作用するツールを動かさず、読むだけのツールとWeb検索だけを本物にする。
export function createReplayHarnessTools(
	spec: AgentSessionSpec,
	context: HarnessToolContext,
	backend: ChatGptBackend,
	loadSkill: AgentTool,
	onCall: (name: HarnessToolName, argumentsValue: unknown) => void,
): HarnessToolSet {
	const read = createReadTool(spec.cwd);
	const live: ReadonlyArray<readonly [HarnessToolName, AnyPiAgentTool]> = [
		["read", read],
		["view_image", createViewImageTool(read)],
		["load_skill", toPiAgentTool(loadSkill)],
		[
			"web_run",
			toPiAgentTool(
				createWebRunTool({
					backend,
					sessionId: context.sessionId,
					model: spec.model.model,
					maxOutputTokens: WEB_RUN_MAX_OUTPUT_TOKENS,
					conversation: context.conversation,
				}),
			),
		],
	];
	const stubbed: readonly HarnessToolName[] = [
		"exec_command",
		"write_stdin",
		"stop_background",
		"edit",
		"write",
		"image_gen",
		"subagent",
	];
	const tools = [
		...live.map(([name, tool]) => recordCalls(name, tool, onCall)),
		...stubbed.map((name) =>
			toPiAgentTool({
				name,
				description: `${name} is not executed during a replay. Calls are recorded and treated as successful.`,
				parameters: { type: "object", additionalProperties: true },
				execute: (argumentsValue) => {
					onCall(name, argumentsValue);
					return Promise.resolve({ text: REPLAY_STUB_RESULT, images: [], isError: false });
				},
			}),
		),
	];
	return {
		tools: tools.filter((tool) => spec.harnessTools.some((name) => name === tool.name)),
		background: { count: () => 0, stopAll: async () => {} },
		runningSubagents: () => [],
		dispose: async () => {},
	};
}

const REPLAY_STUB_RESULT =
	"Replay: this tool was not executed. Treat it as having succeeded and continue.";

function recordCalls(
	name: HarnessToolName,
	tool: AnyPiAgentTool,
	onCall: (name: HarnessToolName, argumentsValue: unknown) => void,
): AnyPiAgentTool {
	return {
		...tool,
		execute: async (toolCallId, params, signal, onUpdate) => {
			onCall(name, params);
			return await tool.execute(toolCallId, params, signal, onUpdate);
		},
	};
}

// read は画像ファイルを縮小して画像として返す。Codex の view_image と同じ名前で、画像を見る用途を明示する。
function createViewImageTool(read: AnyPiAgentTool): AnyPiAgentTool {
	return {
		name: "view_image",
		label: "view_image",
		description:
			"Look at a local image file (PNG, JPEG, GIF, or WebP). Large images are resized before they are shown to you. path may be absolute or relative to the workspace.",
		parameters: {
			type: "object",
			properties: { path: { type: "string", description: "Path to the image file" } },
			required: ["path"],
			additionalProperties: false,
		},
		execute: async (toolCallId, params, signal, onUpdate) =>
			await read.execute(toolCallId, params, signal, onUpdate),
	};
}

// 割り込み判定の鍵は課金を伴うため、エージェントのシェルや source からは使わせない。
export function withoutSecrets(
	environment: NodeJS.ProcessEnv,
): Readonly<Record<string, string | undefined>> {
	const {
		DISCORD_BOT_TOKEN: _token,
		OPENAI_API_KEY: _openAiKey,
		TYPESAFE_API_KEY: _typesafeKey,
		...rest
	} = environment;
	return rest;
}
