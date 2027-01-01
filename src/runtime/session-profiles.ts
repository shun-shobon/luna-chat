import type {
	HarnessToolName,
	ModelSelection,
	SubagentKind,
} from "../modules/agent/ports/outbound/agent-session-port";
import { SUBAGENT_SESSION_INSTRUCTIONS } from "../modules/agent/subagent-instructions";
import { HOME_ASSISTANT_TOOL_INSTRUCTIONS } from "../modules/home-assistant/home-assistant-instructions";
import type { LoggerPort } from "../modules/observability/ports/logger-port";
import { pickTools } from "../modules/tool/application/pick-tools";
import { createToolSet } from "../modules/tool/application/tool-set";
import type { ToolSet } from "../modules/tool/application/tool-set";
import type { ToolProvider } from "../modules/tool/ports/tool-provider";
import { VOICE_INSTRUCTIONS } from "../modules/voice/voice-instructions";
import type { SessionProfile, SessionProfiles } from "./session-factory";
import { SESSION_DEVELOPER_INSTRUCTIONS } from "./session-instructions";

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
	"load_skill",
];
// 結果が後から届くため、最初の実行で応答が確定するHTTPには渡さない。
const HARNESS_TOOLS_WITH_SUBAGENT: readonly HarnessToolName[] = [...HARNESS_TOOLS, "subagent"];

const EXPLORE_HARNESS_TOOLS: readonly HarnessToolName[] = [
	"exec_command",
	"write_stdin",
	"stop_background",
	"read",
	"view_image",
	"web_run",
	"load_skill",
];
const GENERAL_HARNESS_TOOLS: readonly HarnessToolName[] = [
	...EXPLORE_HARNESS_TOOLS,
	"edit",
	"write",
];

export type SessionToolProviders = Readonly<{
	discordRead: ToolProvider;
	discordWrite: ToolProvider;
	sessionMessage: ToolProvider;
	workers: ToolProvider;
	wait: ToolProvider;
	httpResponse: ToolProvider;
	assistResponse: ToolProvider;
	homeAssistant: ToolProvider | undefined;
	voice: ToolProvider | undefined;
}>;

export function createSessionProfiles(input: {
	conversationModel: () => ModelSelection;
	eventModel: () => ModelSelection;
	assistModel: () => ModelSelection;
	subagentModel: (kind: SubagentKind) => ModelSelection;
	// HAの接続を設定していなければ undefined。
	describeHome: (() => Promise<string>) | undefined;
	logger: LoggerPort;
	providers: SessionToolProviders;
}): Readonly<{ profiles: SessionProfiles; release: (ownerId: string) => Promise<void> }> {
	const { providers } = input;
	const optional = (provider: ToolProvider | undefined): readonly ToolProvider[] =>
		provider === undefined ? [] : [provider];
	const shared = [
		providers.discordRead,
		providers.sessionMessage,
		providers.workers,
		providers.wait,
		...optional(providers.homeAssistant),
	];
	const toolSets = {
		discord: createToolSet(
			[...shared, providers.discordWrite, ...optional(providers.voice)],
			input.logger,
		),
		http: createToolSet([...shared, providers.httpResponse], input.logger),
		assist: createToolSet(
			[
				providers.assistResponse,
				...(providers.homeAssistant === undefined
					? []
					: [pickTools(providers.homeAssistant, ["ha_get_state", "ha_call_service"])]),
				pickTools(providers.workers, ["session_start"]),
				providers.sessionMessage,
			],
			input.logger,
		),
		other: createToolSet(shared, input.logger),
		worker: createToolSet(shared, input.logger),
		subagent: createToolSet(
			[pickTools(providers.discordRead, ["read_message_history", "list_channels"])],
			input.logger,
		),
	};
	const homeAssistantInstructions =
		providers.homeAssistant === undefined ? [] : [HOME_ASSISTANT_TOOL_INSTRUCTIONS];
	const voiceInstructions = providers.voice === undefined ? [] : [VOICE_INSTRUCTIONS];
	const conversation = (
		instructions: readonly string[],
		tools: ToolSet,
		harnessTools: readonly HarnessToolName[],
		extra: readonly string[],
	): SessionProfile => ({
		developerInstructions: [...instructions, ...extra, ...homeAssistantInstructions],
		includeWorkspaceInstructions: true,
		model: input.conversationModel,
		tools,
		harnessTools,
		describeHome: undefined,
	});
	const event = (
		instructions: readonly string[],
		tools: ToolSet,
		harnessTools: readonly HarnessToolName[],
	): SessionProfile => ({
		developerInstructions: [...instructions, ...homeAssistantInstructions],
		includeWorkspaceInstructions: true,
		model: input.eventModel,
		tools,
		harnessTools,
		describeHome: undefined,
	});
	const subagent = (
		kind: SubagentKind,
		harnessTools: readonly HarnessToolName[],
	): SessionProfile => ({
		developerInstructions: [SUBAGENT_SESSION_INSTRUCTIONS[kind]],
		includeWorkspaceInstructions: false,
		model: () => input.subagentModel(kind),
		tools: toolSets.subagent,
		harnessTools,
		describeHome: undefined,
	});
	const instructions = SESSION_DEVELOPER_INSTRUCTIONS;
	return {
		profiles: {
			conversation: {
				discord: conversation(
					instructions.conversation.discord,
					toolSets.discord,
					HARNESS_TOOLS_WITH_SUBAGENT,
					voiceInstructions,
				),
				http: conversation(instructions.conversation.http, toolSets.http, HARNESS_TOOLS, []),
				assist: {
					developerInstructions: instructions.conversation.assist,
					includeWorkspaceInstructions: true,
					model: input.assistModel,
					tools: toolSets.assist,
					harnessTools: [],
					describeHome: input.describeHome,
				},
			},
			event: {
				http: event(instructions.event.http, toolSets.http, HARNESS_TOOLS),
				other: event(instructions.event.other, toolSets.other, HARNESS_TOOLS_WITH_SUBAGENT),
			},
			worker: {
				developerInstructions: [...instructions.worker, ...homeAssistantInstructions],
				includeWorkspaceInstructions: false,
				model: undefined,
				tools: toolSets.worker,
				harnessTools: HARNESS_TOOLS_WITH_SUBAGENT,
				describeHome: undefined,
			},
			subagent: {
				explore: subagent("explore", EXPLORE_HARNESS_TOOLS),
				general: subagent("general", GENERAL_HARNESS_TOOLS),
			},
		},
		release: async (ownerId) => {
			await Promise.all(Object.values(toolSets).map(async (set) => await set.release(ownerId)));
		},
	};
}
