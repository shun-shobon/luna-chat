import type { EventEmitter } from "node:events";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createModels } from "@earendil-works/pi-ai/models";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import type { FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { ChannelType } from "discord.js";
import { describe, expect, it } from "vitest";

import { DEFAULT_WORKSPACE_CONFIG } from "../modules/workspace/domain/workspace-config";
import type { JsonObject } from "../shared/json";
import { createApplicationHarness } from "./composition-root-testing";

const model = { provider: "faux", model: "faux-1", thinking: "off" } as const;

describe("application flow", () => {
	it("Discordの投稿をpiのセッションへ渡し、送信ツールでDiscordへ返し、停止しても会話を続けられる状態を残す", async () => {
		const { handle, harness } = await createFlowHarness();
		await Promise.all([
			writeFile(join(harness.workspaceDir, "LUNA.md"), "Luna persona"),
			writeFile(join(harness.workspaceDir, "MEMORY.md"), "Memory core"),
			mkdir(join(harness.workspaceDir, "users")).then(async () => {
				await writeFile(join(harness.workspaceDir, "users/100.md"), "猫が好き");
			}),
		]);
		const { client, destroy, send } = harness.discord;
		const sent = Promise.withResolvers<undefined>();
		send.mockImplementationOnce(async () => {
			sent.resolve(undefined);
			return { id: "500" };
		});

		const application = await harness.start();
		handle.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("send_message", {
						target: { kind: "channel", channelId: "200" },
						content: "こんにちは",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("返信しました")]),
		]);

		const gateway: EventEmitter = client;
		gateway.emit("messageCreate", discordMessage());
		await sent.promise;
		await application.shutdown();

		expect(send).toHaveBeenCalledExactlyOnceWith({ content: "こんにちは" });
		expect(handle.state.callCount).toBe(2);
		const transcripts = await readTranscripts(join(harness.lunaHome, "sessions"));
		expect(transcripts).toHaveLength(1);
		expect(transcripts[0]).toContain("Luna persona");
		const kinds = [...(transcripts[0] ?? "").matchAll(/"kind":"(user_notes|discord_message)"/gu)];
		expect(kinds.map((match) => match[1])).toEqual(["user_notes", "discord_message"]);
		expect(transcripts[0]).toContain("猫が好き");
		expect(transcripts[0]).not.toContain('"kind":"session_end"');
		expect(destroy).toHaveBeenCalledOnce();
	});

	it("再起動すると、開いていた会話に再開を伝え、同じセッションで続ける", async () => {
		const { handle, harness } = await createFlowHarness();
		const { client, send } = harness.discord;
		const gateway: EventEmitter = client;
		const reply = (content: string) => [
			fauxAssistantMessage(
				[fauxToolCall("send_message", { target: { kind: "channel", channelId: "200" }, content })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("返した")]),
		];
		const sent = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
		for (const { resolve } of sent) {
			send.mockImplementationOnce(async () => {
				resolve(undefined);
				return { id: "500" };
			});
		}
		handle.setResponses([...reply("はじめまして"), ...reply("さっきの続きだけど")]);

		const first = await harness.start();
		gateway.emit("messageCreate", discordMessage());
		await sent[0]?.promise;
		await first.shutdown();
		const second = await harness.start();
		await sent[1]?.promise;
		await second.shutdown();

		expect(send.mock.calls).toEqual([
			[{ content: "はじめまして" }],
			[{ content: "さっきの続きだけど" }],
		]);
		const transcripts = await readTranscripts(join(harness.lunaHome, "sessions"));
		expect(transcripts).toHaveLength(1);
		const kinds = [
			...(transcripts[0] ?? "").matchAll(/"kind":"(discord_message|conversation_resumed)"/gu),
		];
		expect(kinds.map((match) => match[1])).toEqual(["discord_message", "conversation_resumed"]);
	});

	it("投稿がtriggerの条件に合うと、同じ会話の1回の実行に投稿とtriggerを続けて渡す", async () => {
		const { handle, harness } = await createFlowHarness();
		await writeFile(
			join(harness.workspaceDir, "triggers.toml"),
			`[[triggers]]
id = "ask-trip"
on = "discord.message.created.v1"
where = { author_id = "100", content = { contains = "旅行" } }
memo = "感想を聞く"
once = true
expires_at = "2099-01-01T00:00:00Z"
`,
		);
		const { client, send } = harness.discord;
		const sent = Promise.withResolvers<undefined>();
		send.mockImplementationOnce(async () => {
			sent.resolve(undefined);
			return { id: "500" };
		});
		handle.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("send_message", {
						target: { kind: "channel", channelId: "200" },
						content: "どうだった？",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("聞いた")]),
		]);

		const application = await harness.start();
		const gateway: EventEmitter = client;
		gateway.emit("messageCreate", { ...discordMessage(), content: "旅行から帰った" });
		await sent.promise;
		await application.shutdown();

		expect(handle.state.callCount).toBe(2);
		const [transcript] = await readTranscripts(join(harness.lunaHome, "sessions"));
		const kinds = [...(transcript ?? "").matchAll(/"kind":"(discord_message|trigger)"/gu)];
		expect(kinds.map((match) => match[1])).toEqual(["discord_message", "trigger"]);
		const state: unknown = JSON.parse(
			await readFile(join(harness.lunaHome, "state", "triggers.json"), "utf8"),
		);
		expect(state).toMatchObject({
			error: null,
			triggers: [{ id: "ask-trip", status: "done", fires: 1 }],
		});
	});

	it("外部のsourceが知らせた出来事で、triggerに書いた会話を動かす", async () => {
		const { handle, harness } = await createFlowHarness();
		const event = {
			event: "notification",
			subject: "example/app#12",
			fields: { reason: "review_requested" },
			detail: { title: "ログイン画面を直す" },
		};
		await Promise.all([
			writeFile(join(harness.workspaceDir, "event.json"), JSON.stringify(event)),
			writeFile(
				join(harness.workspaceDir, "sources.toml"),
				`[[sources]]
id = "github"
command = "cat event.json"
interval_seconds = 3600
events = { notification = ["reason"] }
`,
			),
			writeFile(
				join(harness.workspaceDir, "triggers.toml"),
				`[[triggers]]
id = "review"
on = "github.notification"
where = { reason = "review_requested" }
to = { kind = "channel", channelId = "200" }
memo = "レビューする"
`,
			),
		]);
		const { send } = harness.discord;
		const sent = Promise.withResolvers<undefined>();
		send.mockImplementationOnce(async () => {
			sent.resolve(undefined);
			return { id: "500" };
		});
		handle.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("send_message", {
						target: { kind: "channel", channelId: "200" },
						content: "レビューするね",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("終わった")]),
		]);

		const application = await harness.start();
		await sent.promise;
		await application.shutdown();

		const [transcript] = await readTranscripts(join(harness.lunaHome, "sessions"));
		expect(transcript).toContain("ログイン画面を直す");
		const state: unknown = JSON.parse(
			await readFile(join(harness.lunaHome, "state", "sources.json"), "utf8"),
		);
		expect(state).toMatchObject({ error: null });
	});

	it("会話が始めたサブエージェントの答えを、同じ会話が受け取ってDiscordへ投稿する", async () => {
		const { handle, harness } = await createFlowHarness();
		const { client, send } = harness.discord;
		const sent = Promise.withResolvers<undefined>();
		send.mockImplementationOnce(async () => {
			sent.resolve(undefined);
			return { id: "500" };
		});
		// 親と子は並行に動くため、順番ではなく新しく届いた入力で応答を選ぶ。
		const respond: FauxResponseStep = (context) => {
			const lastReply = context.messages.findLastIndex(({ role }) => role === "assistant");
			const text = JSON.stringify(
				context.messages.slice(lastReply + 1).filter(({ role }) => role === "user"),
			);
			const toolCall = (name: string, args: JsonObject) =>
				fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
			if (text.includes("subagent_result")) {
				return toolCall("send_message", {
					target: { kind: "channel", channelId: "200" },
					content: text.includes("Aが新しい") ? "Aだったよ" : "分からなかった",
				});
			}
			if (text.includes("subagent_task")) return fauxAssistantMessage([fauxText("Aが新しい")]);
			if (text.includes("比べて")) {
				return toolCall("subagent", { agent: "explore", title: "規格", prompt: "規格の依頼" });
			}
			return fauxAssistantMessage([fauxText("以上")]);
		};
		handle.setResponses(Array.from({ length: 12 }, () => respond));

		const application = await harness.start();
		const gateway: EventEmitter = client;
		gateway.emit("messageCreate", { ...discordMessage(), content: "比べて" });
		await sent.promise;
		await application.shutdown();

		expect(send).toHaveBeenCalledExactlyOnceWith({ content: "Aだったよ" });
		const transcripts = await readTranscripts(join(harness.lunaHome, "sessions"));
		const child = transcripts.find((transcript) => transcript.includes('"kind":"subagent"'));
		expect(transcripts).toHaveLength(2);
		expect(child).toContain('"label":"subagent:explore"');
		expect(child).toContain("規格の依頼");
		expect(child).not.toContain("# LUNA.md");
	});

	it("会話が始めた作業エージェントの報告を、同じ会話が受け取ってDiscordへ投稿する", async () => {
		const { handle, harness } = await createFlowHarness();
		const { client, send } = harness.discord;
		const sent = Promise.withResolvers<undefined>();
		send.mockImplementationOnce(async () => {
			sent.resolve(undefined);
			return { id: "500" };
		});
		const channel = { kind: "channel", channelId: "200" };
		// 会話と作業エージェントは並行に動くため、順番ではなく新しく届いた入力で応答を選ぶ。
		const respond: FauxResponseStep = (context) => {
			const lastReply = context.messages.findLastIndex(({ role }) => role === "assistant");
			const text = JSON.stringify(
				context.messages.slice(lastReply + 1).filter(({ role }) => role === "user"),
			);
			const toolCall = (name: string, args: JsonObject) =>
				fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
			if (text.includes("最初の報告")) {
				return toolCall("send_message", { target: channel, content: "見つかったよ" });
			}
			if (text.includes("探し物の依頼")) {
				return toolCall("session_message", { to: channel, text: "最初の報告" });
			}
			if (text.includes("探して")) {
				return toolCall("session_start", { title: "探し物", instructions: "探し物の依頼" });
			}
			return fauxAssistantMessage([fauxText("以上")]);
		};
		handle.setResponses(Array.from({ length: 12 }, () => respond));

		const application = await harness.start();
		const gateway: EventEmitter = client;
		gateway.emit("messageCreate", { ...discordMessage(), content: "探して" });
		await sent.promise;
		await application.shutdown();

		expect(send).toHaveBeenCalledExactlyOnceWith({ content: "見つかったよ" });
		const transcripts = await readTranscripts(join(harness.lunaHome, "sessions"));
		expect(transcripts).toHaveLength(2);
		const conversation = transcripts.find((text) => text.includes('"kind":"discord_message"'));
		expect(conversation).toContain('"kind":"session_message"');
		const [file] = await readdir(join(harness.lunaHome, "workers"));
		expect(
			JSON.parse(await readFile(join(harness.lunaHome, "workers", file ?? ""), "utf8")),
		).toMatchObject({
			title: "探し物",
			startedBy: { label: "discord:guild_channel:300:200", address: channel },
			messages: [{ to: { label: "discord:guild_channel:300:200" }, text: "最初の報告" }],
		});
	});

	it("作業エージェントに絞ったskillは会話の一覧に載らないが、名前を知っていればどちらからも読み込める", async () => {
		const { handle, harness } = await createFlowHarness();
		const skillDir = join(harness.workspaceDir, ".agents/skills/encode");
		await mkdir(skillDir, { recursive: true });
		await writeFile(
			join(skillDir, "SKILL.md"),
			"---\nname: encode\ndescription: 動画を軽くする\nmetadata:\n  luna-sessions:\n    - worker\n---\n\n画質を確かめる\n",
		);
		const { client, send } = harness.discord;
		const sent = Promise.withResolvers<undefined>();
		send.mockImplementationOnce(async () => {
			sent.resolve(undefined);
			return { id: "500" };
		});
		const channel = { kind: "channel", channelId: "200" };
		const respond: FauxResponseStep = (context) => {
			const lastReply = context.messages.findLastIndex(({ role }) => role === "assistant");
			const text = JSON.stringify(
				context.messages
					.slice(lastReply + 1)
					.filter(({ role }) => role === "user" || role === "toolResult"),
			);
			const inputs = JSON.stringify(context.messages.filter(({ role }) => role === "user"));
			const toolCall = (name: string, args: JsonObject) =>
				fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
			if (text.includes("画質を確かめる")) {
				return inputs.includes("圧縮の依頼")
					? toolCall("session_message", { to: channel, text: "最初の報告" })
					: toolCall("session_start", { title: "動画", instructions: "圧縮の依頼" });
			}
			if (text.includes("最初の報告")) {
				return toolCall("send_message", { target: channel, content: "できたよ" });
			}
			if (text.includes("圧縮の依頼") || text.includes("軽くして")) {
				return toolCall("load_skill", { name: "encode" });
			}
			return fauxAssistantMessage([fauxText("以上")]);
		};
		handle.setResponses(Array.from({ length: 12 }, () => respond));

		const application = await harness.start();
		const gateway: EventEmitter = client;
		gateway.emit("messageCreate", { ...discordMessage(), content: "軽くして" });
		await sent.promise;
		await application.shutdown();

		const transcripts = await readTranscripts(join(harness.lunaHome, "sessions"));
		const conversation = transcripts.find((text) => text.includes('"kind":"discord_message"'));
		const worker = transcripts.find((text) => text.includes('"kind":"worker_assignment"'));
		expect(conversation).toContain("画質を確かめる");
		expect(conversation).not.toContain("動画を軽くする");
		expect(worker).toContain("動画を軽くする");
		const usage: unknown = JSON.parse(
			await readFile(join(harness.lunaHome, "state", "skill-usage.json"), "utf8"),
		);
		expect(usage).toMatchObject({ encode: { uses: 2 } });
	});
});

async function createFlowHarness() {
	const handle = fauxProvider();
	const harness = await createApplicationHarness(
		{
			...DEFAULT_WORKSPACE_CONFIG,
			discord: {
				...DEFAULT_WORKSPACE_CONFIG.discord,
				allowedChannelIds: ["200"],
				debounceMs: 1,
				typingIdleMs: 1,
			},
			heartbeat: { ...DEFAULT_WORKSPACE_CONFIG.heartbeat, enabled: false },
			models: {
				conversation: model,
				event: model,
				voice: model,
				subagent: { explore: model, general: model },
				worker: {
					default: "standard",
					choices: { standard: { ...model, description: "General background work." } },
				},
			},
		},
		{
			createAgentModels: () => {
				const models = createModels();
				models.setProvider(handle.provider);
				return { models, prepareRequest: () => {} };
			},
		},
	);
	return { handle, harness };
}

async function readTranscripts(directory: string): Promise<string[]> {
	const days = await readdir(directory);
	const files = (
		await Promise.all(
			days.map(async (day) =>
				(await readdir(join(directory, day))).map((file) => join(directory, day, file)),
			),
		)
	).flat();
	return await Promise.all(files.map(async (file) => await readFile(file, "utf8")));
}

function discordMessage() {
	return {
		id: "400",
		createdAt: new Date("2026-07-23T00:00:00.000Z"),
		system: false,
		guild: { id: "300", name: "Luna Lab" },
		channel: {
			id: "200",
			type: ChannelType.GuildText,
			name: "general",
			parentId: null,
			recipient: null,
		},
		author: { id: "100", username: "alice", globalName: "Alice", bot: false, system: false },
		member: { displayName: "Alice" },
		webhookId: null,
		content: "hello",
		attachments: new Map(),
		stickers: new Map(),
		reactions: { cache: new Map() },
		mentions: { users: new Map(), roles: new Map(), channels: new Map(), everyone: false },
		reference: null,
	};
}
