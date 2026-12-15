import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import * as piTranscriptModule from "../modules/agent/adapters/outbound/pi/pi-transcript";
import * as toolSetModule from "../modules/tool/application/tool-set";
import { startLunaApplication } from "./composition-root";

const fakes = vi.hoisted(() => {
	const client = {
		application: { commands: { create: vi.fn(async () => undefined) } },
		destroy: vi.fn(async () => undefined),
		login: vi.fn(async () => "token"),
		off: vi.fn(),
		on: vi.fn(),
		user: { id: "100" },
	};
	const recurringCrons: string[] = [];
	const watchers = new Map<string, { onChange: () => void }>();
	return { client, recurringCrons, watchers };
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
		async stop(): Promise<void> {}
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
	startHttpEventServer: vi.fn(async () => ({ close: vi.fn(async () => undefined), port: 3000 })),
}));

vi.mock("../modules/dashboard/adapters/dashboard-server", () => ({
	startDashboardServer: vi.fn(async () => ({ close: vi.fn(async () => undefined), port: 3001 })),
}));

vi.mock("../shared/chokidar-file-watcher", () => ({
	ChokidarFileWatcher: class {
		readonly #path: string;
		constructor(path: string) {
			this.#path = path;
		}
		async start(input: { onChange: () => void }): Promise<void> {
			fakes.watchers.set(this.#path, input);
		}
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

const templatesDir = resolve(import.meta.dirname, "../../templates");
const originalEnvironment = { ...process.env };

afterEach(() => {
	process.env = { ...originalEnvironment };
	fakes.recurringCrons.length = 0;
	fakes.watchers.clear();
	vi.clearAllMocks();
});

describe("composition root integration", () => {
	it("実行元の区分ごとのツール集合を組み立て、startupからgraceful shutdownまで接続する", async () => {
		process.env = {
			...originalEnvironment,
			DISCORD_BOT_TOKEN: "discord-token",
			LOG_LEVEL: "error",
			LUNA_HOME: "/tmp/luna-test",
		};
		const createToolSet = vi.spyOn(toolSetModule, "createToolSet");
		const application = await startLunaApplication({ templatesDir });

		expect(fakes.client.login).toHaveBeenCalledWith("discord-token");
		expect(fakes.client.on).toHaveBeenCalledTimes(7);
		expect(fakes.client.application.commands.create).toHaveBeenCalledOnce();
		expect(fakes.recurringCrons).toEqual(["0 4 * * *"]);
		const toolNames = createToolSet.mock.results.map((result) =>
			result.type === "return" ? result.value.definitions.map((definition) => definition.name) : [],
		);
		const shared = [
			"read_message_history",
			"list_channels",
			"list_guild_emojis",
			"open_conversation",
			"task_create",
			"task_message",
			"task_cancel",
			"task_list",
			"task_show",
			"wait",
		];
		const discordWrite = [
			"send_message",
			"reply_message",
			"edit_message",
			"delete_message",
			"add_reaction",
			"remove_reaction",
		];
		expect(toolNames).toEqual([
			[...shared, ...discordWrite],
			[...shared, "http_respond"],
			[...shared, "assist_respond"],
			shared,
			["read_message_history", "list_channels", "list_guild_emojis", "task_report", "wait"],
		]);

		await application.shutdown();

		expect(fakes.client.off).toHaveBeenCalledTimes(7);
		expect(fakes.client.destroy).toHaveBeenCalledOnce();
	});

	it("startup中のabortでDiscord接続を閉じる", async () => {
		process.env = {
			...originalEnvironment,
			DISCORD_BOT_TOKEN: "discord-token",
			LOG_LEVEL: "error",
			LUNA_HOME: "/tmp/luna-test",
		};
		const login = deferred<string>();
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
			process.env = {
				...originalEnvironment,
				DISCORD_BOT_TOKEN: "discord-token",
				LOG_LEVEL: "error",
				LUNA_HOME: "/tmp/luna-test",
			};
			const pruneTranscripts = vi
				.spyOn(piTranscriptModule, "pruneTranscripts")
				.mockResolvedValue(0);
			const { initializeWorkspace } =
				await import("../modules/workspace/adapters/initialize-workspace");
			const workspace = await initializeWorkspace({ templatesDir });
			vi.mocked(initializeWorkspace).mockResolvedValueOnce({
				...workspace,
				config: {
					...workspace.config,
					agent: { ...workspace.config.agent, transcriptCleanupEnabled: enabled },
				},
			});

			const application = await startLunaApplication({ templatesDir });
			await application.shutdown();

			expect(pruneTranscripts).toHaveBeenCalledTimes(expectedCalls);
		},
	);

	it("起動後にconfig.tomlが変わると読み直し、日次整理を新しいcronで予約し直す", async () => {
		process.env = {
			...originalEnvironment,
			DISCORD_BOT_TOKEN: "discord-token",
			LOG_LEVEL: "error",
			LUNA_HOME: "/tmp/luna-test",
		};
		const directory = await mkdtemp(join(tmpdir(), "luna-config-reload-"));
		const configPath = join(directory, "config.toml");
		const { initializeWorkspace } =
			await import("../modules/workspace/adapters/initialize-workspace");
		const workspace = await initializeWorkspace({ templatesDir });
		vi.mocked(initializeWorkspace).mockResolvedValueOnce({ ...workspace, configPath });
		try {
			const application = await startLunaApplication({ templatesDir });
			await writeFile(
				configPath,
				[
					"[memory]",
					"enabled = true",
					'maintenance_cron = "0 5 * * *"',
					...["conversation", "event", "compaction", "voice"].flatMap((name) => [
						`[models.${name}]`,
						'model = "openai-codex/gpt-6.1-sol"',
						'thinking = "medium"',
					]),
					"[models.worker]",
					'default = "standard"',
					"[models.worker.choices.standard]",
					'model = "openai-codex/gpt-6.1-sol"',
					'thinking = "medium"',
					'description = "General background work."',
				].join("\n"),
			);

			fakes.watchers.get(configPath)?.onChange();
			await vi.waitFor(() => expect(fakes.recurringCrons).toEqual(["0 4 * * *", "0 5 * * *"]));
			await application.shutdown();
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	it("カタログにないモデルが設定されていたら起動しない", async () => {
		process.env = {
			...originalEnvironment,
			DISCORD_BOT_TOKEN: "discord-token",
			LOG_LEVEL: "error",
			LUNA_HOME: "/tmp/luna-test",
		};
		const { initializeWorkspace } =
			await import("../modules/workspace/adapters/initialize-workspace");
		const workspace = await initializeWorkspace({ templatesDir });
		vi.mocked(initializeWorkspace).mockResolvedValueOnce({
			...workspace,
			config: {
				...workspace.config,
				models: {
					...workspace.config.models,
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
			},
		});

		await expect(startLunaApplication({ templatesDir })).rejects.toThrow(
			"models.worker.choices.standard: unknown model openai-codex/no-such-model",
		);
		expect(fakes.client.login).not.toHaveBeenCalled();
	});
});

function deferred<T>(): {
	promise: Promise<T>;
	reject(error: Error): void;
} {
	let rejectPromise: ((error: Error) => void) | undefined;
	const promise = new Promise<T>((_resolve, reject) => {
		rejectPromise = reject;
	});
	return {
		promise,
		reject(error) {
			if (rejectPromise === undefined) throw new Error("deferred is not initialized");
			rejectPromise(error);
		},
	};
}
