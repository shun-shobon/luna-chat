import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type {
	AgentRuntimePort,
	AgentSession,
	AgentSessionKind,
	AgentTool,
	ModelSelection,
} from "../modules/agent/ports/outbound/agent-session-port";
import type { ToolOrigin } from "../modules/tool/domain/tool";
import { buildSystemPrompt, createSessionOpener, sessionProfileOf } from "./session-opener";
import type { ToolProfile } from "./tool-profile";

const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map(async (path) => await rm(path, { force: true, recursive: true })),
	);
});

describe("buildSystemPrompt", () => {
	it("開発者指示、skills、LUNA.md、MEMORY.mdの順に見出し付きで結合する", () => {
		expect(
			buildSystemPrompt({
				developerInstructions: ["PROTOCOL", "DISCORD"],
				skills: "SKILLS",
				luna: "LUNA",
				memory: "MEMORY",
			}),
		).toBe("PROTOCOL\n\nDISCORD\n\nSKILLS\n\n# LUNA.md\n\nLUNA\n\n# MEMORY.md\n\nMEMORY");
	});

	it("読めなかったファイルと空のsectionを省く", () => {
		expect(
			buildSystemPrompt({
				developerInstructions: ["PROTOCOL", " \n"],
				skills: "",
				luna: undefined,
				memory: "MEMORY",
			}),
		).toBe("PROTOCOL\n\n# MEMORY.md\n\nMEMORY");
	});
});

describe("createSessionOpener", () => {
	it.each<[string, ToolOrigin, AgentSessionKind, ToolProfile, string, string]>([
		[
			"会話",
			{
				kind: "conversation",
				session: { key: "discord:dm:3:4", source: "discord/main", context: { kind: "dm" } },
			},
			"conversation",
			"conversation",
			"discord:dm:3:4",
			"CONVERSATION PROTOCOL\n\nSKILLS\n\n# LUNA.md\n\nI am Luna.\n\n# MEMORY.md\n\nRemember.",
		],
		[
			"イベント",
			{ kind: "event", eventId: "event-1", eventType: "system.heartbeat.fired.v1" },
			"event",
			"event",
			"system.heartbeat.fired.v1",
			"EVENT PROTOCOL\n\nSKILLS\n\n# LUNA.md\n\nI am Luna.\n\n# MEMORY.md\n\nRemember.",
		],
		[
			"タスク",
			{ kind: "task", taskId: "task-1", worker: "standard" },
			"worker",
			"worker:standard",
			"task:task-1",
			"WORKER PROTOCOL\n\nSKILLS",
		],
	])(
		"%sの実行元を種類ごとのプロファイルでセッションにする",
		async (_label, origin, kind, profile, label, systemPrompt) => {
			const workspaceDir = await createWorkspace({
				"LUNA.md": "I am Luna.",
				"MEMORY.md": "Remember.",
			});
			const harness = createHarness(workspaceDir);

			// 作業エージェントのモデルはタスクごとに決まるため、プロファイルではなく開く側が渡す。
			const opened = await harness.open(
				origin,
				kind === "worker" ? harness.models.worker : undefined,
			);

			expect(opened).toEqual({ ownerId: "owner-1", session: harness.session });
			expect(harness.agent.open).toHaveBeenCalledWith({
				kind,
				label,
				cwd: workspaceDir,
				systemPrompt,
				model: harness.models[kind],
				tools: expect.any(Function),
				harnessTools: [
					"exec_command",
					"write_stdin",
					"stop_background",
					"read",
					"edit",
					"write",
					"view_image",
					"web_run",
					"image_gen",
				],
				fastMode: expect.any(Function),
				activities: expect.any(Object),
			});
			expect(harness.agent.open.mock.calls[0]?.[0].tools().tools).toEqual([harness.tools[kind]]);
			// ツールが始める作業と、セッションが受ける作業は同じ表でなければ通知が届かない。
			const activities = harness.agent.open.mock.calls[0]?.[0].activities;
			expect(harness.bindTools).toHaveBeenCalledWith(profile, {
				ownerId: "owner-1",
				origin,
				activities,
			});
			expect(harness.developerInstructions).toHaveBeenCalledWith(profile);
		},
	);

	it("指定したモデルをプロファイルのモデルより優先する", async () => {
		const harness = createHarness(await createWorkspace({}));
		const model: ModelSelection = { provider: "anthropic", model: "claude", thinking: "high" };

		await harness.open({ kind: "event", eventId: "event-1", eventType: "test.v1" }, model);

		expect(harness.agent.open.mock.calls[0]?.[0].model).toEqual(model);
	});

	it("作業エージェントはモデルを指定しなければ開かない", async () => {
		const harness = createHarness(await createWorkspace({}));

		await expect(
			harness.open({ kind: "task", taskId: "task-1", worker: "standard" }),
		).rejects.toThrow("A worker session needs a model");
		expect(harness.agent.open).not.toHaveBeenCalled();
	});

	it("高速モードかどうかは、開いたセッションの実行元ごとにリクエストのたびに尋ねる", async () => {
		const harness = createHarness(await createWorkspace({}));
		const origin: ToolOrigin = {
			kind: "conversation",
			session: { key: "discord:guild_channel:1:10", source: "discord/main", context: {} },
		};

		await harness.open(origin);
		const fastMode = harness.agent.open.mock.calls[0]?.[0].fastMode;

		expect(fastMode?.()).toBe(false);
		harness.fastOrigins.push(origin);
		expect(fastMode?.()).toBe(true);
	});

	it("開くたびにownerIdを発行し、LUNA.md・MEMORY.md・skillsを読み直す", async () => {
		const workspaceDir = await createWorkspace({});
		const harness = createHarness(workspaceDir);
		const origin: ToolOrigin = { kind: "event", eventId: "event-1", eventType: "test.v1" };

		const first = await harness.open(origin);
		await writeFile(join(workspaceDir, "MEMORY.md"), "New memory.");
		const second = await harness.open(origin);

		expect([first.ownerId, second.ownerId]).toEqual(["owner-1", "owner-2"]);
		expect(harness.agent.open.mock.calls.map(([spec]) => spec.systemPrompt)).toEqual([
			"EVENT PROTOCOL\n\nSKILLS",
			"EVENT PROTOCOL\n\nSKILLS\n\n# MEMORY.md\n\nNew memory.",
		]);
		expect(harness.readSkillsPrompt).toHaveBeenCalledTimes(2);
	});

	it("セッションのツールは開いた後も、読むたびに今の登録の一覧を返す", async () => {
		const harness = createHarness(await createWorkspace({}));
		await harness.open({ kind: "event", eventId: "event-1", eventType: "test.v1" });
		const readTools = harness.agent.open.mock.calls[0]?.[0].tools;

		const before = readTools?.();
		harness.registered.event = [];
		const after = readTools?.();

		expect(before?.tools).toEqual([harness.tools.event]);
		expect(after?.tools).toEqual([]);
	});

	it("ランタイムがセッションを開けなければ失敗を返す", async () => {
		const harness = createHarness(await createWorkspace({}));
		harness.agent.open.mockImplementationOnce(() => {
			throw new Error("model is not available");
		});

		await expect(
			harness.open({ kind: "event", eventId: "event-1", eventType: "test.v1" }),
		).rejects.toThrow("model is not available");
	});
});

function createHarness(workspaceDir: string) {
	const session: AgentSession = {
		id: "session-1",
		run: vi.fn(),
		steer: vi.fn(),
		abort: vi.fn(),
		hasActivity: vi.fn(),
		waitForActivity: vi.fn(),
		stopActivities: vi.fn(),
		setModel: vi.fn(),
		close: vi.fn(),
		status: vi.fn(),
	};
	const agent = { open: vi.fn<AgentRuntimePort["open"]>(() => session) };
	const models: Record<AgentSessionKind, ModelSelection> = {
		conversation: model("conversation"),
		event: model("event"),
		worker: model("worker"),
	};
	const tools: Record<AgentSessionKind, AgentTool> = {
		conversation: tool("conversation"),
		event: tool("event"),
		worker: tool("worker"),
	};
	const registered: Record<AgentSessionKind, readonly AgentTool[]> = {
		conversation: [tools.conversation],
		event: [tools.event],
		worker: [tools.worker],
	};
	const bindTools = vi.fn((profile: ToolProfile) => ({
		current: () => ({ tools: registered[kindOf(profile)], deferred: [] }),
	}));
	const developerInstructions = vi.fn((profile: ToolProfile) => [
		`${kindOf(profile).toUpperCase()} PROTOCOL`,
	]);
	const readSkillsPrompt = vi.fn(() => "SKILLS");
	let ownerCount = 0;
	const fastOrigins: ToolOrigin[] = [];
	const open = createSessionOpener({
		agent,
		createOwnerId: () => `owner-${String(++ownerCount)}`,
		fastMode: (origin) => fastOrigins.includes(origin),
		profileOf: (origin) => sessionProfileOf(origin, models),
		developerInstructions,
		bindTools,
		readSkillsPrompt,
		workspaceDir,
	});
	return {
		agent,
		bindTools,
		developerInstructions,
		fastOrigins,
		models,
		open,
		readSkillsPrompt,
		registered,
		session,
		tools,
	};

	function model(kind: AgentSessionKind): ModelSelection {
		return { provider: "openai-codex", model: `${kind}-model`, thinking: "medium" };
	}

	function tool(kind: AgentSessionKind): AgentTool {
		return { name: `${kind}_tool`, description: kind, parameters: {}, execute: vi.fn() };
	}

	function kindOf(profile: ToolProfile): AgentSessionKind {
		return profile.startsWith("worker") ? "worker" : profile === "event" ? "event" : "conversation";
	}
}

async function createWorkspace(files: Readonly<Record<string, string>>): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "luna-session-opener-"));
	temporaryDirectories.push(directory);
	await Promise.all(
		Object.entries(files).map(
			async ([name, content]) => await writeFile(join(directory, name), content),
		),
	);
	return directory;
}
