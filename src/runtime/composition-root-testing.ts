import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { ChannelType } from "discord.js";
import { onTestFinished, vi } from "vitest";

import { createDiscordGatewayClient } from "../modules/discord/adapters/discord-gateway-adapter";
import { serializeWorkspaceConfig } from "../modules/workspace/adapters/config-toml";
import type { WorkspaceConfig } from "../modules/workspace/domain/workspace-config";
import { createAgentModels } from "./agent-runtime";
import { startLunaApplication } from "./composition-root";
import type { RuntimeAdapters } from "./runtime-adapters";

const templatesDir = resolve(import.meta.dirname, "../../templates");
const builtinSkillsDir = resolve(import.meta.dirname, "../builtin-skills");
// ダッシュボードのサーバーは差し替えるため、ページを読みに行かない。
const dashboardAssetsDir = resolve(import.meta.dirname, "../../dist/dashboard");

// 一時ディレクトリの LUNA_HOME と、プロセスの外へ出ない接点で、アプリケーション全体を組み立てる。
export async function createApplicationHarness(
	config: WorkspaceConfig,
	overrides: Partial<RuntimeAdapters> = {},
) {
	const lunaHome = await mkdtemp(join(tmpdir(), "luna-composition-"));
	const workspaceDir = join(lunaHome, "workspace");
	const configPath = join(lunaHome, "config.toml");
	const writeConfig = async (next: WorkspaceConfig): Promise<void> => {
		await writeFile(configPath, serializeWorkspaceConfig(next));
	};
	await mkdir(workspaceDir);
	await writeConfig(config);
	vi.stubEnv("DISCORD_BOT_TOKEN", "discord-token");
	vi.stubEnv("LOG_LEVEL", "error");
	vi.stubEnv("LUNA_HOME", lunaHome);

	const discord = createFakeDiscord();
	const recurringCrons: string[] = [];
	const fileChanges = new Map<string, () => void>();
	onTestFinished(async () => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		await rm(lunaHome, { recursive: true, force: true });
	});

	const adapters: RuntimeAdapters = {
		createAgentModels,
		createDiscordClient: () => discord.client,
		createFileWatcher: (path) => ({
			start: ({ onChange }) => {
				fileChanges.set(path, onChange);
				return Promise.resolve();
			},
			close: () => Promise.resolve(),
		}),
		createScheduleTimer: () => ({
			schedule: (cronTime) => {
				if (typeof cronTime !== "string") throw new TypeError("Unexpected one-shot schedule");
				recurringCrons.push(cronTime);
				return { nextRunAt: () => null, stop: () => undefined };
			},
		}),
		createUsageFetchers: () => {
			const loggedOut = () =>
				Promise.resolve({ status: "unavailable", reason: "logged_out" } as const);
			return { "openai-codex": loggedOut, "claude-code": loggedOut, antigravity: loggedOut };
		},
		startDashboardServer: () => Promise.resolve({ close: () => Promise.resolve(), port: 3001 }),
		startHttpEventServer: () => Promise.resolve({ close: () => Promise.resolve(), port: 3000 }),
		...overrides,
	};

	return {
		discord,
		lunaHome,
		recurringCrons,
		workspaceDir,
		writeConfig,
		notifyConfigChanged: () => {
			const onChange = fileChanges.get(configPath);
			if (onChange === undefined) throw new Error("config.toml is not watched");
			onChange();
		},
		start: async (startupSignal?: AbortSignal) =>
			await startLunaApplication({
				adapters,
				templatesDir,
				dashboardAssetsDir,
				skillDirectories: {
					user: join(lunaHome, "user-skills"),
					builtin: builtinSkillsDir,
				},
				...(startupSignal === undefined ? {} : { startupSignal }),
			}),
	};
}

// 本物の Client のうち、Discord と通信する部分だけを差し替える。
function createFakeDiscord() {
	const client = createDiscordGatewayClient();
	const createCommand = vi.fn(() => Promise.resolve());
	const send = vi.fn(() => Promise.resolve({ id: "500" }));
	const channel = {
		id: "200",
		guildId: "300",
		type: ChannelType.GuildText,
		isSendable: () => true,
		isTextBased: () => true,
		messages: { fetch: () => Promise.resolve(new Map()) },
		send,
		sendTyping: () => Promise.resolve(),
	};
	Object.defineProperties(client, {
		application: { value: { commands: { create: createCommand } } },
		user: { value: { id: "999" } },
	});
	Object.defineProperty(client.channels, "fetch", { value: () => Promise.resolve(channel) });
	return {
		client,
		createCommand,
		destroy: vi.spyOn(client, "destroy"),
		login: vi.spyOn(client, "login").mockResolvedValue("token"),
		send,
	};
}
