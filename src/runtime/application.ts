import type { Context, Fiber } from "@deepseek-ai/cordis";

import { AgentService } from "../kernel/agent-service";
import { createLunaContext } from "../kernel/context";
import { ConversationService } from "../kernel/conversation-service";
import { InputBus } from "../kernel/input-bus";
import { WorkspaceService } from "../kernel/workspace-service";
import { automationPlugin } from "../modules/automation/automation-plugin";
import { dashboardPlugin } from "../modules/dashboard/dashboard-plugin";
import { discordGatewayPlugin } from "../modules/discord/discord-gateway-plugin";
import { discordPlugin } from "../modules/discord/discord-plugin";
import { assistPlugin } from "../modules/home-assistant/assist-plugin";
import { homeAssistantPlugin } from "../modules/home-assistant/home-assistant-plugin";
import { httpPlugin } from "../modules/http/http-plugin";
import { intentPlugin } from "../modules/intent/intent-plugin";
import { minecraftPlugin } from "../modules/minecraft/minecraft-plugin";
import type { LoggerPort } from "../modules/observability/ports/logger-port";
import { tasksPlugin } from "../modules/task/task-plugin";
import { waitPlugin } from "../modules/tool/tool-plugin";
import { voicePlugin } from "../modules/voice/voice-plugin";
import { initializeWorkspace } from "../modules/workspace/adapters/initialize-workspace";
import { coreInstructionsPlugin } from "./core-instructions-plugin";
import { PluginHost } from "./plugin-host";
import { readRuntimeEnvironment } from "./runtime-environment";

type LunaApplication = Readonly<{
	context: Context;
	plugins: PluginHost;
	shutdown(): Promise<void>;
}>;

export async function startLunaApplication(
	options: Readonly<{ startupSignal?: AbortSignal; templatesDir: string }>,
): Promise<LunaApplication> {
	options.startupSignal?.throwIfAborted();
	const startedAt = new Date();
	const environment = readRuntimeEnvironment(process.env);
	const workspace = await initializeWorkspace({
		lunaHome: environment.lunaHome,
		templatesDir: options.templatesDir,
	});
	const root = await createLunaContext({
		log: { level: environment.logLevel, now: () => new Date() },
	});
	const logger = root.log.logger;
	const kernel: Fiber[] = [];
	const loadKernel = async (fiber: PromiseLike<Fiber>): Promise<void> => {
		kernel.push(await fiber);
	};
	const plugins = new PluginHost(root);

	// abort時は待機中のログインを解くだけにする。後始末はcatchで1回だけ行う。
	const abortStartup = () => {
		const discord = root.get("discord");
		if (discord === undefined) return;
		void Promise.allSettled([discord.client.destroy()]).then((results) => {
			logCleanupFailures(results, logger, "application.startup_cleanup_failed");
		});
	};
	options.startupSignal?.addEventListener("abort", abortStartup, { once: true });
	try {
		await loadKernel(root.plugin(WorkspaceService, workspace));
		await loadKernel(root.plugin(AgentService, { parentEnvironment: process.env }));
		await loadKernel(root.plugin(ConversationService));
		await loadKernel(root.plugin(InputBus, root.conversation));

		// 読み込む順が起動の順になる。タスクとオートメーションを起動してから Discord・HTTP・ダッシュボードの受け付けを始め、
		// 最後に Home Assistant へ接続する。
		const { config } = workspace;
		await plugins.load("core-instructions", coreInstructionsPlugin, undefined);
		await plugins.load("wait", waitPlugin, undefined);
		await plugins.load("discord", discordPlugin, { token: environment.discordBotToken });
		if (config.voice !== undefined) await plugins.load("voice", voicePlugin, config.voice);
		await plugins.load("tasks", tasksPlugin, undefined);
		if (config.minecraft !== undefined) {
			await plugins.load("minecraft", minecraftPlugin, config.minecraft);
		}
		await plugins.load("intent", intentPlugin, undefined);
		await plugins.load("automation", automationPlugin, { parentEnvironment: process.env });
		await plugins.load("discord-gateway", discordGatewayPlugin, undefined);
		await plugins.load("http", httpPlugin, {
			hostname: environment.httpHost,
			port: environment.httpPort,
		});
		await plugins.load("assist", assistPlugin, undefined);
		await plugins.load("dashboard", dashboardPlugin, {
			hostname: environment.dashboardHost,
			port: environment.dashboardPort,
			startedAt,
		});
		if (environment.homeAssistant !== undefined) {
			await plugins.load("home-assistant", homeAssistantPlugin, environment.homeAssistant);
		}
		options.startupSignal?.throwIfAborted();
		await plugins.start(options.startupSignal);
		logger.info("application.started");
	} catch (error: unknown) {
		options.startupSignal?.removeEventListener("abort", abortStartup);
		// 起動の失敗では、受け付けた入力の完了や記憶の保存を待たずに閉じる。
		const failures = await root.lifecycle.shutdown({ drain: false });
		await disposeAll(plugins, kernel);
		for (const failure of failures) {
			logger.error("application.startup_cleanup_failed", { error: failure });
		}
		throw error;
	}
	options.startupSignal?.removeEventListener("abort", abortStartup);

	let shutdownPromise: Promise<void> | undefined;
	return {
		context: root,
		plugins,
		shutdown: async () => {
			shutdownPromise ??= shutdownApplication(root, plugins, kernel);
			await shutdownPromise;
		},
	};
}

async function shutdownApplication(
	root: Context,
	plugins: PluginHost,
	kernel: readonly Fiber[],
): Promise<void> {
	const logger = root.log.logger;
	logger.info("application.shutdown_started");
	const failures = [...(await root.lifecycle.shutdown({ drain: true }))];
	await disposeAll(plugins, kernel);
	for (const error of failures) {
		logger.error("application.shutdown_cleanup_failed", { error });
	}
	logger.info("application.shutdown_completed");
	await root.log.flush().catch((error: unknown) => failures.push(error));
	if (failures.length > 0) throw new AggregateError(failures, "Application shutdown failed");
}

// 段はすべて済んでいるので、残るのはツール・指示・入力源などの登録を外すことだけ。
async function disposeAll(plugins: PluginHost, kernel: readonly Fiber[]): Promise<void> {
	await plugins.unloadAll();
	for (const fiber of kernel.toReversed()) await fiber.dispose();
}

function logCleanupFailures(
	results: readonly PromiseSettledResult<void>[],
	logger: LoggerPort,
	event: string,
): void {
	for (const result of results) {
		if (result.status === "rejected") logger.error(event, { error: result.reason });
	}
}
