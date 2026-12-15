import { describe, expect, it, vi } from "vitest";

import type { JsonValue } from "../../../shared/json";
import type { AgentTool } from "../../agent/ports/outbound/agent-session-port";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import { createToolSet } from "../../tool/application/tool-set";
import type { ToolProvider } from "../../tool/ports/tool-provider";
import type { DiscordActionPort } from "../ports/discord-action-port";
import type { DiscordConversationDelegationPort } from "../ports/discord-conversation-delegation-port";
import type { DiscordReadPort } from "../ports/discord-read-port";
import {
	createConversationDelegationToolProvider,
	createDiscordReadToolProvider,
	createDiscordWriteToolProvider,
} from "./discord-tool-provider";

const READ_TOOLS = ["read_message_history", "list_channels", "list_guild_emojis"];
const WRITE_TOOLS = [
	"send_message",
	"reply_message",
	"edit_message",
	"delete_message",
	"add_reaction",
	"remove_reaction",
];

describe("Discord tool provider", () => {
	it("読み取り・書き込み・会話委譲を別々のプロバイダーで公開する", async () => {
		const providers = [
			createDiscordReadToolProvider(createReadPort()),
			createDiscordWriteToolProvider(createActionPort()),
			createConversationDelegationToolProvider({ delegate: vi.fn() }),
		];

		expect(
			providers.map((provider) => provider.definitions.map((definition) => definition.name)),
		).toEqual([READ_TOOLS, WRITE_TOOLS, ["open_conversation"]]);
		await Promise.all(
			providers.map(async (provider) => {
				await expect(provider.release("owner-1")).resolves.toBeUndefined();
			}),
		);
	});

	it("読み取りツールを対応するportへそのまま委譲する", async () => {
		const read = createReadPort();
		const tools = bind(createProviders({ read }));

		await call(tools, "read_message_history", {
			channelId: "300",
			limit: 10,
			beforeMessageId: "100",
		});
		await call(tools, "list_channels", {});
		await call(tools, "list_channels", { query: " gen ", guildId: "200", kind: "guild_channel" });
		await call(tools, "list_guild_emojis", { guildId: "200" });
		await call(tools, "list_guild_emojis", { guildId: "200", query: "luna" });

		expect(read.readMessageHistory).toHaveBeenCalledWith({
			channelId: "300",
			limit: 10,
			beforeMessageId: "100",
		});
		expect(read.listChannels.mock.calls).toEqual([
			[{}],
			[{ query: "gen", guildId: "200", kind: "guild_channel" }],
		]);
		expect(read.listGuildEmojis.mock.calls).toEqual([
			[{ guildId: "200" }],
			[{ guildId: "200", query: "luna" }],
		]);
	});

	it("書き込みツールをDiscordActionへ変換して即時実行する", async () => {
		const actions = createActionPort();
		const tools = bind(createProviders({ actions }));
		const cases: readonly Readonly<{ name: string; input: JsonValue; action: JsonValue }>[] = [
			{
				name: "send_message",
				input: { target: { kind: "dm_user", userId: "100" }, content: "hello" },
				action: {
					kind: "send_message",
					target: { kind: "dm_user", userId: "100" },
					content: "hello",
				},
			},
			{
				name: "reply_message",
				input: {
					channelId: "200",
					messageId: "300",
					files: [{ path: "/tmp/result.txt", description: "result" }],
				},
				action: {
					kind: "reply_message",
					channelId: "200",
					messageId: "300",
					files: [{ path: "/tmp/result.txt", description: "result" }],
				},
			},
			{
				name: "edit_message",
				input: { channelId: "200", messageId: "300", content: "fixed" },
				action: { kind: "edit_message", channelId: "200", messageId: "300", content: "fixed" },
			},
			{
				name: "delete_message",
				input: { channelId: "200", messageId: "300" },
				action: { kind: "delete_message", channelId: "200", messageId: "300" },
			},
			{
				name: "add_reaction",
				input: { channelId: "200", messageId: "300", emoji: { kind: "unicode", value: "🌙" } },
				action: {
					kind: "add_reaction",
					channelId: "200",
					messageId: "300",
					emoji: { kind: "unicode", value: "🌙" },
				},
			},
			{
				name: "remove_reaction",
				input: { channelId: "200", messageId: "300", emoji: { kind: "custom", id: "400" } },
				action: {
					kind: "remove_reaction",
					channelId: "200",
					messageId: "300",
					emoji: { kind: "custom", id: "400" },
				},
			},
		];

		for (const testCase of cases) {
			const result = await call(tools, testCase.name, testCase.input);
			expect(JSON.parse(result.text)).toEqual({ actionKind: testCase.name, detail: {} });
		}

		expect(actions.execute.mock.calls).toEqual(cases.map(({ action }) => [action]));
	});

	it.each([
		[
			"未知のfield",
			"send_message",
			{ target: { kind: "channel", channelId: "300" }, content: "hi", unexpected: true },
		],
		[
			"本文もファイルもないmessage",
			"send_message",
			{ target: { kind: "channel", channelId: "300" } },
		],
		[
			"相対パスのファイル",
			"reply_message",
			{ channelId: "300", messageId: "100", files: [{ path: "relative.txt" }] },
		],
		[
			"2000文字を超える本文",
			"send_message",
			{ target: { kind: "channel", channelId: "300" }, content: "x".repeat(2_001) },
		],
		["本文のない編集", "edit_message", { channelId: "300", messageId: "100" }],
		[
			"2000文字を超える編集",
			"edit_message",
			{ channelId: "300", messageId: "100", content: "x".repeat(2_001) },
		],
		[
			"snowflakeでないchannelId",
			"send_message",
			{ target: { kind: "channel", channelId: "general" }, content: "hi" },
		],
	])("%sをport実行前に拒否する", async (_label, name, input) => {
		const actions = createActionPort();
		const tools = bind(createProviders({ actions }));

		await expect(
			tool(tools, name).execute(input, new AbortController().signal),
		).resolves.toMatchObject({
			isError: true,
		});
		expect(actions.execute).not.toHaveBeenCalled();
	});

	it.each([
		[
			"複数のcursor",
			{ channelId: "300", limit: 10, beforeMessageId: "100", afterMessageId: "101" },
		],
		["上限を超えるlimit", { channelId: "300", limit: 101 }],
		["0件のlimit", { channelId: "300", limit: 0 }],
	])("%sのhistory要求をport実行前に拒否する", async (_label, input) => {
		const read = createReadPort();
		const tools = bind(createProviders({ read }));

		const result = await tool(tools, "read_message_history").execute(
			input,
			new AbortController().signal,
		);

		expect(result.isError).toBe(true);
		expect(read.readMessageHistory).not.toHaveBeenCalled();
	});

	it.each([
		["空白だけのquery", "list_channels", { query: "  " }],
		["未知のkind", "list_channels", { kind: "voice" }],
		["guildIdのないemoji要求", "list_guild_emojis", { query: "luna" }],
		["空白だけのemojiのquery", "list_guild_emojis", { guildId: "200", query: " " }],
	])("%sの一覧要求をport実行前に拒否する", async (_label, name, input) => {
		const read = createReadPort();
		const tools = bind(createProviders({ read }));

		const result = await tool(tools, name).execute(input, new AbortController().signal);

		expect(result.isError).toBe(true);
		expect(read.listChannels).not.toHaveBeenCalled();
		expect(read.listGuildEmojis).not.toHaveBeenCalled();
	});

	it("portの失敗をisErrorとしてモデルへ返す", async () => {
		const actions = createActionPort();
		actions.execute.mockRejectedValueOnce(new Error("Missing Permissions"));
		const tools = bind(createProviders({ actions }));

		await expect(
			tool(tools, "send_message").execute(
				{ target: { kind: "channel", channelId: "300" }, content: "hi" },
				new AbortController().signal,
			),
		).resolves.toMatchObject({ text: "Missing Permissions", isError: true });
	});

	it("open_conversationをtargetとbriefで委譲し、解決したscopeを返す", async () => {
		const scope = { kind: "dm", channelId: "500", userId: "100" } as const;
		const delegation = {
			delegate: vi.fn<DiscordConversationDelegationPort["delegate"]>(async () => scope),
		};
		const tools = bind(createProviders({ delegation }));

		const result = await call(tools, "open_conversation", {
			target: { kind: "dm_user", userId: "100" },
			brief: "帰宅したので夕飯の相談をしたい",
		});

		expect(JSON.parse(result.text)).toEqual({ scope });
		expect(delegation.delegate).toHaveBeenCalledWith(
			{ kind: "dm_user", userId: "100" },
			"帰宅したので夕飯の相談をしたい",
		);
	});

	it.each([
		["空のbrief", { target: { kind: "channel", channelId: "200" }, brief: "  " }],
		["未知のfield", { target: { kind: "channel", channelId: "200" }, brief: "x", content: "hi" }],
	])("open_conversationの%sを拒否する", async (_label, input) => {
		const delegation = { delegate: vi.fn<DiscordConversationDelegationPort["delegate"]>() };
		const tools = bind(createProviders({ delegation }));

		await expect(
			tool(tools, "open_conversation").execute(input, new AbortController().signal),
		).resolves.toMatchObject({ isError: true });
		expect(delegation.delegate).not.toHaveBeenCalled();
	});
});

function createProviders(
	overrides: Partial<{
		actions: DiscordActionPort;
		delegation: DiscordConversationDelegationPort;
		read: DiscordReadPort;
	}> = {},
): readonly ToolProvider[] {
	return [
		createDiscordReadToolProvider(overrides.read ?? createReadPort()),
		createDiscordWriteToolProvider(overrides.actions ?? createActionPort()),
		createConversationDelegationToolProvider(overrides.delegation ?? { delegate: vi.fn() }),
	];
}

function bind(providers: readonly ToolProvider[]): readonly AgentTool[] {
	return createToolSet(providers, createRecordingLogger()).bind({
		ownerId: "owner-1",
		origin: { kind: "event", eventId: "event-1", eventType: "test.v1", eventSource: "test/source" },
	});
}

function tool(tools: readonly AgentTool[], name: string): AgentTool {
	const found = tools.find((candidate) => candidate.name === name);
	if (found === undefined) throw new Error(`Missing tool ${name}`);
	return found;
}

async function call(tools: readonly AgentTool[], name: string, input: JsonValue) {
	const result = await tool(tools, name).execute(input, new AbortController().signal);
	if (result.isError) throw new TypeError(`${name} failed: ${result.text}`);
	return result;
}

function createActionPort() {
	return {
		execute: vi.fn<DiscordActionPort["execute"]>(async (action) => ({
			actionKind: action.kind,
			detail: {},
		})),
	};
}

function createReadPort() {
	return {
		readMessageHistory: vi.fn<DiscordReadPort["readMessageHistory"]>(async () => []),
		listChannels: vi.fn<DiscordReadPort["listChannels"]>(async () => []),
		listGuildEmojis: vi.fn<DiscordReadPort["listGuildEmojis"]>(async () => []),
	};
}
