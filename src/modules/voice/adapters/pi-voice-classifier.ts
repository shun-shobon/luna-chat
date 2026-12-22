import { createModels } from "@earendil-works/pi-ai";
import type {
	ClassifierAnswer,
	ClassifierApi,
	ClassifierContext,
	ClassifierModel,
	ClassifierQuestion,
	FetchFunction,
	Models,
} from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { typesafeProvider } from "@earendil-works/pi-ai/providers/typesafe";
import { z } from "zod";

import type {
	InterruptClassifierPort,
	InterruptQuestion,
	InterruptVerdict,
} from "../ports/interrupt-classifier-port";
import type { TurnEndClassifierPort, TurnEndQuestion } from "../ports/turn-end-classifier-port";

const QUESTION = "turn";
const VerdictSchema = z.enum(["interruption", "backchannel", "not_to_luna"]);

const INTERRUPT_INSTRUCTIONS =
	"An AI is speaking aloud in a voice chat. While it was saying luna_is_saying, a person said heard (a speech-to-text transcript that can contain recognition errors, usually Japanese). Decide whether the AI should stop talking and listen to them now.";

const INTERRUPT_CRITERIA: Readonly<Record<InterruptVerdict, string>> = {
	interruption:
		"They want the AI to stop and listen: they ask or tell it something, correct it, disagree, change the subject, or answer a question it asked with more than a short acknowledgement.",
	backchannel:
		"A short listener response that shows they follow and want it to go on, such as うん, へえ, なるほど, そうなんだ, or laughing.",
	not_to_luna:
		"Speech not meant for the AI: talking to someone else in the call, to themselves, or to someone off the call.",
};

const TURN_END_QUESTION: ClassifierQuestion = {
	type: "bool",
	instructions:
		"A person is talking with an AI in a voice chat and has just paused briefly. heard is a speech-to-text transcript of what they have said in this turn so far, usually Japanese. luna_said is what the AI said just before it, or empty. Decide whether they have finished their turn, so the AI should answer now, or paused partway and are about to continue.",
	criteria: {
		true: "They finished: a complete request, question, statement or answer the AI can respond to, a greeting, thanks, or calling the AI by its name to get its attention, including short answers to luna_said and sentences that politely trail off with けど or から but already say what they want.",
		false:
			"They are partway: the thought is missing its main point, they are searching for words, listing or telling steps, or building up to what they want to say.",
	},
};
// 認識モデルは文の途中でも句点を付けることがある。言い終えた印と読ませないよう外して渡す。
const TRAILING_PERIODS = /[。．.]+$/u;

// 判定は pi-ai の classify に任せ、提供元（OpenAI の Decisions API、TypeSafe の Jev）は設定で選ぶ。
export class PiVoiceClassifier implements InterruptClassifierPort, TurnEndClassifierPort {
	private constructor(
		private readonly models: Models,
		private readonly model: ClassifierModel<ClassifierApi>,
		private readonly options: Readonly<{ timeoutMs: number; fetch: FetchFunction }>,
	) {}

	// 鍵がないなどで使えないモデルは、読み上げのたびに失敗させず起動時に断る。
	static async create(
		input: Readonly<{ provider: string; model: string; timeoutMs: number; fetch: FetchFunction }>,
	): Promise<PiVoiceClassifier> {
		const models = createModels();
		models.setProvider(openaiProvider());
		models.setProvider(typesafeProvider());
		const model = models.getModelOfType("classifier", input.provider, input.model);
		if (model === undefined) {
			throw new Error(`Unknown classifier model: ${input.provider}/${input.model}`);
		}
		if ((await models.checkAuth(input.provider)) === undefined) {
			throw new Error(`No API key for classifier provider: ${input.provider}`);
		}
		return new PiVoiceClassifier(models, model, {
			timeoutMs: input.timeoutMs,
			fetch: input.fetch,
		});
	}

	async classify(question: InterruptQuestion, signal: AbortSignal): Promise<InterruptVerdict> {
		const answer = await this.#ask(
			{ luna_is_saying: question.lunaSaying, heard: question.heard },
			{ type: "choice", instructions: INTERRUPT_INSTRUCTIONS, criteria: INTERRUPT_CRITERIA },
			signal,
		);
		if (answer?.type !== "choice") {
			throw new Error("interrupt classification returned no choice");
		}
		return VerdictSchema.parse(answer.choice);
	}

	async hasFinished(question: TurnEndQuestion, signal: AbortSignal): Promise<boolean> {
		const answer = await this.#ask(
			{ luna_said: question.lunaSaid, heard: question.heard.replace(TRAILING_PERIODS, "") },
			TURN_END_QUESTION,
			signal,
		);
		if (answer?.type !== "bool") {
			throw new Error("turn end classification returned no bool");
		}
		return answer.probability >= 0.5;
	}

	async #ask(
		state: ClassifierContext["state"],
		question: ClassifierQuestion,
		signal: AbortSignal,
	): Promise<ClassifierAnswer | undefined> {
		const result = await this.models.classify(
			this.model,
			{ state, questions: { [QUESTION]: question } },
			{
				signal,
				timeoutMs: this.options.timeoutMs,
				// 会話は待ってくれないので、やり直して遅れるより失敗として扱う。
				maxRetries: 0,
				fetch: this.options.fetch,
			},
		);
		if (result.stopReason !== "stop") {
			throw new Error(result.errorMessage ?? `voice classification ${result.stopReason}`);
		}
		return result.answers[QUESTION];
	}
}
