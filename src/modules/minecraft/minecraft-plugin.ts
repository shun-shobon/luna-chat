import { resolve } from "node:path";

import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import { PROMPT_ORDER } from "../../kernel/prompt-order";
import { MINECRAFT_WORKER_NAME } from "../workspace/domain/workspace-config";
import type { MinecraftSetting } from "../workspace/domain/workspace-config";
import { JsonWorldMemoryStore } from "./adapters/json-world-memory-store";
import { createMinecraftToolProvider } from "./adapters/minecraft-tool-provider";
import { createMineflayerConnector, spawnMineflayerWorker } from "./adapters/mineflayer-connection";
import { PiDecisionModel } from "./adapters/pi-decision-model";
import { MinecraftPlayService } from "./application/minecraft-play-service";
import type { MinecraftStatus } from "./domain/minecraft-status";
import { MINECRAFT_WORKER_INSTRUCTIONS } from "./minecraft-instructions";

declare module "@deepseek-ai/cordis" {
	interface Context {
		minecraft: MinecraftService;
	}
}

class MinecraftService extends Service {
	private readonly play: MinecraftPlayService;

	constructor(ctx: Context, play: MinecraftPlayService) {
		super(ctx, "minecraft");
		this.play = play;
	}

	snapshot(): MinecraftStatus {
		return this.play.snapshot();
	}
}

export const minecraftPlugin = {
	name: "minecraft",
	provide: "minecraft",
	inject: ["log", "lifecycle", "tasks", "tools", "prompt", "agent", "workspace"],
	async apply(ctx: Context, setting: MinecraftSetting): Promise<void> {
		const { lunaHomeDir, workspaceDir } = ctx.workspace;
		const decisions = await PiDecisionModel.create({
			...setting.decisionModel,
			timeoutMs: setting.decisionTimeoutMs,
			fetch: globalThis.fetch,
		});
		const play = new MinecraftPlayService({
			connect: createMineflayerConnector(
				{
					host: setting.host,
					port: setting.port,
					username: setting.username,
					actionsDir: resolve(workspaceDir, "minecraft", "actions"),
				},
				spawnMineflayerWorker,
			),
			decisions,
			memory: new JsonWorldMemoryStore(
				resolve(lunaHomeDir, "minecraft", setting.world, "memory.json"),
			),
			logger: ctx.log.logger,
			now: () => new Date(),
			schedule: (callback, milliseconds) => {
				const timer = setTimeout(callback, milliseconds);
				return () => clearTimeout(timer);
			},
			settings: {
				world: setting.world,
				decisionTimeoutMs: setting.decisionTimeoutMs,
				plannerIntervalMs: setting.plannerIntervalMs,
			},
		});
		// タスクのセッションを閉じるとプレイも終わるが、ワーカーが残らないよう直接も止める。
		ctx.lifecycle.register({ close: async () => await play.stop() });
		ctx.agent.validateModel("minecraft", setting.planner);

		await ctx.tasks.worker({
			name: MINECRAFT_WORKER_NAME,
			description: setting.planner.description,
			model: {
				provider: setting.planner.provider,
				model: setting.planner.model,
				thinking: setting.planner.thinking,
			},
			exclusive: true,
		});
		ctx.tools.register(createMinecraftToolProvider(play), {
			profiles: [`worker:${MINECRAFT_WORKER_NAME}`],
		});
		ctx.prompt.add("minecraft-worker", MINECRAFT_WORKER_INSTRUCTIONS, {
			profiles: [`worker:${MINECRAFT_WORKER_NAME}`],
			order: PROMPT_ORDER.minecraftWorker,
		});
		await ctx.plugin(MinecraftService, play);
	},
};
