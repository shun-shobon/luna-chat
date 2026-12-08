import { randomUUID } from "node:crypto";

import type { Context } from "@deepseek-ai/cordis";

import {
	createDiscordCommandClient,
	DiscordCommandAdapter,
} from "./adapters/discord-command-adapter";
import { DiscordConversationController } from "./adapters/discord-conversation-controller";
import { DiscordGatewayAdapter } from "./adapters/discord-gateway-adapter";
import { createDiscordConversationSession, DISCORD_EVENT_SOURCE } from "./domain/discord-event";

// Gateway の受信とスラッシュコマンド。タスクとオートメーションを起動した後に受け付けを始めるため、
// Discord への接続とは別のプラグインにして後から読み込む。
export const discordGatewayPlugin = {
	name: "discord-gateway",
	inject: ["log", "lifecycle", "discord", "conversation", "inputs", "agent", "workspace"],
	apply(ctx: Context): void {
		const logger = ctx.log.logger;
		const { client } = ctx.discord;
		const { discord: discordConfig } = ctx.workspace.config;
		const { allowedChannels } = ctx.workspace;
		const conversation = ctx.conversation;
		let commands: DiscordCommandAdapter | undefined;

		ctx.lifecycle.register({
			start: async () => {
				const lunaUserId = ctx.discord.userId();
				commands = new DiscordCommandAdapter(
					createDiscordCommandClient(client),
					conversation,
					ctx.agent,
					discordConfig.allowDm,
					allowedChannels,
					(error) => logger.error("discord.command_failed", { error }),
				);
				await commands.start();

				ctx.inputs.source(DISCORD_EVENT_SOURCE, (sink) => {
					const controller = new DiscordConversationController(
						{
							accept: (input) => sink.accept(input),
							acceptFollowUp: (input, targetId) => sink.acceptFollowUp(input, targetId),
							remember: (sessionKey, id) => conversation.remember(sessionKey, id),
							typing: (session, participantId) => conversation.typing(session, participantId),
							hasSession: (sessionKey) => conversation.hasSession(sessionKey),
						},
						lunaUserId,
						{
							allowDm: discordConfig.allowDm,
							allowedChannelIds: allowedChannels.ids,
							createId: randomUUID,
							now: () => new Date(),
							// 音声は任意のプラグインなので、読み込まれていなければ VC に紐づいた会話はない。
							isVoiceBound: (sessionKey) => ctx.get("voice")?.isBound(sessionKey) ?? false,
							onAccepted: (event) => {
								logger
									.child({
										conversationScope: JSON.stringify(event.scope),
										conversationSession: createDiscordConversationSession(event.scope).key,
									})
									.info(
										"conversation.message_accepted",
										{ authorId: event.message.author.id, messageId: event.message.id },
										event.message,
									);
							},
							onError: (error, event) => {
								logger.error("discord.gateway_event_failed", { error, event });
							},
						},
					);
					const gateway = new DiscordGatewayAdapter(client, controller);
					gateway.start();
					return () => gateway.stop();
				});
			},
			stopIntake: () => commands?.stop(),
		});
	},
};
