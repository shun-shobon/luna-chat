import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import { PROMPT_ORDER } from "../../kernel/prompt-order";
import { SystemAutomationClock } from "../automation/adapters/system-clock";
import {
	createNodeHomeAssistantSocket,
	HomeAssistantConnection,
} from "./adapters/home-assistant-connection";
import { HomeAssistantRegistry } from "./adapters/home-assistant-registry";
import { HomeAssistantRestClient } from "./adapters/home-assistant-rest-client";
import { createHomeAssistantToolProvider } from "./adapters/home-assistant-tool-provider";
import { WatchConfigFile } from "./adapters/watch-config-file";
import { StateChangeWatcher } from "./application/state-change-watcher";
import type { HomeAssistantStatus } from "./domain/home-assistant-status";
import {
	HOME_ASSISTANT_TOOL_INSTRUCTIONS,
	HOME_ASSISTANT_WATCH_INSTRUCTIONS,
} from "./home-assistant-instructions";

declare module "@deepseek-ai/cordis" {
	interface Context {
		"home-assistant": HomeAssistantService;
	}
}

class HomeAssistantService extends Service {
	private readonly watcher: StateChangeWatcher;

	constructor(ctx: Context, watcher: StateChangeWatcher) {
		super(ctx, "home-assistant");
		this.watcher = watcher;
	}

	status(): HomeAssistantStatus {
		return this.watcher.status();
	}
}

export type HomeAssistantPluginConfig = Readonly<{ url: URL; token: string }>;

export const homeAssistantPlugin = {
	name: "home-assistant",
	provide: "home-assistant",
	inject: ["log", "lifecycle", "tools", "prompt", "conversation", "inputs", "workspace"],
	async apply(ctx: Context, config: HomeAssistantPluginConfig): Promise<void> {
		const logger = ctx.log.logger;
		const conversation = ctx.conversation;
		const clock = new SystemAutomationClock();
		const connection = new HomeAssistantConnection({
			url: config.url,
			token: config.token,
			createSocket: createNodeHomeAssistantSocket,
			logger,
			now: () => clock.now(),
			setTimer: (delayMs, callback) => clock.setTimer(delayMs, callback),
			onStateChanged: (change) => watcher.handle(change),
		});
		const watcher = new StateChangeWatcher({
			config: new WatchConfigFile(
				resolve(ctx.workspace.workspaceDir, "home-assistant.toml"),
				logger,
			),
			conversation: { accept: (input) => conversation.accept(input) },
			connectionStatus: () => connection.status(),
			createId: randomUUID,
			logger,
			now: () => clock.now(),
		});

		ctx.tools.register(
			createHomeAssistantToolProvider({
				rest: new HomeAssistantRestClient({ baseUrl: config.url, token: config.token, fetch }),
				registry: new HomeAssistantRegistry({ connection, now: () => clock.now() }),
			}),
			{ profiles: ["conversation", "event", "worker"] },
		);
		ctx.prompt.add("home-assistant-tool", HOME_ASSISTANT_TOOL_INSTRUCTIONS, {
			profiles: ["conversation", "event", "worker"],
			order: PROMPT_ORDER.homeAssistantTool,
		});
		ctx.prompt.add("home-assistant-watch", HOME_ASSISTANT_WATCH_INSTRUCTIONS, {
			profiles: ["conversation", "event"],
			order: PROMPT_ORDER.homeAssistantWatch,
		});
		await ctx.plugin(HomeAssistantService, watcher);

		ctx.lifecycle.register({
			// 状態変化は WebSocket から届くので、接続を始めることが入力源を始めることになる。
			start: () => {
				ctx.inputs.source("home-assistant", () => {
					connection.start();
					return () => watcher.stopIntake();
				});
			},
			close: () => connection.stop(),
		});
	},
};
