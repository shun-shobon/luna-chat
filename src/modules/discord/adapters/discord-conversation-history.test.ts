import { SnowflakeUtil } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import {
	createDiscordConversationSession,
	createDiscordMessageDeletedEvent,
	createDiscordMessageEvent,
} from "../domain/discord-event";
import type { DiscordMessage } from "../domain/discord-message";
import type { DiscordReadPort } from "../ports/discord-read-port";
import { DiscordConversationHistory } from "./discord-conversation-history";

const scope = { kind: "guild_channel", guildId: "300", channelId: "200" } as const;

describe("DiscordConversationHistory", () => {
	it("Discordの100件上限をcursor paginationして同じLunaEvent形式へ変換する", async () => {
		const readMessageHistory = vi
			.fn<DiscordReadPort["readMessageHistory"]>()
			.mockResolvedValueOnce(Array.from({ length: 100 }, (_, index) => message(index + 101)))
			.mockResolvedValueOnce(Array.from({ length: 50 }, (_, index) => message(index + 51)));
		const history = new DiscordConversationHistory(createReadPort({ readMessageHistory }));

		const result = await history.fetchBefore(
			createDiscordConversationSession(scope),
			createDiscordMessageEvent(createDiscordConversationSession(scope), message(201)),
			150,
		);

		expect(readMessageHistory).toHaveBeenNthCalledWith(1, {
			beforeMessageId: "201",
			channelId: "200",
			limit: 100,
		});
		expect(readMessageHistory).toHaveBeenNthCalledWith(2, {
			beforeMessageId: "101",
			channelId: "200",
			limit: 50,
		});
		expect(result).toHaveLength(150);
		expect(result[0]).toEqual(
			createDiscordMessageEvent(createDiscordConversationSession(scope), message(51)),
		);
		expect(result.at(-1)).toEqual(
			createDiscordMessageEvent(createDiscordConversationSession(scope), message(200)),
		);
	});

	it("委譲Eventから始まるsessionは委譲時刻より前の履歴を取得する", async () => {
		const readMessageHistory = vi
			.fn<DiscordReadPort["readMessageHistory"]>()
			.mockResolvedValueOnce([message(101)]);
		const history = new DiscordConversationHistory(createReadPort({ readMessageHistory }));
		const occurredAt = new Date("2026-07-23T00:00:00.000Z");

		const result = await history.fetchBefore(
			createDiscordConversationSession(scope),
			createDiscordMessageDeletedEvent(createDiscordConversationSession(scope), {
				id: "event-1",
				messageId: "102",
				occurredAt,
			}),
			20,
		);

		const cursor = readMessageHistory.mock.calls[0]?.[0].beforeMessageId;
		expect(cursor).toBeDefined();
		expect(SnowflakeUtil.timestampFrom(cursor ?? "")).toBe(occurredAt.getTime());
		expect(result).toEqual([
			createDiscordMessageEvent(createDiscordConversationSession(scope), message(101)),
		]);
	});

	it("不正なsession contextを拒否する", async () => {
		const history = new DiscordConversationHistory(createReadPort({}));
		const before = createDiscordMessageEvent(createDiscordConversationSession(scope), message(201));

		await expect(
			history.fetchBefore(
				{ key: "discord:guild_channel:300:200", source: "discord/main", context: null },
				before,
				1,
			),
		).rejects.toThrow(ZodError);
	});

	it("Discordメッセージ以外のeventはoccurredAt時点より前の履歴を読む", async () => {
		const readMessageHistory = vi.fn<DiscordReadPort["readMessageHistory"]>(async () => []);
		const history = new DiscordConversationHistory(createReadPort({ readMessageHistory }));
		const occurredAt = "2026-10-19T00:00:00.000Z";

		await history.fetchBefore(
			createDiscordConversationSession(scope),
			{
				id: "event-1",
				type: "luna.session.message.v1",
				source: "luna/session",
				occurredAt,
				data: null,
			},
			1,
		);

		const cursor = readMessageHistory.mock.calls[0]?.[0].beforeMessageId;
		expect(cursor === undefined ? undefined : SnowflakeUtil.timestampFrom(cursor)).toBe(
			Date.parse(occurredAt),
		);
	});
});

function createReadPort(overrides: Partial<DiscordReadPort>): DiscordReadPort {
	return {
		listChannels: vi.fn(),
		listGuildEmojis: vi.fn(),
		readMessageHistory: vi.fn(),
		...overrides,
	};
}

function message(id: number): DiscordMessage {
	return {
		id: String(id),
		timestamp: "2026-07-23T00:00:00.000Z",
		kind: "default",
		guild: { id: "300", name: "Luna Lab" },
		channel: { id: "200", name: "general" },
		author: { id: "100", kind: "human", username: "alice", displayName: "Alice" },
		content: String(id),
		attachments: [],
		stickers: [],
		reactions: [],
		mentions: { users: [], roles: [], channels: [], everyone: false },
		replyTo: null,
	};
}
