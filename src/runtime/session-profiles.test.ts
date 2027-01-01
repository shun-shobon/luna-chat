import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { HOME_ASSISTANT_TOOL_INSTRUCTIONS } from "../modules/home-assistant/home-assistant-instructions";
import { createRecordingLogger } from "../modules/observability/testing/recording-logger";
import { defineTool } from "../modules/tool/ports/tool-provider";
import type { ToolProvider } from "../modules/tool/ports/tool-provider";
import { VOICE_INSTRUCTIONS } from "../modules/voice/voice-instructions";
import type { SessionProfile } from "./session-factory";
import { SESSION_DEVELOPER_INSTRUCTIONS } from "./session-instructions";
import { createSessionProfiles } from "./session-profiles";
import type { SessionToolProviders } from "./session-profiles";

describe("createSessionProfiles", () => {
	it("区分ごとに、その区分で使うツールだけを渡す", () => {
		const { profiles } = create(providers({ homeAssistant: true, voice: true }));

		const shared = [
			"discord_read",
			"session_message",
			"session_start",
			"session_stop",
			"wait",
			"ha_list_entities",
			"ha_get_state",
			"ha_call_service",
		];
		expect({
			conversationDiscord: toolNames(profiles.conversation.discord),
			conversationHttp: toolNames(profiles.conversation.http),
			conversationAssist: toolNames(profiles.conversation.assist),
			eventHttp: toolNames(profiles.event.http),
			eventOther: toolNames(profiles.event.other),
			worker: toolNames(profiles.worker),
		}).toEqual({
			conversationDiscord: [...shared, "send_message", "voice_join"],
			conversationHttp: [...shared, "http_respond"],
			conversationAssist: [
				"assist_respond",
				"ha_get_state",
				"ha_call_service",
				"session_start",
				"session_message",
			],
			eventHttp: [...shared, "http_respond"],
			eventOther: shared,
			worker: shared,
		});
	});

	it("HAとVCを設定しなければ、そのツールと指示を渡さない", () => {
		const { profiles } = create(providers({ homeAssistant: false, voice: false }));

		expect(toolNames(profiles.conversation.discord)).toEqual([
			"discord_read",
			"session_message",
			"session_start",
			"session_stop",
			"wait",
			"send_message",
		]);
		expect(profiles.conversation.discord.developerInstructions).toEqual(
			SESSION_DEVELOPER_INSTRUCTIONS.conversation.discord,
		);
		expect(profiles.event.other.developerInstructions).toEqual(
			SESSION_DEVELOPER_INSTRUCTIONS.event.other,
		);
		expect(profiles.worker.developerInstructions).toEqual(SESSION_DEVELOPER_INSTRUCTIONS.worker);
	});

	it("区分の指示に、設定したHAとVCの使い方を足す", () => {
		const { profiles } = create(providers({ homeAssistant: true, voice: true }));
		const homeAssistant = [HOME_ASSISTANT_TOOL_INSTRUCTIONS];

		expect(profiles.conversation.discord.developerInstructions).toEqual([
			...SESSION_DEVELOPER_INSTRUCTIONS.conversation.discord,
			VOICE_INSTRUCTIONS,
			...homeAssistant,
		]);
		expect(profiles.conversation.assist.developerInstructions).toEqual(
			SESSION_DEVELOPER_INSTRUCTIONS.conversation.assist,
		);
		expect(profiles.event.http.developerInstructions).toEqual([
			...SESSION_DEVELOPER_INSTRUCTIONS.event.http,
			...homeAssistant,
		]);
		expect(profiles.worker.developerInstructions).toEqual([
			...SESSION_DEVELOPER_INSTRUCTIONS.worker,
			HOME_ASSISTANT_TOOL_INSTRUCTIONS,
		]);
	});

	it("会話とイベントは設定のモデルを開くたびに読み、作業エージェントはモデルを持たない", () => {
		const conversationModel = vi.fn(() => model("conversation"));
		const eventModel = vi.fn(() => model("event"));
		const { profiles } = createSessionProfiles({
			conversationModel,
			eventModel,
			assistModel: () => model("voice"),
			describeHome: undefined,
			logger: createRecordingLogger(),
			providers: providers({ homeAssistant: false, voice: false }),
		});

		expect(profiles.conversation.http.model?.()).toEqual(model("conversation"));
		expect(profiles.event.http.model?.()).toEqual(model("event"));
		expect(profiles.worker.model).toBeUndefined();
		expect(profiles.worker.includeWorkspaceInstructions).toBe(false);
	});

	it("Assistだけは声のモデルと家の一覧を使い、汎用ツールを渡さない", async () => {
		const { profiles } = create(providers({ homeAssistant: true, voice: false }));
		const { assist, discord } = profiles.conversation;

		expect(assist.model?.()).toEqual(model("voice"));
		expect(assist.harnessTools).toEqual([]);
		await expect(assist.describeHome?.()).resolves.toBe("# Home");
		expect(discord.harnessTools).toContain("exec_command");
		expect(discord.describeHome).toBeUndefined();
	});

	it("releaseで実行元の解放をすべてのプロバイダーへ伝える", async () => {
		const all = providers({ homeAssistant: true, voice: true });
		const { release } = create(all);

		await release("owner-1");

		for (const released of Object.values(all)) {
			expect(released?.release).toHaveBeenCalledWith("owner-1");
		}
	});
});

function create(all: SessionToolProviders) {
	return createSessionProfiles({
		conversationModel: () => model("conversation"),
		eventModel: () => model("event"),
		assistModel: () => model("voice"),
		describeHome: async () => "# Home",
		logger: createRecordingLogger(),
		providers: all,
	});
}

function providers(options: Readonly<{ homeAssistant: boolean; voice: boolean }>) {
	return {
		discordRead: provider("discord_read"),
		discordWrite: provider("send_message"),
		sessionMessage: provider("session_message"),
		workers: provider("session_start", "session_stop"),
		wait: provider("wait"),
		httpResponse: provider("http_respond"),
		assistResponse: provider("assist_respond"),
		homeAssistant: options.homeAssistant
			? provider("ha_list_entities", "ha_get_state", "ha_call_service")
			: undefined,
		voice: options.voice ? provider("voice_join") : undefined,
	};
}

function provider(...names: readonly string[]) {
	return {
		definitions: names.map((name) =>
			defineTool({
				name,
				description: name,
				inputSchema: z.strictObject({}),
				parseInput: (input) => input,
				execute: async () => null,
				describeTarget: () => null,
			}),
		),
		release: vi.fn<ToolProvider["release"]>(async () => undefined),
	};
}

function toolNames(profile: SessionProfile): readonly string[] {
	return profile.tools.definitions.map((definition) => definition.name);
}

function model(name: string) {
	return { provider: "openai-codex", model: `${name}-model`, thinking: "medium" } as const;
}
