import { describe, expect, it } from "vitest";

import { settleMicrotasks } from "../../../shared/testing/settle-microtasks";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import { DiscordConversationNames } from "./discord-conversation-names";

const CHANNEL_KEY = "discord:guild_channel:100:200";
const THREAD_KEY = "discord:guild_thread:100:200:300";
const DM_KEY = "discord:dm:400:500";

const GUILD = { id: "100", name: "Luna Lab" };
const CHANNEL = { id: "200", name: "general", guild: GUILD, parent: { name: "カテゴリ" } };
const THREAD = { id: "300", name: "相談", guild: GUILD, parent: CHANNEL };
const USER = { id: "500", username: "shun", globalName: "しゅん" };

describe("DiscordConversationNames", () => {
	it("キャッシュにあるチャンネル・スレッド・DMの相手の名前を、問い合わせずに返す", () => {
		const { names, discord } = setup({ channels: [CHANNEL, THREAD], users: [USER] });

		expect(names.nameOf(CHANNEL_KEY)).toEqual({
			kind: "guild_channel",
			guildName: "Luna Lab",
			channelName: "general",
		});
		expect(names.nameOf(THREAD_KEY)).toEqual({
			kind: "guild_thread",
			guildName: "Luna Lab",
			parentChannelName: "general",
			threadName: "相談",
		});
		expect(names.nameOf(DM_KEY)).toEqual({ kind: "dm", userName: "しゅん" });
		expect(discord.fetched).toEqual([]);
	});

	it("表示名のない相手はユーザー名で、親が見えないスレッドは親なしで返す", () => {
		const { names } = setup({
			channels: [{ ...THREAD, parent: null }],
			users: [{ ...USER, globalName: null }],
		});

		expect(names.nameOf(DM_KEY)).toEqual({ kind: "dm", userName: "shun" });
		expect(names.nameOf(THREAD_KEY)).toMatchObject({ parentChannelName: null });
	});

	it("Discord以外の会話は null を返し、問い合わせない", () => {
		const { names, discord } = setup({});

		expect(names.nameOf("http:webhook")).toBeNull();
		expect(discord.fetched).toEqual([]);
	});

	it("キャッシュにない会話は裏で1度だけ取得し、取得した後に名前を返す", async () => {
		const { names, discord, logger } = setup({ remoteChannels: [THREAD], remoteUsers: [USER] });

		expect(names.nameOf(THREAD_KEY)).toBeNull();
		expect(names.nameOf(THREAD_KEY)).toBeNull();
		expect(names.nameOf(DM_KEY)).toBeNull();
		await settleMicrotasks();

		expect(discord.fetched).toEqual(["channel:300", "user:500"]);
		expect(names.nameOf(THREAD_KEY)).toMatchObject({ threadName: "相談" });
		expect(names.nameOf(DM_KEY)).toEqual({ kind: "dm", userName: "しゅん" });
		expect(logger.entries).toEqual([]);
	});

	it("改名されたら新しい名前を返す", () => {
		const { names, discord } = setup({ channels: [CHANNEL] });

		discord.channels.set("200", { ...CHANNEL, name: "雑談" });

		expect(names.nameOf(CHANNEL_KEY)).toMatchObject({ channelName: "雑談" });
	});

	it("取得に失敗したら警告を記録し、10分たつまで取得し直さない", async () => {
		const { names, discord, logger, advance } = setup({});

		names.nameOf(CHANNEL_KEY);
		await settleMicrotasks();
		advance(10 * 60_000 - 1);
		expect(names.nameOf(CHANNEL_KEY)).toBeNull();
		expect(discord.fetched).toHaveLength(1);

		advance(1);
		names.nameOf(CHANNEL_KEY);
		await settleMicrotasks();

		expect(discord.fetched).toHaveLength(2);
		expect(logger.entries).toMatchObject([
			{ level: "warn", event: "discord.conversation_name_failed", context: {} },
			{ level: "warn", event: "discord.conversation_name_failed", context: {} },
		]);
	});

	it("取得できても名前が読めない応答は、警告を記録して null のままにする", async () => {
		const { names, logger } = setup({ remoteChannels: [{ id: "200", name: null, guild: GUILD }] });

		names.nameOf(CHANNEL_KEY);
		await settleMicrotasks();

		expect(names.nameOf(CHANNEL_KEY)).toBeNull();
		expect(logger.entries.map(({ event }) => event)).toEqual(["discord.conversation_name_failed"]);
	});
});

type Entity = Readonly<{ id: string; [field: string]: unknown }>;

type SetupInput = Readonly<{
	channels?: readonly Entity[];
	users?: readonly Entity[];
	remoteChannels?: readonly Entity[];
	remoteUsers?: readonly Entity[];
}>;

function setup(input: SetupInput) {
	const channels = byId(input.channels);
	const users = byId(input.users);
	const remoteChannels = byId(input.remoteChannels);
	const remoteUsers = byId(input.remoteUsers);
	const fetched: string[] = [];
	const logger = createRecordingLogger();
	let nowMs = Date.parse("2026-12-01T00:00:00.000Z");

	// 本物のクライアントと同じく、取得した結果をキャッシュに入れる。
	const fetchInto = async (cache: Map<string, Entity>, remote: Map<string, Entity>, id: string) => {
		await Promise.resolve();
		const entity = remote.get(id);
		if (entity === undefined) {
			throw new Error("Unknown");
		}
		cache.set(id, entity);
		return entity;
	};

	const names = new DiscordConversationNames({
		client: {
			cachedChannel: (id) => channels.get(id),
			cachedUser: (id) => users.get(id),
			fetchChannel: async (id) => {
				fetched.push(`channel:${id}`);
				return await fetchInto(channels, remoteChannels, id);
			},
			fetchUser: async (id) => {
				fetched.push(`user:${id}`);
				return await fetchInto(users, remoteUsers, id);
			},
		},
		logger,
		now: () => new Date(nowMs),
	});

	return {
		names,
		discord: { channels, fetched },
		logger,
		advance: (ms: number) => {
			nowMs += ms;
		},
	};
}

function byId(entities: readonly Entity[] = []): Map<string, Entity> {
	return new Map(entities.map((entity) => [entity.id, entity]));
}
