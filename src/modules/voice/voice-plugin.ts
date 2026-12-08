import { randomUUID } from "node:crypto";

import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import { PROMPT_ORDER } from "../../kernel/prompt-order";
import { buildSystemPrompt } from "../../kernel/session-opener";
import { PiModelStreams } from "../agent/adapters/outbound/pi/pi-model-stream";
import { isDiscordConversationSession } from "../discord/domain/discord-event";
import { readWorkspaceBaseInstructions } from "../workspace/application/workspace-instructions";
import type { TtsSetting, VoiceSetting } from "../workspace/domain/workspace-config";
import { AivisSpeechSynthesizer } from "./adapters/aivis-speech-synthesizer";
import { DiscordVoiceGateway } from "./adapters/discord-voice-gateway";
import { PiInterruptClassifier } from "./adapters/pi-interrupt-classifier";
import { SherpaTranscriber } from "./adapters/sherpa-transcriber";
import { createSpeechDetector } from "./adapters/silero-vad";
import { SpeechClippingTranscriber } from "./adapters/speech-clipping-transcriber";
import { SpeechCppSynthesizer } from "./adapters/speech-cpp-synthesizer";
import { createVoiceToolProvider } from "./adapters/voice-tool-provider";
import { VoiceChannelService } from "./application/voice-channel-service";
import { DELEGATE_TOOL, VoiceResponder } from "./application/voice-responder";
import {
	VOICE_DELEGATED_EVENT_TYPE,
	VOICE_TRANSCRIPT_EVENT_TYPE,
	VOICE_UTTERANCE_EVENT_TYPE,
} from "./domain/voice-event";
import type { SpeechSynthesizerPort } from "./ports/speech-port";
import { voiceFrontInstructions } from "./voice-front-instructions";
import { VOICE_INSTRUCTIONS } from "./voice-instructions";

const VOICE_EMPTY_JOIN_WAIT_MS = 60_000;
// 声の返事は待てないので、会話のリクエストより短く打ち切る。
const VOICE_FRONT_TIMEOUT_MS = 30_000;
// 判定を待つ間もエージェントは小さな声で話し続ける。これを超えたら割り込みとして扱う。
const VOICE_INTERRUPT_TIMEOUT_MS = 3_000;
// 1文の合成。別のホストのTTSが落ちている時に、返事を長く止めないため。
const VOICE_TTS_TIMEOUT_MS = 15_000;

declare module "@deepseek-ai/cordis" {
	interface Context {
		voice: VoiceService;
	}
}

class VoiceService extends Service {
	private readonly channel: VoiceChannelService;

	constructor(ctx: Context, channel: VoiceChannelService) {
		super(ctx, "voice");
		this.channel = channel;
	}

	// VCに紐づいた会話かどうか。紐づいた会話は高速モードで返し、常設でないスコープでも受け付ける。
	isBound(sessionKey: string): boolean {
		return this.channel.isBound(sessionKey);
	}
}

export const voicePlugin = {
	name: "voice",
	provide: "voice",
	inject: ["log", "lifecycle", "discord", "tools", "prompt", "conversation", "agent", "workspace"],
	async apply(ctx: Context, setting: VoiceSetting): Promise<void> {
		const logger = ctx.log.logger;
		const { workspaceDir, config } = ctx.workspace;
		const model = config.models.voice;
		const conversation = ctx.conversation;

		const classifier = await PiInterruptClassifier.create({
			...setting.interruptModel,
			timeoutMs: VOICE_INTERRUPT_TIMEOUT_MS,
			fetch: globalThis.fetch,
		});
		const modelStreams = new PiModelStreams({
			models: ctx.agent.models,
			requestTimeoutMs: VOICE_FRONT_TIMEOUT_MS,
		});
		const transcriber = SpeechClippingTranscriber.create(
			setting.vadModel,
			await SherpaTranscriber.create({
				kind: setting.sttModelKind,
				modelDir: setting.sttModelDir,
				numThreads: setting.sttThreads,
			}),
		);
		const voice = new VoiceChannelService({
			gateway: new DiscordVoiceGateway(ctx.discord.client, {
				silenceMs: setting.silenceMs,
				createDetector: () => createSpeechDetector(setting.vadModel),
				logger,
				now: () => performance.now(),
			}),
			transcriber,
			synthesizer: createSynthesizer(setting.tts),
			classifier,
			openResponder: async () => {
				const instructions = await readWorkspaceBaseInstructions(workspaceDir);
				const stream = modelStreams.open({
					model,
					systemPrompt: buildSystemPrompt({
						developerInstructions: [
							voiceFrontInstructions({
								emoji: setting.tts.engine === "speech-cpp" && setting.tts.emoji,
							}),
						],
						skills: "",
						luna: instructions.luna,
						memory: instructions.memory,
					}),
					tools: [DELEGATE_TOOL],
				});
				return new VoiceResponder(stream, logger);
			},
			conversation: { accept: (input) => conversation.accept(input) },
			isVoiceSession: isDiscordConversationSession,
			createId: randomUUID,
			now: () => new Date(),
			monotonic: () => performance.now(),
			logger,
			emptyJoinWaitMs: VOICE_EMPTY_JOIN_WAIT_MS,
			turn: {
				silenceMs: setting.silenceMs,
				turnWaitMs: setting.turnWaitMs,
				unfinishedTurnWaitMs: setting.unfinishedTurnWaitMs,
			},
		});

		ctx.tools.register(createVoiceToolProvider(voice), { profiles: ["conversation", "event"] });
		ctx.prompt.add("voice", VOICE_INSTRUCTIONS, {
			profiles: ["conversation"],
			order: PROMPT_ORDER.voice,
		});
		// 声の入力は集約を待たずに渡す。
		conversation.immediate(VOICE_UTTERANCE_EVENT_TYPE);
		conversation.immediate(VOICE_DELEGATED_EVENT_TYPE);
		conversation.immediate(VOICE_TRANSCRIPT_EVENT_TYPE);
		ctx.on("conversation/batch-settled", (eventIds) => voice.onBatchSettled(eventIds));
		await ctx.plugin(VoiceService, voice);

		ctx.lifecycle.register({ stopIntake: async () => await voice.stop() });
	},
};

function createSynthesizer(setting: TtsSetting): SpeechSynthesizerPort {
	if (setting.engine === "voicevox") {
		return new AivisSpeechSynthesizer(setting.url, setting.speaker, setting.speed);
	}
	return new SpeechCppSynthesizer({
		baseUrl: setting.url,
		voice: setting.voice,
		speed: setting.speed,
		timeoutMs: VOICE_TTS_TIMEOUT_MS,
	});
}
