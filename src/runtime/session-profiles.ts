import type {
	HarnessToolName,
	ModelSelection,
} from "../modules/agent/ports/outbound/agent-session-port";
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
	};
	const homeAssistantInstructions =
		providers.homeAssistant === undefined ? [] : [HOME_ASSISTANT_TOOL_INSTRUCTIONS];
	const voiceInstructions = providers.voice === undefined ? [] : [VOICE_INSTRUCTIONS];
	const conversation = (
		instructions: readonly string[],
		tools: ToolSet,
		extra: readonly string[],
	): SessionProfile => ({
		developerInstructions: [...instructions, ...extra, ...homeAssistantInstructions],
		includeWorkspaceInstructions: true,
		model: input.conversationModel,
		tools,
		harnessTools: HARNESS_TOOLS,
		describeHome: undefined,
	});
	const event = (instructions: readonly string[], tools: ToolSet): SessionProfile => ({
		developerInstructions: [...instructions, ...homeAssistantInstructions],
		includeWorkspaceInstructions: true,
		model: input.eventModel,
		tools,
		harnessTools: HARNESS_TOOLS,
		describeHome: undefined,
	});
	const instructions = SESSION_DEVELOPER_INSTRUCTIONS;
	return {
		profiles: {
			conversation: {
				discord: conversation(
					instructions.conversation.discord,
					toolSets.discord,
					voiceInstructions,
				),
				http: conversation(instructions.conversation.http, toolSets.http, []),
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
				http: event(instructions.event.http, toolSets.http),
				other: event(instructions.event.other, toolSets.other),
			},
			worker: {
				developerInstructions: [...instructions.worker, ...homeAssistantInstructions],
				includeWorkspaceInstructions: false,
				model: undefined,
				tools: toolSets.worker,
				harnessTools: HARNESS_TOOLS,
				describeHome: undefined,
			},
		},
		release: async (ownerId) => {
			await Promise.all(Object.values(toolSets).map(async (set) => await set.release(ownerId)));
		},
	};
}
