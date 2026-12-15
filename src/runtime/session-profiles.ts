import type { ModelSelection } from "../modules/agent/ports/outbound/agent-session-port";
import {
	HOME_ASSISTANT_TOOL_INSTRUCTIONS,
	HOME_ASSISTANT_WATCH_INSTRUCTIONS,
} from "../modules/home-assistant/home-assistant-instructions";
import type { LoggerPort } from "../modules/observability/ports/logger-port";
import { createToolSet } from "../modules/tool/application/tool-set";
import type { ToolSet } from "../modules/tool/application/tool-set";
import type { ToolProvider } from "../modules/tool/ports/tool-provider";
import { VOICE_INSTRUCTIONS } from "../modules/voice/voice-instructions";
import type { SessionProfile, SessionProfiles } from "./session-factory";
import { SESSION_DEVELOPER_INSTRUCTIONS } from "./session-instructions";

export type SessionToolProviders = Readonly<{
	discordRead: ToolProvider;
	discordWrite: ToolProvider;
	conversationDelegation: ToolProvider;
	taskBoard: ToolProvider;
	taskReport: ToolProvider;
	wait: ToolProvider;
	httpResponse: ToolProvider;
	assistResponse: ToolProvider;
	homeAssistant: ToolProvider | undefined;
	voice: ToolProvider | undefined;
}>;

export function createSessionProfiles(input: {
	conversationModel: () => ModelSelection;
	eventModel: () => ModelSelection;
	logger: LoggerPort;
	providers: SessionToolProviders;
}): Readonly<{ profiles: SessionProfiles; release: (ownerId: string) => Promise<void> }> {
	const { providers } = input;
	const optional = (provider: ToolProvider | undefined): readonly ToolProvider[] =>
		provider === undefined ? [] : [provider];
	const shared = [
		providers.discordRead,
		providers.conversationDelegation,
		providers.taskBoard,
		providers.wait,
		...optional(providers.homeAssistant),
	];
	const toolSets = {
		discord: createToolSet(
			[...shared, providers.discordWrite, ...optional(providers.voice)],
			input.logger,
		),
		http: createToolSet([...shared, providers.httpResponse], input.logger),
		assist: createToolSet([...shared, providers.assistResponse], input.logger),
		other: createToolSet(shared, input.logger),
		worker: createToolSet(
			[
				providers.discordRead,
				providers.taskReport,
				providers.wait,
				...optional(providers.homeAssistant),
			],
			input.logger,
		),
	};
	const homeAssistantInstructions =
		providers.homeAssistant === undefined
			? []
			: [HOME_ASSISTANT_TOOL_INSTRUCTIONS, HOME_ASSISTANT_WATCH_INSTRUCTIONS];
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
	});
	const event = (instructions: readonly string[], tools: ToolSet): SessionProfile => ({
		developerInstructions: [...instructions, ...homeAssistantInstructions],
		includeWorkspaceInstructions: true,
		model: input.eventModel,
		tools,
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
				assist: conversation(instructions.conversation.assist, toolSets.assist, []),
				other: conversation(instructions.conversation.other, toolSets.other, []),
			},
			event: {
				http: event(instructions.event.http, toolSets.http),
				other: event(instructions.event.other, toolSets.other),
			},
			worker: {
				developerInstructions: [
					...instructions.worker,
					...(providers.homeAssistant === undefined ? [] : [HOME_ASSISTANT_TOOL_INSTRUCTIONS]),
				],
				includeWorkspaceInstructions: false,
				model: undefined,
				tools: toolSets.worker,
			},
		},
		release: async (ownerId) => {
			await Promise.all(Object.values(toolSets).map(async (set) => await set.release(ownerId)));
		},
	};
}
