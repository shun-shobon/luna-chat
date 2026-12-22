import type { EventEmitter } from "node:events";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createModels } from "@earendil-works/pi-ai/models";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ChannelType } from "discord.js";
import { describe, expect, it } from "vitest";

import { DEFAULT_WORKSPACE_CONFIG } from "../modules/workspace/domain/workspace-config";
import { createApplicationHarness } from "./composition-root-testing";

const model = { provider: "faux", model: "faux-1", thinking: "off" } as const;

describe("application flow", () => {
	it("Discordの投稿をpiのセッションへ渡し、送信ツールでDiscordへ返して記憶保存後に閉じる", async () => {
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
					compaction: model,
					conversation: model,
					event: model,
					voice: model,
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
					return models;
				},
			},
		);
		await Promise.all([
			writeFile(join(harness.workspaceDir, "LUNA.md"), "Luna persona"),
			writeFile(join(harness.workspaceDir, "MEMORY.md"), "Memory core"),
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
			fauxAssistantMessage([fauxText("記憶に残すことはありません")]),
		]);

		const gateway: EventEmitter = client;
		gateway.emit("messageCreate", discordMessage());
		await sent.promise;
		await application.shutdown();

		expect(send).toHaveBeenCalledExactlyOnceWith({ content: "こんにちは" });
		expect(handle.state.callCount).toBe(3);
		const transcripts = await readTranscripts(join(harness.lunaHome, "sessions"));
		expect(transcripts).toHaveLength(1);
		expect(transcripts[0]).toContain("Luna persona");
		expect(transcripts[0]).toContain('"kind":"discord_message"');
		expect(transcripts[0]).toContain('"kind":"session_end"');
		expect(destroy).toHaveBeenCalledOnce();
	});
});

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
