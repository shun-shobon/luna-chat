import { describe, expect, it, vi } from "vitest";

import { DiscordActionAdapter } from "./discord-action-adapter";
import type {
	DiscordActionClient,
	MessageChannel,
	SendableChannel,
} from "./discord-action-adapter";

describe("DiscordActionAdapter", () => {
	it("DM channelを開いてmessageを送信する", async () => {
		const dm = createChannel();
		const client = createClient(createChannel(), dm);
		const adapter = createAdapter(client);

		await expect(
			adapter.execute({
				kind: "send_message",
				target: { kind: "dm_user", userId: "100" },
				content: "hello",
			}),
		).resolves.toEqual({
			actionKind: "send_message",
			detail: { channelId: "200", messageId: "300" },
		});
		expect(client.users.createDM).toHaveBeenCalledWith("100");
		expect(client.channels.fetch).not.toHaveBeenCalled();
		expect(dm.send).toHaveBeenCalledWith({ content: "hello" });
	});

	it("reply失敗を通常投稿へ変換しない", async () => {
		const reply = vi.fn(async () => {
			throw new Error("unknown message");
		});
		const channel = createChannel({ reply });
		const adapter = createAdapter(createClient(channel));

		await expect(
			adapter.execute({
				kind: "reply_message",
				channelId: "200",
				messageId: "300",
				content: "hello",
			}),
		).rejects.toThrow("unknown message");
		expect(channel.send).not.toHaveBeenCalled();
	});

	it("Luna自身のmessageの本文を置き換え、削除する", async () => {
		const channel = createChannel({ authorId: "999" });
		const adapter = createAdapter(createClient(channel));

		await expect(
			adapter.execute({
				kind: "edit_message",
				channelId: "200",
				messageId: "300",
				content: "fixed",
			}),
		).resolves.toEqual({
			actionKind: "edit_message",
			detail: { channelId: "200", messageId: "300" },
		});
		await expect(
			adapter.execute({ kind: "delete_message", channelId: "200", messageId: "300" }),
		).resolves.toEqual({
			actionKind: "delete_message",
			detail: { channelId: "200", messageId: "300" },
		});
		expect(channel.message.edit).toHaveBeenCalledWith({ content: "fixed" });
		expect(channel.message.delete).toHaveBeenCalledOnce();
	});

	it.each([
		{ kind: "edit_message", channelId: "200", messageId: "300", content: "fixed" },
		{ kind: "delete_message", channelId: "200", messageId: "300" },
	] as const)("他人のmessageは$kindせずに失敗する", async (action) => {
		const channel = createChannel({ authorId: "100" });
		const adapter = createAdapter(createClient(channel));

		await expect(adapter.execute(action)).rejects.toThrow(
			"Discord message is not the bot's own: 300",
		);
		expect(channel.message.edit).not.toHaveBeenCalled();
		expect(channel.message.delete).not.toHaveBeenCalled();
	});

	it.each([
		{ emoji: { kind: "custom", id: "400", name: "luna" }, key: "400" },
		{ emoji: { kind: "unicode", value: "👍" }, key: "👍" },
	] as const)(
		"Luna自身のreactionをdiscord.jsのキャッシュキーで引いて削除する: $key",
		async ({ emoji, key }) => {
			const remove = vi.fn(async () => undefined);
			const cache = new Map<string, { users: { remove(): Promise<unknown> } }>([
				[key, { users: { remove } }],
			]);
			const adapter = createAdapter(
				createClient(createChannel({ resolve: (emojiKey: string) => cache.get(emojiKey) ?? null })),
			);

			await adapter.execute({ kind: "remove_reaction", channelId: "200", messageId: "300", emoji });

			expect(remove).toHaveBeenCalledOnce();
		},
	);
});

function createAdapter(client: DiscordActionClient): DiscordActionAdapter {
	return new DiscordActionAdapter(client, async (file) => file);
}

function createClient(
	channel: ReturnType<typeof createChannel>,
	dm: ReturnType<typeof createChannel> = createChannel(),
) {
	return {
		user: { id: "999" },
		channels: { fetch: vi.fn(async (_channelId: string) => channel) },
		users: { createDM: vi.fn(async (_userId: string) => dm) },
	} satisfies DiscordActionClient;
}

function createChannel(
	overrides: {
		authorId?: string;
		reply?: (options: unknown) => Promise<{ id: string }>;
		resolve?: (emoji: string) => { users: { remove(): Promise<unknown> } } | null;
	} = {},
) {
	const message = {
		author: { id: overrides.authorId ?? "999" },
		reply: overrides.reply ?? vi.fn(async () => ({ id: "301" })),
		edit: vi.fn(async (_options: unknown) => undefined),
		delete: vi.fn(async () => undefined),
		react: vi.fn(async () => undefined),
		reactions: { resolve: overrides.resolve ?? vi.fn(() => null) },
	};
	return {
		id: "200",
		message,
		send: vi.fn(async () => ({ id: "300" })),
		messages: { fetch: vi.fn(async () => message) },
		isSendable(): this is SendableChannel {
			return true;
		},
		isTextBased(): this is MessageChannel {
			return true;
		},
	};
}
