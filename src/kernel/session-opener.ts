import { randomUUID } from "node:crypto";

import type {
	AgentRuntimePort,
	AgentSessionKind,
	HarnessToolName,
	ModelSelection,
} from "../modules/agent/ports/outbound/agent-session-port";
import { createActivityTable } from "../modules/tool/application/activity-table";
import type { ToolExecution, ToolOrigin } from "../modules/tool/domain/tool";
import type { OpenAgentSession } from "../modules/tool/ports/agent-session-factory-port";
import { readWorkspaceBaseInstructions } from "../modules/workspace/application/workspace-instructions";
import type { ToolProfile } from "./tool-profile";
import type { BoundTools } from "./tool-registry";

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
	tools: ToolProfile;
	// 作業エージェントは依頼文だけで動けるため、人格と記憶は必要な時に自分で読ませる。
	includeWorkspaceInstructions: boolean;
	// 作業エージェントのモデルはタスクごとに決まるため、プロファイルには持たせない。
	model: ModelSelection | undefined;
}>;

// 実行元ごとのプロファイル。作業エージェントは選択肢の名前ごとに worker:<名前> のツールと指示を受け取る。
export function sessionProfileOf(
	origin: ToolOrigin,
	models: Readonly<{ conversation: ModelSelection; event: ModelSelection }>,
): SessionProfile {
	switch (origin.kind) {
		case "conversation":
			return {
				tools: "conversation",
				includeWorkspaceInstructions: true,
				model: models.conversation,
			};
		case "event":
			return { tools: "event", includeWorkspaceInstructions: true, model: models.event };
		case "task":
			return {
				tools: `worker:${origin.worker}`,
				includeWorkspaceInstructions: false,
				model: undefined,
			};
		default: {
			const unknownOrigin: never = origin;
			throw new Error(`Unknown tool origin: ${JSON.stringify(unknownOrigin)}`);
		}
	}
}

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

export function createSessionOpener(input: {
	agent: Pick<AgentRuntimePort, "open">;
	createOwnerId?: (() => string) | undefined;
	// 実行元ごとに、今のリクエストを高速モードで送るかを決める。VCに紐づいた会話を速く返すため。
	fastMode: (origin: ToolOrigin) => boolean;
	profileOf: (origin: ToolOrigin) => SessionProfile;
	developerInstructions: (profile: ToolProfile) => readonly string[];
	bindTools: (profile: ToolProfile, execution: Omit<ToolExecution, "signal">) => BoundTools;
	readSkillsPrompt: () => string;
	workspaceDir: string;
}): OpenAgentSession {
	const createOwnerId = input.createOwnerId ?? randomUUID;
	return async (origin: ToolOrigin, model?: ModelSelection) => {
		const kind = sessionKindOf(origin);
		const profile = input.profileOf(origin);
		const selected = model ?? profile.model;
		if (selected === undefined) throw new Error(`A ${kind} session needs a model`);
		const ownerId = createOwnerId();
		const activities = createActivityTable();
		const instructions = profile.includeWorkspaceInstructions
			? await readWorkspaceBaseInstructions(input.workspaceDir)
			: { luna: undefined, memory: undefined };
		const bound = input.bindTools(profile.tools, { ownerId, origin, activities });
		// システムプロンプトは開いた時点の登録で固定し、ツールは run の境目ごとに今の登録を読ませる。
		const session = input.agent.open({
			kind,
			label: describeOrigin(origin),
			cwd: input.workspaceDir,
			systemPrompt: buildSystemPrompt({
				developerInstructions: input.developerInstructions(profile.tools),
				skills: input.readSkillsPrompt(),
				luna: instructions.luna,
				memory: instructions.memory,
			}),
			model: selected,
			tools: () => bound.current(),
			harnessTools: HARNESS_TOOLS,
			fastMode: () => input.fastMode(origin),
			activities,
		});
		return { ownerId, session };
	};
}

function sessionKindOf(origin: ToolOrigin): AgentSessionKind {
	return origin.kind === "task" ? "worker" : origin.kind;
}

function describeOrigin(origin: ToolOrigin): string {
	if (origin.kind === "conversation") return origin.session.key;
	if (origin.kind === "event") return origin.eventType;
	return `task:${origin.taskId}`;
}
