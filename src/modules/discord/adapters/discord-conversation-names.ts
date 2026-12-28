import type { Client } from "discord.js";
import { z } from "zod";

import type { LoggerPort } from "../../observability/ports/logger-port";
import type { DiscordConversationName } from "../domain/conversation-name";
import type { ConversationScope } from "../domain/conversation-scope";
import { parseDiscordConversationKey } from "../domain/discord-event";

// 削除されたスレッドのように取得できない会話を、画面の取得のたびに問い合わせないための間隔。
const LOOKUP_INTERVAL_MS = 10 * 60_000;

const nameSchema = z.string().min(1);
const channelSchema = z.object({ name: nameSchema, guild: z.object({ name: nameSchema }) });
const threadSchema = channelSchema.extend({ parent: z.object({ name: nameSchema }).nullable() });
const userSchema = z.object({ username: nameSchema, globalName: nameSchema.nullable() });

export type DiscordNameClient = Readonly<{
	cachedChannel(channelId: string): unknown;
	cachedUser(userId: string): unknown;
	// 取得した結果はクライアントのキャッシュに入る。
	fetchChannel(channelId: string): Promise<unknown>;
	fetchUser(userId: string): Promise<unknown>;
}>;

export function createDiscordNameClient(client: Client): DiscordNameClient {
	return {
		cachedChannel: (channelId) => client.channels.cache.get(channelId),
		cachedUser: (userId) => client.users.cache.get(userId),
		fetchChannel: async (channelId) => await client.channels.fetch(channelId),
		fetchUser: async (userId) => await client.users.fetch(userId),
	};
}

// 会話セッションのキーから名前を引く。改名に追従できるよう、名前はここに持たず毎回クライアントのキャッシュから読む。
// アーカイブ済みのスレッドや再起動前のDMはキャッシュにないため、裏で取得し、次に引かれたときに返す。
export class DiscordConversationNames {
	readonly #nextLookupAt = new Map<string, number>();

	constructor(
		private readonly dependencies: Readonly<{
			client: DiscordNameClient;
			logger: LoggerPort;
			now: () => Date;
		}>,
	) {}

	nameOf(sessionKey: string): DiscordConversationName | null {
		const scope = parseDiscordConversationKey(sessionKey);
		if (scope == null) {
			return null;
		}

		const name = this.#readCache(scope);
		if (name == null) {
			this.#lookUpIfDue(sessionKey, scope);
		}

		return name;
	}

	#readCache(scope: ConversationScope): DiscordConversationName | null {
		const { client } = this.dependencies;

		switch (scope.kind) {
			case "guild_channel": {
				const channel = channelSchema.safeParse(client.cachedChannel(scope.channelId));
				if (!channel.success) {
					return null;
				}
				return {
					kind: "guild_channel",
					guildName: channel.data.guild.name,
					channelName: channel.data.name,
				};
			}
			case "guild_thread": {
				const thread = threadSchema.safeParse(client.cachedChannel(scope.threadId));
				if (!thread.success) {
					return null;
				}
				return {
					kind: "guild_thread",
					guildName: thread.data.guild.name,
					parentChannelName: thread.data.parent?.name ?? null,
					threadName: thread.data.name,
				};
			}
			case "dm": {
				const user = userSchema.safeParse(client.cachedUser(scope.userId));
				if (!user.success) {
					return null;
				}
				return { kind: "dm", userName: user.data.globalName ?? user.data.username };
			}
			default: {
				const unexpected: never = scope;
				throw new Error(`Unexpected conversation scope: ${JSON.stringify(unexpected)}.`);
			}
		}
	}

	#lookUpIfDue(sessionKey: string, scope: ConversationScope): void {
		const nowMs = this.dependencies.now().getTime();
		const nextLookupAt = this.#nextLookupAt.get(sessionKey);
		if (nextLookupAt !== undefined && nowMs < nextLookupAt) {
			return;
		}

		this.#nextLookupAt.set(sessionKey, nowMs + LOOKUP_INTERVAL_MS);
		void this.#lookUp(sessionKey, scope);
	}

	async #lookUp(sessionKey: string, scope: ConversationScope): Promise<void> {
		try {
			await this.#fetch(scope);
			if (this.#readCache(scope) == null) {
				throw new Error("Discord did not provide a name for the conversation.");
			}
		} catch (error: unknown) {
			// セッションを文脈に付けると、このログ自体が「出来事」に残る会話となり、取得を繰り返す理由になってしまう。
			this.dependencies.logger.warn("discord.conversation_name_failed", { error, sessionKey });
		}
	}

	async #fetch(scope: ConversationScope): Promise<void> {
		const { client } = this.dependencies;

		switch (scope.kind) {
			case "guild_channel":
				await client.fetchChannel(scope.channelId);
				return;
			case "guild_thread":
				await client.fetchChannel(scope.threadId);
				return;
			case "dm":
				await client.fetchUser(scope.userId);
				return;
			default: {
				const unexpected: never = scope;
				throw new Error(`Unexpected conversation scope: ${JSON.stringify(unexpected)}.`);
			}
		}
	}
}
