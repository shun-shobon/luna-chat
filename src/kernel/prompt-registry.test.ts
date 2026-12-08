import type { Context } from "@deepseek-ai/cordis";
import { describe, expect, it } from "vitest";

import { DISCORD_CAPABILITY_INSTRUCTIONS } from "../modules/discord/discord-capability-instructions";
import {
	ASSIST_INSTRUCTIONS,
	HOME_ASSISTANT_TOOL_INSTRUCTIONS,
	HOME_ASSISTANT_WATCH_INSTRUCTIONS,
} from "../modules/home-assistant/home-assistant-instructions";
import { MINECRAFT_WORKER_INSTRUCTIONS } from "../modules/minecraft/minecraft-instructions";
import {
	TASK_BOARD_INSTRUCTIONS,
	TASK_WORKER_INSTRUCTIONS,
} from "../modules/task/task-instructions";
import { VOICE_INSTRUCTIONS } from "../modules/voice/voice-instructions";
import {
	EVENT_INSTRUCTIONS,
	LUNA_CONVERSATION_GUIDE,
	LUNA_CORE_INSTRUCTIONS,
	SESSION_END_INSTRUCTIONS,
} from "../runtime/developer-instructions";
import { createLunaContext } from "./context";
import { PROMPT_ORDER } from "./prompt-order";
import type { PromptFragmentOptions } from "./prompt-registry";

type Fragment = readonly [name: string, text: string, options: PromptFragmentOptions];

const BASE_FRAGMENTS: readonly Fragment[] = [
	[
		"luna-core",
		LUNA_CORE_INSTRUCTIONS,
		{ profiles: ["conversation", "event"], order: PROMPT_ORDER.lunaCore },
	],
	[
		"luna-conversation-guide",
		LUNA_CONVERSATION_GUIDE,
		{ profiles: ["conversation", "event"], order: PROMPT_ORDER.lunaConversationGuide },
	],
	[
		"session-end",
		SESSION_END_INSTRUCTIONS,
		{ profiles: ["conversation"], order: PROMPT_ORDER.sessionEnd },
	],
	["event", EVENT_INSTRUCTIONS, { profiles: ["event"], order: PROMPT_ORDER.event }],
	[
		"discord-capability",
		DISCORD_CAPABILITY_INSTRUCTIONS,
		{ profiles: ["conversation", "event"], order: PROMPT_ORDER.discordCapability },
	],
	[
		"task-board",
		TASK_BOARD_INSTRUCTIONS,
		{ profiles: ["conversation", "event"], order: PROMPT_ORDER.taskBoard },
	],
	[
		"task-worker",
		TASK_WORKER_INSTRUCTIONS,
		{ profiles: ["worker"], order: PROMPT_ORDER.taskWorker },
	],
	["assist", ASSIST_INSTRUCTIONS, { profiles: ["conversation"], order: PROMPT_ORDER.assist }],
];

const HOME_ASSISTANT_FRAGMENTS: readonly Fragment[] = [
	[
		"home-assistant-tool",
		HOME_ASSISTANT_TOOL_INSTRUCTIONS,
		{ profiles: ["conversation", "event", "worker"], order: PROMPT_ORDER.homeAssistantTool },
	],
	[
		"home-assistant-watch",
		HOME_ASSISTANT_WATCH_INSTRUCTIONS,
		{ profiles: ["conversation", "event"], order: PROMPT_ORDER.homeAssistantWatch },
	],
];

const VOICE_FRAGMENTS: readonly Fragment[] = [
	["voice", VOICE_INSTRUCTIONS, { profiles: ["conversation"], order: PROMPT_ORDER.voice }],
];

const MINECRAFT_FRAGMENTS: readonly Fragment[] = [
	[
		"minecraft-worker",
		MINECRAFT_WORKER_INSTRUCTIONS,
		{ profiles: ["worker:minecraft"], order: PROMPT_ORDER.minecraftWorker },
	],
];

describe("PromptRegistry", () => {
	it("プラグインが足した断片は、そのプラグインを dispose すると消え、入れ直すと戻る", async () => {
		const root = await createContext();
		const plugin = {
			name: "sample-prompt",
			inject: ["prompt"],
			apply: (ctx: Context) => {
				ctx.prompt.add("sample", "Sample.", { profiles: ["conversation"], order: 1 });
			},
		};

		const fiber = await root.plugin(plugin);
		const loaded = root.prompt.developerInstructions("conversation");
		await fiber.dispose();
		const disposed = root.prompt.developerInstructions("conversation");
		await root.plugin(plugin);
		const reloaded = root.prompt.developerInstructions("conversation");

		expect(loaded).toEqual(["Sample."]);
		expect(disposed).toEqual([]);
		expect(reloaded).toEqual(["Sample."]);
	});

	it("order の昇順に並べ、同じ order は name の順に並べる", async () => {
		const root = await createContext();

		root.prompt.add("b", "B", { profiles: ["event"], order: 10 });
		root.prompt.add("c", "C", { profiles: ["event"], order: 5 });
		root.prompt.add("a", "A", { profiles: ["event"], order: 10 });

		expect(root.prompt.developerInstructions("event")).toEqual(["C", "A", "B"]);
	});

	it("worker:X のセッションは worker と worker:X の断片を受け取る", async () => {
		const root = await createContext();

		root.prompt.add("shared", "Shared.", { profiles: ["worker"], order: 1 });
		root.prompt.add("mine", "Mine.", { profiles: ["worker:minecraft"], order: 2 });
		root.prompt.add("other", "Other.", { profiles: ["worker:codex"], order: 3 });

		expect(root.prompt.developerInstructions("worker:minecraft")).toEqual(["Shared.", "Mine."]);
		expect(root.prompt.developerInstructions("worker:general")).toEqual(["Shared."]);
	});

	it("同じセッションに届く断片で名前が重なれば add は失敗する", async () => {
		const root = await createContext();
		root.prompt.add("sample", "First.", { profiles: ["worker"], order: 1 });

		const adding = () =>
			root.prompt.add("sample", "Second.", { profiles: ["worker:minecraft"], order: 2 });

		expect(adding).toThrow("Duplicate prompt fragment name: sample");
		expect(root.prompt.developerInstructions("worker:minecraft")).toEqual(["First."]);
	});

	it("Home Assistant と音声がある構成で、プロファイルごとの開発者指示の並びを再現する", async () => {
		const root = await createContext();

		addFragments(root, [
			...MINECRAFT_FRAGMENTS,
			...VOICE_FRAGMENTS,
			...HOME_ASSISTANT_FRAGMENTS,
			...BASE_FRAGMENTS,
		]);

		expect(root.prompt.developerInstructions("conversation")).toEqual([
			LUNA_CORE_INSTRUCTIONS,
			LUNA_CONVERSATION_GUIDE,
			SESSION_END_INSTRUCTIONS,
			DISCORD_CAPABILITY_INSTRUCTIONS,
			TASK_BOARD_INSTRUCTIONS,
			ASSIST_INSTRUCTIONS,
			VOICE_INSTRUCTIONS,
			HOME_ASSISTANT_TOOL_INSTRUCTIONS,
			HOME_ASSISTANT_WATCH_INSTRUCTIONS,
		]);
		expect(root.prompt.developerInstructions("event")).toEqual([
			LUNA_CORE_INSTRUCTIONS,
			LUNA_CONVERSATION_GUIDE,
			EVENT_INSTRUCTIONS,
			DISCORD_CAPABILITY_INSTRUCTIONS,
			TASK_BOARD_INSTRUCTIONS,
			HOME_ASSISTANT_TOOL_INSTRUCTIONS,
			HOME_ASSISTANT_WATCH_INSTRUCTIONS,
		]);
		expect(root.prompt.developerInstructions("worker:general")).toEqual([
			TASK_WORKER_INSTRUCTIONS,
			HOME_ASSISTANT_TOOL_INSTRUCTIONS,
		]);
		expect(root.prompt.developerInstructions("worker:minecraft")).toEqual([
			TASK_WORKER_INSTRUCTIONS,
			HOME_ASSISTANT_TOOL_INSTRUCTIONS,
			MINECRAFT_WORKER_INSTRUCTIONS,
		]);
	});

	it("Home Assistant と音声がない構成で、プロファイルごとの開発者指示の並びを再現する", async () => {
		const root = await createContext();

		addFragments(root, [...MINECRAFT_FRAGMENTS, ...BASE_FRAGMENTS]);

		expect(root.prompt.developerInstructions("conversation")).toEqual([
			LUNA_CORE_INSTRUCTIONS,
			LUNA_CONVERSATION_GUIDE,
			SESSION_END_INSTRUCTIONS,
			DISCORD_CAPABILITY_INSTRUCTIONS,
			TASK_BOARD_INSTRUCTIONS,
			ASSIST_INSTRUCTIONS,
		]);
		expect(root.prompt.developerInstructions("event")).toEqual([
			LUNA_CORE_INSTRUCTIONS,
			LUNA_CONVERSATION_GUIDE,
			EVENT_INSTRUCTIONS,
			DISCORD_CAPABILITY_INSTRUCTIONS,
			TASK_BOARD_INSTRUCTIONS,
		]);
		expect(root.prompt.developerInstructions("worker:general")).toEqual([TASK_WORKER_INSTRUCTIONS]);
		expect(root.prompt.developerInstructions("worker:minecraft")).toEqual([
			TASK_WORKER_INSTRUCTIONS,
			MINECRAFT_WORKER_INSTRUCTIONS,
		]);
	});
});

async function createContext(): Promise<Context> {
	return await createLunaContext({
		log: { level: "info", now: () => new Date(0), destination: { write: () => undefined } },
	});
}

function addFragments(root: Context, fragments: readonly Fragment[]): void {
	for (const [name, text, options] of fragments) root.prompt.add(name, text, options);
}
