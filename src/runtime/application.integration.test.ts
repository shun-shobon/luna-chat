import { resolve } from "node:path";

import type { Context } from "@deepseek-ai/cordis";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ToolProfile } from "../kernel/tool-profile";
import * as piTranscriptModule from "../modules/agent/adapters/outbound/pi/pi-transcript";
import { homeAssistantPlugin } from "../modules/home-assistant/home-assistant-plugin";
import { createActivityTable } from "../modules/tool/application/activity-table";
import type { WorkspaceConfig } from "../modules/workspace/domain/workspace-config";
import { startLunaApplication } from "./application";

const fakes = vi.hoisted(() => {
	const client = {
		application: { commands: { create: vi.fn(async () => undefined) } },
		destroy: vi.fn(async () => undefined),
		login: vi.fn(async () => "token"),
		off: vi.fn(),
		on: vi.fn(),
		user: { id: "100" },
	};
	return {
		client,
		dashboardClose: vi.fn(async () => undefined),
		homeAssistant: { start: vi.fn(), stop: vi.fn() },
		httpClose: vi.fn(async () => undefined),
		recurringCrons: [] as string[],
		usageStop: vi.fn(async () => undefined),
	};
});

vi.mock("../modules/workspace/adapters/initialize-workspace", () => {
	const model = { provider: "openai-codex", model: "gpt-6.1-sol", thinking: "medium" };
	return {
		initializeWorkspace: vi.fn(async () => ({
			config: {
				agent: {
					requestTimeoutMs: 10_000,
					transcriptCleanupEnabled: true,
					transcriptCleanupIntervalMs: 86_400_000,
					transcriptRetentionMs: 604_800_000,
				},
				discord: {
					allowDm: true,
					allowedChannelIds: [],
					debounceMs: 100,
					initialHistoryLimit: 20,
					sessionIdleMs: 1_000,
					typingIdleMs: 50,
				},
				heartbeat: { enabled: false, maxIntervalMs: 2_000, minIntervalMs: 1_000 },
				memory: { enabled: true, maintenanceCron: "0 4 * * *" },
				models: {
					compaction: model,
					conversation: model,
					event: model,
					voice: model,
					worker: {
						default: "standard",
						choices: { standard: { ...model, description: "General background work." } },
					},
				},
				tasks: { maxConcurrent: 2 },
			},
			configPath: "/tmp/luna-test/config.toml",
			cronPath: "/tmp/luna-test/workspace/cron.toml",
			lunaHomeDir: "/tmp/luna-test",
			schedule: { jobs: [] },
			tasksDir: "/tmp/luna-test/tasks",
			workspaceDir: "/tmp/luna-test/workspace",
		})),
	};
});

vi.mock("../modules/agent/adapters/outbound/pi/usage-poller", () => ({
	UsagePoller: class {
		start(): void {}
		async stop(): Promise<void> {
			await fakes.usageStop();
		}
	},
}));

vi.mock("../modules/discord/adapters/discord-gateway-adapter", async (importOriginal) => ({
	...(await importOriginal()),
	createDiscordGatewayClient: vi.fn(() => fakes.client),
}));

vi.mock("../modules/task/adapters/json-file-task-store", () => ({
	JsonFileTaskStore: class {
		async loadAll(): Promise<[]> {
			return [];
		}
		async save(): Promise<void> {}
	},
}));

vi.mock("../modules/http/adapters/http-event-server", () => ({
	startHttpEventServer: vi.fn(async () => ({ close: fakes.httpClose, port: 3000 })),
}));

vi.mock("../modules/dashboard/adapters/dashboard-server", () => ({
	startDashboardServer: vi.fn(async () => ({ close: fakes.dashboardClose, port: 3001 })),
}));

vi.mock("../modules/automation/adapters/chokidar-schedule-watcher", () => ({
	ChokidarScheduleWatcher: class {
		async start(): Promise<void> {}
		async close(): Promise<void> {}
	},
}));

vi.mock("../modules/automation/adapters/cron-schedule-timer", () => ({
	CronScheduleTimer: class {
		schedule(cronTime: Date | string): { nextRunAt(): Date | null; stop(): void } {
			if (typeof cronTime !== "string") throw new TypeError("Unexpected one-shot schedule");
			fakes.recurringCrons.push(cronTime);
			return { nextRunAt: () => null, stop() {} };
		}
	},
}));

vi.mock("../modules/home-assistant/adapters/home-assistant-connection", () => ({
	createNodeHomeAssistantSocket: vi.fn(),
	HomeAssistantConnection: class {
		start(): void {
			fakes.homeAssistant.start();
		}
		stop(): void {
			fakes.homeAssistant.stop();
		}
	},
}));

vi.mock("../modules/voice/adapters/pi-interrupt-classifier", () => ({
	PiInterruptClassifier: { create: vi.fn(async () => ({})) },
}));

vi.mock("../modules/voice/adapters/sherpa-transcriber", () => ({
	SherpaTranscriber: { create: vi.fn(async () => ({})) },
}));

vi.mock("../modules/voice/adapters/speech-clipping-transcriber", () => ({
	SpeechClippingTranscriber: { create: vi.fn(() => ({})) },
}));

vi.mock("../modules/minecraft/adapters/pi-decision-model", () => ({
	PiDecisionModel: { create: vi.fn(async () => ({})) },
}));

const templatesDir = resolve(import.meta.dirname, "../../templates");
const originalEnvironment = { ...process.env };
const HOME_ASSISTANT_ENVIRONMENT = {
	HOME_ASSISTANT_URL: "http://home-assistant.test:8123",
	HOME_ASSISTANT_TOKEN: "home-assistant-token",
};

const CONVERSATION_TOOLS = [
	"add_reaction",
	"assist_respond",
	"delete_message",
	"edit_message",
	"get_guild_emoji",
	"get_user_detail",
	"http_respond",
	"list_channels",
	"list_guild_emojis",
	"open_conversation",
	"read_message_history",
	"remove_reaction",
	"reply_message",
	"send_message",
	"start_typing",
	"stop_typing",
	"task_cancel",
	"task_create",
	"task_message",
	"wait",
];
const WORKER_TOOLS = [
	"get_guild_emoji",
	"get_user_detail",
	"list_channels",
	"list_guild_emojis",
	"read_message_history",
	"task_report",
	"wait",
];
const HOME_ASSISTANT_TOOLS = [
	"ha_call_service",
	"ha_get_state",
	"ha_list_entities",
	"ha_list_services",
];
const VOICE_TOOLS = ["voice_join", "voice_leave", "voice_report"];
const MINECRAFT_TOOLS = ["minecraft_goal", "minecraft_name_place", "minecraft_observe"];

afterEach(() => {
	process.env = { ...originalEnvironment };
	fakes.recurringCrons.length = 0;
	vi.clearAllMocks();
});

describe("startLunaApplication", () => {
	it("会話・イベント・作業エージェントのツールを組み立て、起動から graceful shutdown まで Discord へ接続する", async () => {
		useEnvironment({});

		const application = await startLunaApplication({ templatesDir });
		const tools = toolNamesByProfile(application.context);
		await application.shutdown();

		expect(fakes.client.login).toHaveBeenCalledWith("discord-token");
		expect(fakes.client.on).toHaveBeenCalledTimes(7);
		expect(fakes.client.application.commands.create).toHaveBeenCalledOnce();
		expect(fakes.recurringCrons).toEqual(["0 4 * * *"]);
		expect(tools).toEqual({
			conversation: CONVERSATION_TOOLS,
			event: CONVERSATION_TOOLS,
			"worker:standard": WORKER_TOOLS,
		});
		expect(fakes.client.off).toHaveBeenCalledTimes(7);
		expect(fakes.client.destroy).toHaveBeenCalledOnce();
	});

	it("Home Assistant・音声・Minecraft があれば、それぞれのツールを足す", async () => {
		useEnvironment(HOME_ASSISTANT_ENVIRONMENT);
		await useConfig(withVoiceAndMinecraft);

		const application = await startLunaApplication({ templatesDir });
		const tools = toolNamesByProfile(application.context, ["worker:minecraft"]);
		await application.shutdown();

		expect(tools).toEqual({
			conversation: [...CONVERSATION_TOOLS, ...HOME_ASSISTANT_TOOLS, ...VOICE_TOOLS].toSorted(),
			event: [...CONVERSATION_TOOLS, ...HOME_ASSISTANT_TOOLS, ...VOICE_TOOLS].toSorted(),
			"worker:standard": [...WORKER_TOOLS, ...HOME_ASSISTANT_TOOLS].toSorted(),
			"worker:minecraft": [...WORKER_TOOLS, ...HOME_ASSISTANT_TOOLS, ...MINECRAFT_TOOLS].toSorted(),
		});
		expect(fakes.homeAssistant.start).toHaveBeenCalledOnce();
		expect(fakes.homeAssistant.stop).toHaveBeenCalledOnce();
	});

	it.each([
		["Home Assistant と音声がある", HOME_ASSISTANT_ENVIRONMENT, withVoiceAndMinecraft],
		["Home Assistant と音声がない", {}, withMinecraft],
	])("%s構成の開発者指示の並びを固定する", async (_label, environment, configure) => {
		useEnvironment(environment);
		await useConfig(configure);

		const application = await startLunaApplication({ templatesDir });
		const profiles: readonly ToolProfile[] = [
			"conversation",
			"event",
			"worker:standard",
			"worker:minecraft",
		];
		const instructions = Object.fromEntries(
			profiles.map((profile) => [
				profile,
				application.context.prompt.developerInstructions(profile),
			]),
		);
		await application.shutdown();

		expect(instructions).toMatchSnapshot();
	});

	it("実行中に Home Assistant のプラグインを外すとツール・指示・入力源が消え、入れ直すと戻る", async () => {
		useEnvironment(HOME_ASSISTANT_ENVIRONMENT);
		const application = await startLunaApplication({ templatesDir });
		const { context } = application;
		const observe = () => ({
			tools: toolNamesByProfile(context)["worker:standard"]?.filter((name) =>
				name.startsWith("ha_"),
			),
			instructions: context.prompt.developerInstructions("event").length,
			sources: context.inputs.sources(),
		});

		const loaded = observe();
		await application.plugins.unload("home-assistant");
		const unloaded = observe();
		await application.plugins.load("home-assistant", homeAssistantPlugin, {
			url: new URL(HOME_ASSISTANT_ENVIRONMENT.HOME_ASSISTANT_URL),
			token: HOME_ASSISTANT_ENVIRONMENT.HOME_ASSISTANT_TOKEN,
		});
		const reloaded = observe();
		await application.shutdown();

		expect(loaded).toEqual({
			tools: HOME_ASSISTANT_TOOLS,
			instructions: 7,
			sources: ["discord/main", "home-assistant"],
		});
		expect(unloaded).toEqual({ tools: [], instructions: 5, sources: ["discord/main"] });
		expect(reloaded).toEqual(loaded);
		expect(fakes.homeAssistant.start).toHaveBeenCalledTimes(2);
		expect(fakes.homeAssistant.stop).toHaveBeenCalledTimes(2);
	});

	it("startup 中の abort で Discord 接続を閉じる", async () => {
		useEnvironment({});
		const login = Promise.withResolvers<string>();
		fakes.client.login.mockImplementationOnce(async () => await login.promise);
		fakes.client.destroy.mockImplementationOnce(async () => {
			login.reject(new Error("Discord login aborted"));
		});
		const controller = new AbortController();
		const starting = startLunaApplication({ startupSignal: controller.signal, templatesDir });
		await vi.waitFor(() => expect(fakes.client.login).toHaveBeenCalledOnce());

		controller.abort();

		await expect(starting).rejects.toThrow("Discord login aborted");
		expect(fakes.client.destroy).toHaveBeenCalled();
	});

	it.each([
		{ enabled: true, expectedCalls: 1 },
		{ enabled: false, expectedCalls: 0 },
	])(
		"transcriptCleanupEnabled=$enabled のとき起動時の記録の削除を$expectedCalls回行う",
		async ({ enabled, expectedCalls }) => {
			useEnvironment({});
			const pruneTranscripts = vi
				.spyOn(piTranscriptModule, "pruneTranscripts")
				.mockResolvedValue(0);
			await useConfig((config) => ({
				...config,
				agent: { ...config.agent, transcriptCleanupEnabled: enabled },
			}));

			const application = await startLunaApplication({ templatesDir });
			await application.shutdown();

			expect(pruneTranscripts).toHaveBeenCalledTimes(expectedCalls);
		},
	);

	it("カタログにないモデルが設定されていたら起動しない", async () => {
		useEnvironment({});
		await useConfig((config) => ({
			...config,
			models: {
				...config.models,
				worker: {
					default: "standard",
					choices: {
						standard: {
							provider: "openai-codex",
							model: "no-such-model",
							thinking: "medium",
							description: "x",
						},
					},
				},
			},
		}));

		await expect(startLunaApplication({ templatesDir })).rejects.toThrow(
			"models.worker.choices.standard: unknown model openai-codex/no-such-model",
		);
		expect(fakes.client.login).not.toHaveBeenCalled();
	});

	it("1つの後片付けが失敗しても、残りをすべて止めてから失敗を返す", async () => {
		useEnvironment({});
		const application = await startLunaApplication({ templatesDir });
		fakes.dashboardClose.mockRejectedValueOnce(new Error("dashboard close failed"));

		const shutdown = application.shutdown();

		await expect(shutdown).rejects.toThrow("Application shutdown failed");
		expect(fakes.client.off).toHaveBeenCalledTimes(7);
		expect(fakes.httpClose).toHaveBeenCalledOnce();
		expect(fakes.usageStop).toHaveBeenCalledOnce();
		expect(fakes.client.destroy).toHaveBeenCalledOnce();
		expect(application.context.log.recent()).toContainEqual(
			expect.objectContaining({ level: "error", event: "application.shutdown_cleanup_failed" }),
		);
	});
});

// ホストの環境変数（Home Assistant など）を拾わないよう、テストで使う変数だけで組み立てる。
function useEnvironment(extra: Readonly<Record<string, string>>): void {
	process.env = {
		DISCORD_BOT_TOKEN: "discord-token",
		LOG_LEVEL: "error",
		LUNA_HOME: "/tmp/luna-test",
		...extra,
	};
}

async function useConfig(configure: (config: WorkspaceConfig) => WorkspaceConfig): Promise<void> {
	const { initializeWorkspace } =
		await import("../modules/workspace/adapters/initialize-workspace");
	const workspace = await initializeWorkspace({ templatesDir });
	vi.mocked(initializeWorkspace).mockResolvedValueOnce({
		...workspace,
		config: configure(workspace.config),
	});
}

function withMinecraft(config: WorkspaceConfig): WorkspaceConfig {
	return {
		...config,
		minecraft: {
			host: "minecraft.test",
			port: 25_565,
			username: "luna",
			world: "test",
			decisionModel: { provider: "openai", model: "gpt-test" },
			decisionTimeoutMs: 1_000,
			plannerIntervalMs: 60_000,
			planner: {
				provider: "openai-codex",
				model: "gpt-6.1-sol",
				thinking: "medium",
				description: "Play Minecraft.",
			},
		},
	};
}

function withVoiceAndMinecraft(config: WorkspaceConfig): WorkspaceConfig {
	return {
		...withMinecraft(config),
		voice: {
			sttModelKind: "sense-voice",
			sttModelDir: "/tmp/luna-test/stt",
			vadModel: "/tmp/luna-test/vad.onnx",
			sttThreads: 1,
			silenceMs: 500,
			turnWaitMs: 1_000,
			unfinishedTurnWaitMs: 2_000,
			interruptModel: { provider: "openai", model: "gpt-test" },
			tts: { engine: "voicevox", url: new URL("http://tts.test"), speaker: 1, speed: 1 },
		},
	};
}

function toolNamesByProfile(
	context: Context,
	extra: readonly ToolProfile[] = [],
): Readonly<Record<string, readonly string[]>> {
	const profiles: readonly ToolProfile[] = ["conversation", "event", "worker:standard", ...extra];
	return Object.fromEntries(
		profiles.map((profile) => [
			profile,
			context.tools
				.bind(profile, {
					ownerId: "owner-1",
					origin: { kind: "event", eventId: "event-1", eventType: "test.v1" },
					activities: createActivityTable(),
				})
				.current()
				.tools.map((tool) => tool.name),
		]),
	);
}
