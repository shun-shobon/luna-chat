import { randomUUID } from "node:crypto";

import type {
	AgentRuntimePort,
	AgentSession,
	AgentSessionSpec,
	HarnessToolName,
	ModelSelection,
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

const HARNESS_TOOLS: readonly HarnessToolName[] = [
	"exec_command",
	"write_stdin",
	"stop_background",
	"read",
	"edit",
	"write",
	"view_image",
	"web_run",
	"image_gen",
];

export type SessionProfile = Readonly<{
	developerInstructions: readonly string[];
	// 作業エージェントは依頼文だけで動けるため、人格と記憶は必要な時に自分で読ませる。
	includeWorkspaceInstructions: boolean;
	// 作業エージェントのモデルはタスクごとに決まるため、プロファイルには持たせない。
	model: (() => ModelSelection) | undefined;
	tools: ToolSet;
}>;

export type SessionProfiles = Readonly<{
	conversation: Readonly<Record<ConversationAudience, SessionProfile>>;
	event: Readonly<Record<EventAudience, SessionProfile>>;
	worker: SessionProfile;
}>;

export function buildSystemPrompt(input: {
	developerInstructions: readonly string[];
	skills: string;
	luna: string | undefined;
	memory: string | undefined;
}): string {
	return [
		...input.developerInstructions,
		input.skills,
		input.luna === undefined ? undefined : `# LUNA.md\n\n${input.luna}`,
		input.memory === undefined ? undefined : `# MEMORY.md\n\n${input.memory}`,
	]
		.filter((section) => section !== undefined && section.trim().length > 0)
		.join("\n\n");
}

export function createSessionFactory(input: {
	agent: AgentRuntimePort;
	createOwnerId?: (() => string) | undefined;
	// 実行元ごとに、今のリクエストを高速モードで送るかを決める。VCに紐づいた会話を速く返すため。
	fastMode: (origin: ToolOrigin) => boolean;
	profiles: SessionProfiles;
	readSkillsPrompt: () => string;
	// 会話セッションが記憶ファイルのどの版を見て始めたかを覚えさせる。
	trackConversationMemory: (
		sessionId: string,
		files: Readonly<{ luna: string | undefined; memory: string | undefined }>,
	) => void;
	workspaceDir: string;
}): Readonly<{ open: OpenAgentSession; restore: RestoreAgentSession }> {
	const createOwnerId = input.createOwnerId ?? randomUUID;
	const prepare = async (origin: ToolOrigin, model: ModelSelection | undefined) => {
		const audience = sessionAudienceOf(origin);
		const kind = audience.kind;
		const profile = profileOf(input.profiles, audience);
		const selected = model ?? profile.model?.();
		if (selected === undefined) throw new Error(`A ${kind} session needs a model`);
		const ownerId = createOwnerId();
		const instructions = profile.includeWorkspaceInstructions
			? await readWorkspaceBaseInstructions(input.workspaceDir)
			: { luna: undefined, memory: undefined };
		const spec: AgentSessionSpec = {
			kind,
			label: describeOrigin(origin),
			cwd: input.workspaceDir,
			systemPrompt: buildSystemPrompt({
				developerInstructions: profile.developerInstructions,
				skills: input.readSkillsPrompt(),
				luna: instructions.luna,
				memory: instructions.memory,
			}),
			model: selected,
			tools: profile.tools.bind({ ownerId, origin }),
			harnessTools: HARNESS_TOOLS,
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
	return `task:${origin.taskId}`;
}
