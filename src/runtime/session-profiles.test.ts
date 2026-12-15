import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
	HOME_ASSISTANT_TOOL_INSTRUCTIONS,
	HOME_ASSISTANT_WATCH_INSTRUCTIONS,
} from "../modules/home-assistant/home-assistant-instructions";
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

		const shared = ["discord_read", "open_conversation", "task_create", "wait", "ha_get_state"];
		expect({
			conversationDiscord: toolNames(profiles.conversation.discord),
			conversationHttp: toolNames(profiles.conversation.http),
			conversationAssist: toolNames(profiles.conversation.assist),
			conversationOther: toolNames(profiles.conversation.other),
			eventHttp: toolNames(profiles.event.http),
			eventOther: toolNames(profiles.event.other),
			worker: toolNames(profiles.worker),
		}).toEqual({
			conversationDiscord: [...shared, "send_message", "voice_join"],
			conversationHttp: [...shared, "http_respond"],
			conversationAssist: [...shared, "assist_respond"],
			conversationOther: shared,
			eventHttp: [...shared, "http_respond"],
			eventOther: shared,
			worker: ["discord_read", "task_report", "wait", "ha_get_state"],
		});
	});

	it("HAとVCを設定しなければ、そのツールと指示を渡さない", () => {
		const { profiles } = create(providers({ homeAssistant: false, voice: false }));

		expect(toolNames(profiles.conversation.discord)).toEqual([
			"discord_read",
			"open_conversation",
			"task_create",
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
		const homeAssistant = [HOME_ASSISTANT_TOOL_INSTRUCTIONS, HOME_ASSISTANT_WATCH_INSTRUCTIONS];

		expect(profiles.conversation.discord.developerInstructions).toEqual([
			...SESSION_DEVELOPER_INSTRUCTIONS.conversation.discord,
			VOICE_INSTRUCTIONS,
			...homeAssistant,
		]);
		expect(profiles.conversation.assist.developerInstructions).toEqual([
			...SESSION_DEVELOPER_INSTRUCTIONS.conversation.assist,
			...homeAssistant,
		]);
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
			logger: createRecordingLogger(),
			providers: providers({ homeAssistant: false, voice: false }),
		});

		expect(profiles.conversation.http.model?.()).toEqual(model("conversation"));
		expect(profiles.event.http.model?.()).toEqual(model("event"));
		expect(profiles.worker.model).toBeUndefined();
		expect(profiles.worker.includeWorkspaceInstructions).toBe(false);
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
		logger: createRecordingLogger(),
		providers: all,
	});
}

function providers(options: Readonly<{ homeAssistant: boolean; voice: boolean }>) {
	return {
		discordRead: provider("discord_read"),
		discordWrite: provider("send_message"),
		conversationDelegation: provider("open_conversation"),
		taskBoard: provider("task_create"),
		taskReport: provider("task_report"),
		wait: provider("wait"),
		httpResponse: provider("http_respond"),
		assistResponse: provider("assist_respond"),
		homeAssistant: options.homeAssistant ? provider("ha_get_state") : undefined,
		voice: options.voice ? provider("voice_join") : undefined,
	};
}

function provider(name: string) {
	return {
		definitions: [
			defineTool({
				name,
				description: name,
				inputSchema: z.strictObject({}),
				parseInput: (input) => input,
				execute: async () => null,
				describeTarget: () => null,
			}),
		],
		release: vi.fn<ToolProvider["release"]>(async () => undefined),
	};
}

function toolNames(profile: SessionProfile): readonly string[] {
	return profile.tools.definitions.map((definition) => definition.name);
}

function model(name: string) {
	return { provider: "openai-codex", model: `${name}-model`, thinking: "medium" } as const;
}
