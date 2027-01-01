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
import type { ToolSet } from "../modules/tool/application/tool-set";
import type { ToolOrigin } from "../modules/tool/domain/tool";
import { buildSystemPrompt, createSessionFactory } from "./session-factory";
import type { SessionProfile } from "./session-factory";

type ProfileName =
	| "conversation.discord"
	| "conversation.http"
	| "conversation.assist"
	| "event.http"
	| "event.other"
	| "worker"
	| "subagent.explore"
	| "subagent.general";

const HARNESS_TOOLS = ["exec_command", "load_skill"] as const;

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

describe("createSessionFactory", () => {
	it.each<[string, ToolOrigin, AgentSessionKind, ProfileName, string]>([
		[
			"Discordの会話",
			conversationOrigin("discord:dm:3:4", "discord/main"),
			"conversation",
			"conversation.discord",
			"discord:dm:3:4",
		],
		[
			"HTTPの会話",
			conversationOrigin("http:client-1", "http"),
			"conversation",
			"conversation.http",
			"http:client-1",
		],
		[
			"Assistの会話",
			conversationOrigin("home_assistant:assist:device:kitchen", "home_assistant"),
			"conversation",
			"conversation.assist",
			"home_assistant:assist:device:kitchen",
		],
		[
			"HTTPのワンショット実行",
			{ kind: "event", eventId: "event-1", eventType: "site.visit.v1", eventSource: "http" },
			"event",
			"event.http",
			"site.visit.v1",
		],
		[
			"ハートビート",
			{
				kind: "event",
				eventId: "event-1",
				eventType: "system.heartbeat.fired.v1",
				eventSource: "system/heartbeat",
			},
			"event",
			"event.other",
			"system.heartbeat.fired.v1",
		],
		["作業エージェント", { kind: "worker", workerId: "w1" }, "worker", "worker", "worker:w1"],
	])(
		"%sの実行元を区分のプロファイルでセッションにする",
		async (_label, origin, kind, profileName, label) => {
			const workspaceDir = await createWorkspace({
				"LUNA.md": "I am Luna.",
				"MEMORY.md": "Remember.",
			});
			const harness = createHarness(workspaceDir);

			const opened = await harness.open(
				origin,
				kind === "worker" ? harness.models.worker : undefined,
			);

			expect(opened).toEqual({ ownerId: "owner-1", session: harness.session });
			expect(harness.agent.open).toHaveBeenCalledWith({
				kind,
				label,
				cwd: workspaceDir,
				systemPrompt: `${profileName} PROTOCOL`,
				promptSections: expect.any(Function),
				model: harness.models[kind],
				tools: [harness.tools[profileName]],
				harnessTools: HARNESS_TOOLS,
				subagentOrigin: undefined,
				createSubagentSpec: undefined,
				fastMode: expect.any(Function),
			});
			expect(harness.toolSets[profileName].bind).toHaveBeenCalledWith({
				ownerId: "owner-1",
				origin,
			});
			expect(harness.agent.open.mock.calls[0]?.[0].promptSections()).toEqual(
				kind === "worker"
					? { skills: "SKILLS" }
					: {
							skills: "SKILLS",
							luna: "# LUNA.md\n\nI am Luna.",
							memory: "# MEMORY.md\n\nRemember.",
						},
			);
			expect(harness.readSkillList).toHaveBeenCalledWith(kind);
			expect(harness.trackConversationMemory.mock.calls).toEqual(
				kind === "conversation" ? [["session-1", { luna: "I am Luna.", memory: "Remember." }]] : [],
			);
		},
	);

	it("skillを読めないプロファイルには一覧を入れず、家の一覧を末尾に入れる", async () => {
		const describeHome = vi.fn(async () => "# Home\n\nlight.kitchen");
		const harness = createHarness(await createWorkspace({ "LUNA.md": "I am Luna." }), {
			harnessTools: [],
			describeHome,
		});

		await harness.open(conversationOrigin("home_assistant:assist:device:d1", "home_assistant"));
		const spec = harness.agent.open.mock.calls[0]?.[0];

		expect(spec?.harnessTools).toEqual([]);
		expect(Object.entries(spec?.promptSections() ?? {})).toEqual([
			["luna", "# LUNA.md\n\nI am Luna."],
			["home", "# Home\n\nlight.kitchen"],
		]);
		expect(describeHome).toHaveBeenCalledOnce();
	});

	it("家の一覧を読めなければ、セッションを開かずに失敗を返す", async () => {
		const harness = createHarness(await createWorkspace({}), {
			describeHome: async () => await Promise.reject(new Error("not connected")),
		});

		await expect(
			harness.open(conversationOrigin("home_assistant:assist:device:d1", "home_assistant")),
		).rejects.toThrow("not connected");
		expect(harness.agent.open).not.toHaveBeenCalled();
	});

	it("区分の分からない会話はツールを渡さずに開かない", async () => {
		const harness = createHarness(await createWorkspace({}));

		await expect(harness.open(conversationOrigin("slack:channel:1", "slack/main"))).rejects.toThrow(
			"Unknown conversation session: slack:channel:1",
		);
		expect(harness.agent.open).not.toHaveBeenCalled();
		expect(Object.values(harness.toolSets).every((set) => set.bind.mock.calls.length === 0)).toBe(
			true,
		);
	});

	it("指定したモデルをプロファイルのモデルより優先する", async () => {
		const harness = createHarness(await createWorkspace({}));
		const model: ModelSelection = { provider: "anthropic", model: "claude", thinking: "high" };

		await harness.open(
			{ kind: "event", eventId: "event-1", eventType: "test.v1", eventSource: "test/source" },
			model,
		);

		expect(harness.agent.open.mock.calls[0]?.[0].model).toEqual(model);
	});

	it("作業エージェントはモデルを指定しなければ開かない", async () => {
		const harness = createHarness(await createWorkspace({}));

		await expect(harness.open({ kind: "worker", workerId: "w1" })).rejects.toThrow(
			"A worker session needs a model",
		);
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

	it("開くたびにownerIdを発行し、LUNA.md・MEMORY.mdを読み直す", async () => {
		const workspaceDir = await createWorkspace({});
		const harness = createHarness(workspaceDir);
		const origin: ToolOrigin = {
			kind: "event",
			eventId: "event-1",
			eventType: "test.v1",
			eventSource: "test/source",
		};

		const first = await harness.open(origin);
		await writeFile(join(workspaceDir, "MEMORY.md"), "New memory.");
		const second = await harness.open(origin);

		expect([first.ownerId, second.ownerId]).toEqual(["owner-1", "owner-2"]);
		expect(harness.agent.open.mock.calls.map(([spec]) => spec.promptSections())).toEqual([
			{ skills: "SKILLS" },
			{ skills: "SKILLS", memory: "# MEMORY.md\n\nNew memory." },
		]);
	});

	it("開いたセッションにも今のskill一覧を渡し、記憶ファイルは開いた時の版のままにする", async () => {
		const workspaceDir = await createWorkspace({ "MEMORY.md": "Old memory." });
		const harness = createHarness(workspaceDir);
		await harness.open(conversationOrigin("http:client-1", "http"));
		const promptSections = harness.agent.open.mock.calls[0]?.[0].promptSections;

		harness.readSkillList.mockReturnValue("NEW SKILLS");
		await writeFile(join(workspaceDir, "MEMORY.md"), "New memory.");

		expect(promptSections?.()).toEqual({
			skills: "NEW SKILLS",
			memory: "# MEMORY.md\n\nOld memory.",
		});
	});

	it("記録から開き直す時も同じ組み立てでランタイムの restore を呼び、記録がなければ undefined を返す", async () => {
		const harness = createHarness(await createWorkspace({}));
		const origin: ToolOrigin = { kind: "worker", workerId: "w1" };

		const restored = await harness.restore(origin, "session-1", harness.models.worker);
		harness.agent.restore.mockResolvedValueOnce(undefined);
		const missing = await harness.restore(origin, "session-2", harness.models.worker);

		expect(restored).toEqual({ ownerId: "owner-1", session: harness.session });
		expect(missing).toBeUndefined();
		expect(harness.agent.open).not.toHaveBeenCalled();
		expect(
			harness.agent.restore.mock.calls.map(([spec, sessionId]) => [spec.label, sessionId]),
		).toEqual([
			["worker:w1", "session-1"],
			["worker:w1", "session-2"],
		]);
		expect(harness.agent.restore.mock.calls[0]?.[0]).toMatchObject({
			kind: "worker",
			model: harness.models.worker,
			systemPrompt: "worker PROTOCOL",
		});
	});

	it("subagentを渡すプロファイルでは、種類のプロファイルで子のセッションを組み立てる", async () => {
		const harness = createHarness(await createWorkspace({ "LUNA.md": "I am Luna." }), {
			harnessTools: ["subagent"],
		});
		const origin = conversationOrigin("home_assistant:assist:device:d1", "home_assistant");
		harness.fastOrigins.push(origin);
		await harness.open(origin);
		const parent = harness.agent.open.mock.calls[0]?.[0];

		const child = parent?.createSubagentSpec?.("explore", {
			parentSessionId: "session-1",
			title: "調べ物",
		});

		expect(child).toMatchObject({
			kind: "subagent",
			label: "subagent:explore",
			systemPrompt: "subagent.explore PROTOCOL",
			model: harness.models.subagent,
			tools: [harness.tools["subagent.explore"]],
			subagentOrigin: { parentSessionId: "session-1", title: "調べ物" },
			createSubagentSpec: undefined,
		});
		expect(child?.promptSections()).toEqual({ skills: "SKILLS" });
		expect(child?.fastMode()).toBe(false);
		expect(harness.readSkillList).toHaveBeenLastCalledWith("subagent");
		expect(harness.toolSets["subagent.explore"].bind).toHaveBeenCalledWith({
			ownerId: "owner-2",
			origin,
		});
	});

	it("ランタイムがセッションを開けなければ失敗を返す", async () => {
		const harness = createHarness(await createWorkspace({}));
		harness.agent.open.mockImplementationOnce(() => {
			throw new Error("model is not available");
		});

		await expect(
			harness.open({
				kind: "event",
				eventId: "event-1",
				eventType: "test.v1",
				eventSource: "test/source",
			}),
		).rejects.toThrow("model is not available");
	});
});

function createHarness(workspaceDir: string, assist: Partial<SessionProfile> = {}) {
	const session: AgentSession = {
		id: "session-1",
		run: vi.fn(),
		steer: vi.fn(),
		abort: vi.fn(),
		hasBackground: vi.fn(),
		waitForBackground: vi.fn(),
		stopBackground: vi.fn(),
		setModel: vi.fn(),
		prepare: vi.fn(),
		observe: vi.fn(),
		close: vi.fn(),
		status: vi.fn(),
	};
	const agent = {
		open: vi.fn<AgentRuntimePort["open"]>(() => session),
		restore: vi.fn<AgentRuntimePort["restore"]>(async () => session),
		listModels: vi.fn<AgentRuntimePort["listModels"]>(() => []),
		status: vi.fn<AgentRuntimePort["status"]>(),
	};
	const models: Record<AgentSessionKind, ModelSelection> = {
		conversation: model("conversation"),
		event: model("event"),
		worker: model("worker"),
		subagent: model("subagent"),
	};
	const tools = byProfile(tool);
	const toolSets = byProfile((name) => toolSet(tools[name]));
	const readSkillList = vi.fn((_session: AgentSessionKind) => "SKILLS");
	const trackConversationMemory =
		vi.fn<
			(
				sessionId: string,
				files: Readonly<{ luna: string | undefined; memory: string | undefined }>,
			) => void
		>();
	let ownerCount = 0;
	const fastOrigins: ToolOrigin[] = [];
	const { open, restore } = createSessionFactory({
		agent,
		createOwnerId: () => `owner-${String(++ownerCount)}`,
		fastMode: (origin) => fastOrigins.includes(origin),
		profiles: {
			conversation: {
				discord: profile("conversation.discord", "conversation"),
				http: profile("conversation.http", "conversation"),
				assist: { ...profile("conversation.assist", "conversation"), ...assist },
			},
			event: {
				http: profile("event.http", "event"),
				other: profile("event.other", "event"),
			},
			worker: profile("worker", "worker"),
			subagent: {
				explore: subagentProfile("subagent.explore"),
				general: subagentProfile("subagent.general"),
			},
		},
		readSkillList,
		trackConversationMemory,
		workspaceDir,
	});
	return {
		agent,
		fastOrigins,
		models,
		open,
		readSkillList,
		restore,
		session,
		tools,
		toolSets,
		trackConversationMemory,
	};

	function model(kind: AgentSessionKind): ModelSelection {
		return { provider: "openai-codex", model: `${kind}-model`, thinking: "medium" };
	}

	function tool(name: ProfileName): AgentTool {
		return { name: `${name}_tool`, description: name, parameters: {}, execute: vi.fn() };
	}

	function toolSet(bound: AgentTool) {
		return { definitions: [], bind: vi.fn<ToolSet["bind"]>(() => [bound]), release: vi.fn() };
	}

	function profile(name: ProfileName, kind: AgentSessionKind) {
		return {
			developerInstructions: [`${name} PROTOCOL`],
			includeWorkspaceInstructions: kind !== "worker",
			model: kind === "worker" ? undefined : () => models[kind],
			tools: toolSets[name],
			harnessTools: [...HARNESS_TOOLS],
			describeHome: undefined,
		};
	}

	function subagentProfile(name: ProfileName) {
		return {
			developerInstructions: [`${name} PROTOCOL`],
			model: () => models.subagent,
			tools: toolSets[name],
			harnessTools: [...HARNESS_TOOLS],
		};
	}
}

function byProfile<T>(create: (name: ProfileName) => T): Record<ProfileName, T> {
	return {
		"conversation.discord": create("conversation.discord"),
		"conversation.http": create("conversation.http"),
		"conversation.assist": create("conversation.assist"),
		"event.http": create("event.http"),
		"event.other": create("event.other"),
		worker: create("worker"),
		"subagent.explore": create("subagent.explore"),
		"subagent.general": create("subagent.general"),
	};
}

function conversationOrigin(key: string, source: string): ToolOrigin {
	return { kind: "conversation", session: { key, source, context: {} } };
}

async function createWorkspace(files: Readonly<Record<string, string>>): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "luna-session-factory-"));
	temporaryDirectories.push(directory);
	await Promise.all(
		Object.entries(files).map(
			async ([name, content]) => await writeFile(join(directory, name), content),
		),
	);
	return directory;
}
