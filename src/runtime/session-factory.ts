import { randomUUID } from "node:crypto";

import type {
	AgentRuntimePort,
	AgentSession,
	AgentSessionKind,
	AgentSessionSpec,
	HarnessToolName,
	ModelSelection,
	SubagentKind,
	SubagentOrigin,
} from "../modules/agent/ports/outbound/agent-session-port";
import type { ToolSet } from "../modules/tool/application/tool-set";
import type { ToolOrigin } from "../modules/tool/domain/tool";
import type {
	OpenAgentSession,
	OpenedAgentSession,
	RestoreAgentSession,
} from "../modules/tool/ports/agent-session-factory-port";
import { readWorkspaceBaseInstructions } from "../modules/workspace/application/workspace-instructions";
import { sessionAudienceOf } from "./session-audience";
import type { ConversationAudience, EventAudience, SessionAudience } from "./session-audience";

export type SessionProfile = Readonly<{
	developerInstructions: readonly string[];
	// 作業エージェントは依頼文だけで動けるため、人格と記憶は必要な時に自分で読ませる。
	includeWorkspaceInstructions: boolean;
	// 作業エージェントのモデルは1つごとに決まるため、プロファイルには持たせない。
	model: (() => ModelSelection) | undefined;
	tools: ToolSet;
	harnessTools: readonly HarnessToolName[];
	// システムプロンプトの末尾に、開いた時点のものを入れる。
	describeHome: (() => Promise<string>) | undefined;
}>;

export type SessionProfiles = Readonly<{
	conversation: Readonly<Record<ConversationAudience, SessionProfile>>;
	event: Readonly<Record<EventAudience, SessionProfile>>;
	worker: SessionProfile;
	subagent: Readonly<Record<SubagentKind, SessionProfile>>;
}>;

type PromptSectionsInput = Readonly<{
	skills: string;
	luna: string | undefined;
	memory: string | undefined;
	home?: string | undefined;
}>;

function buildPromptSections(input: PromptSectionsInput): Readonly<Record<string, string>> {
	const sections = {
		skills: input.skills,
		luna: input.luna === undefined ? "" : `# LUNA.md\n\n${input.luna}`,
		memory: input.memory === undefined ? "" : `# MEMORY.md\n\n${input.memory}`,
		home: input.home ?? "",
	};
	return Object.fromEntries(Object.entries(sections).filter(([, text]) => text.trim().length > 0));
}

// 開いた後に区画を差し替えないセッション（音声モードの表と再生）のために、1つの文にまとめる。
export function buildSystemPrompt(
	input: PromptSectionsInput & Readonly<{ developerInstructions: readonly string[] }>,
): string {
	return joinInstructions([
		...input.developerInstructions,
		...Object.values(buildPromptSections(input)),
	]);
}

function joinInstructions(instructions: readonly string[]): string {
	return instructions.filter((text) => text.trim().length > 0).join("\n\n");
}

export function createSessionFactory(input: {
	agent: AgentRuntimePort;
	createOwnerId?: (() => string) | undefined;
	// 実行元ごとに、今のリクエストを高速モードで送るかを決める。VCに紐づいた会話を速く返すため。
	fastMode: (origin: ToolOrigin) => boolean;
	profiles: SessionProfiles;
	// 途中の増減に追従するため、リクエストのたびに呼ばれる。
	readSkillList: (session: AgentSessionKind) => string;
	// 会話セッションが記憶ファイルのどの版を見て始めたかを覚えさせる。
	trackConversationMemory: (
		sessionId: string,
		files: Readonly<{ luna: string | undefined; memory: string | undefined }>,
	) => void;
	workspaceDir: string;
}): Readonly<{ open: OpenAgentSession; restore: RestoreAgentSession }> {
	const createOwnerId = input.createOwnerId ?? randomUUID;
	// 始めた側の実行元で束ねる。渡すのは読み取りのツールだけで、送り主として使われることはない。
	const createSubagentSpec = (
		origin: ToolOrigin,
		subagent: SubagentKind,
		subagentOrigin: SubagentOrigin,
	): AgentSessionSpec => {
		const profile = input.profiles.subagent[subagent];
		const model = profile.model?.();
		if (model === undefined) throw new Error(`The ${subagent} subagent needs a model`);
		return {
			kind: "subagent",
			label: `subagent:${subagent}`,
			cwd: input.workspaceDir,
			systemPrompt: joinInstructions(profile.developerInstructions),
			promptSections: () =>
				buildPromptSections({
					skills: input.readSkillList("subagent"),
					luna: undefined,
					memory: undefined,
				}),
			model,
			tools: profile.tools.bind({ ownerId: createOwnerId(), origin }),
			harnessTools: profile.harnessTools,
			subagentOrigin,
			createSubagentSpec: undefined,
			fastMode: () => false,
		};
	};
	const prepare = async (origin: ToolOrigin, model: ModelSelection | undefined) => {
		const audience = sessionAudienceOf(origin);
		const kind = audience.kind;
		const profile = profileOf(input.profiles, audience);
		const selected = model ?? profile.model?.();
		if (selected === undefined) throw new Error(`A ${kind} session needs a model`);
		const ownerId = createOwnerId();
		const [instructions, home] = await Promise.all([
			profile.includeWorkspaceInstructions
				? readWorkspaceBaseInstructions(input.workspaceDir)
				: { luna: undefined, memory: undefined },
			profile.describeHome?.(),
		]);
		const readSkillList = profile.harnessTools.includes("load_skill")
			? () => input.readSkillList(kind)
			: () => "";
		const spec: AgentSessionSpec = {
			kind,
			label: describeOrigin(origin),
			cwd: input.workspaceDir,
			systemPrompt: joinInstructions(profile.developerInstructions),
			// LUNA.md と MEMORY.md は開いた時の版のまま渡す。会話への変化は memory_changed で届ける。
			promptSections: () => buildPromptSections({ ...instructions, home, skills: readSkillList() }),
			model: selected,
			tools: profile.tools.bind({ ownerId, origin }),
			harnessTools: profile.harnessTools,
			subagentOrigin: undefined,
			createSubagentSpec: profile.harnessTools.includes("subagent")
				? (subagent, subagentOrigin) => createSubagentSpec(origin, subagent, subagentOrigin)
				: undefined,
			fastMode: () => input.fastMode(origin),
		};
		const opened = (session: AgentSession): OpenedAgentSession => {
			if (kind === "conversation") input.trackConversationMemory(session.id, instructions);
			return { ownerId, session };
		};
		return { spec, opened };
	};
	return {
		open: async (origin, model) => {
			const { spec, opened } = await prepare(origin, model);
			return opened(input.agent.open(spec));
		},
		restore: async (origin, sessionId, model) => {
			const { spec, opened } = await prepare(origin, model);
			const session = await input.agent.restore(spec, sessionId);
			return session === undefined ? undefined : opened(session);
		},
	};
}

function profileOf(profiles: SessionProfiles, audience: SessionAudience): SessionProfile {
	if (audience.kind === "worker") return profiles.worker;
	if (audience.kind === "event") return profiles.event[audience.audience];
	return profiles.conversation[audience.audience];
}

function describeOrigin(origin: ToolOrigin): string {
	if (origin.kind === "conversation") return origin.session.key;
	if (origin.kind === "event") return origin.eventType;
	return `worker:${origin.workerId}`;
}
