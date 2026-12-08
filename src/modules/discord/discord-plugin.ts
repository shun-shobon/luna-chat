import { randomUUID } from "node:crypto";

import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";
import type { Client } from "discord.js";

import { PROMPT_ORDER } from "../../kernel/prompt-order";
import { DiscordActionAdapter } from "./adapters/discord-action-adapter";
import { DiscordConversationDelegation } from "./adapters/discord-conversation-delegation";
import { DiscordConversationHistory } from "./adapters/discord-conversation-history";
import { createDiscordGatewayClient } from "./adapters/discord-gateway-adapter";
import { createDiscordReadClient, DiscordReadAdapter } from "./adapters/discord-read-adapter";
import {
	createDiscordReadToolProvider,
	createDiscordToolProvider,
} from "./adapters/discord-tool-provider";
import { resolveSendFile } from "./adapters/filesystem-send-file-resolver";
import { TypingLeaseRegistry } from "./application/typing-lease-registry";
import { DISCORD_CAPABILITY_INSTRUCTIONS } from "./discord-capability-instructions";
import { DISCORD_EVENT_SOURCE } from "./domain/discord-event";
import { discordIdSchema } from "./domain/discord-id";

const TYPING_REFRESH_INTERVAL_MS = 8_000;

declare module "@deepseek-ai/cordis" {
	interface Context {
		discord: DiscordService;
	}
}

// Discord のクライアント。音声と Gateway の受信はこれを使う。
class DiscordService extends Service {
	readonly client: Client;

	constructor(ctx: Context, client: Client) {
		super(ctx, "discord");
		this.client = client;
	}

	// ログインした後にだけ読める。
	userId(): string {
		return discordIdSchema.parse(this.client.user?.id);
	}
}

export const discordInstructionsPlugin = {
	name: "discord-instructions",
	inject: ["prompt"],
	apply(ctx: Context): void {
		ctx.prompt.add("discord-capability", DISCORD_CAPABILITY_INSTRUCTIONS, {
			profiles: ["conversation", "event"],
			order: PROMPT_ORDER.discordCapability,
		});
	},
};

export type DiscordPluginConfig = Readonly<{ token: string }>;

export const discordPlugin = {
	name: "discord",
	provide: "discord",
	inject: ["log", "lifecycle", "tools", "prompt", "conversation", "workspace"],
	async apply(ctx: Context, config: DiscordPluginConfig): Promise<void> {
		const logger = ctx.log.logger;
		const { config: workspaceConfig } = ctx.workspace;
		const conversation = ctx.conversation;

		const client = createDiscordGatewayClient({ voice: workspaceConfig.voice !== undefined });
		const typing = new TypingLeaseRegistry(TYPING_REFRESH_INTERVAL_MS, (error, context) => {
			logger.error("discord.typing.refresh_failed", { error, ...context });
		});
		const actions = new DiscordActionAdapter(client, resolveSendFile, typing);
		const delegation = new DiscordConversationDelegation(client, {
			accept: (input) => conversation.accept(input),
			allowDm: workspaceConfig.discord.allowDm,
			createId: randomUUID,
			now: () => new Date(),
		});
		const read = new DiscordReadAdapter(createDiscordReadClient(client));

		ctx.tools.register(createDiscordToolProvider({ actions, delegation, read }), {
			profiles: ["conversation", "event"],
		});
		ctx.tools.register(createDiscordReadToolProvider(read), { profiles: ["worker"] });
		conversation.history(DISCORD_EVENT_SOURCE, new DiscordConversationHistory(read));
		await ctx.plugin(discordInstructionsPlugin);

		ctx.lifecycle.register({ close: () => typing.releaseAll() });
		ctx.lifecycle.register({
			start: async () => {
				await client.login(config.token);
			},
			close: async () => await client.destroy(),
		});
		await ctx.plugin(DiscordService, client);
	},
};
