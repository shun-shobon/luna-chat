import { createModels } from "@earendil-works/pi-ai";
import type {
	ClassifierApi,
	ClassifierContext,
	ClassifierModel,
	ClassifierQuestion,
	ClassifierResult,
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
import type { TurnClassifierPort, TurnQuestion, TurnVerdict } from "../ports/turn-classifier-port";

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

const OpenerSchema = z.enum(["none", "un", "hee", "uun", "sokka"]);

const FINISHED_QUESTION = {
	type: "bool",
	instructions:
		"A person is talking with an AI in a voice chat and has just paused briefly. heard is a speech-to-text transcript of what they have said in this turn so far, usually casual spoken Japanese with fillers, restarts and recognition errors. luna_said is what the AI said just before it, or empty. Decide from how the last clause ends whether they have finished their turn, so the AI should answer now, or paused partway and are about to continue.",
	criteria: {
		true: "The last clause completes a thought: a request, question, answer, greeting, thanks, calling the AI by its name, or a remark or opinion, however rambling the way there. Spoken Japanese often closes softly, as in 〜かな, 〜なあ, 〜と思ってる, 〜気がする, 〜んだよね, 〜って感じ, or trails off with けど or から after the main point is already said.",
		false:
			"The last clause is left open: it stops at a particle, a noun with no predicate, a connective such as て, たら, ので or とか that leads into what comes next, a filler, a stalling phrase such as そうだなあ or なんだろう, or an announcement that something is about to be said, such as 聞きたいことがあって or 思ったんだけどさ; the main point has not come yet.",
	},
} as const satisfies ClassifierQuestion;
const OPENER_QUESTION = {
	type: "choice",
	instructions:
		"Pick the short sound the AI would naturally make first, while it works out its reply to heard.",
	criteria: {
		none: "No sound: heard is a greeting, thanks, a goodbye, a call by name, a request to stop or wait, a question the AI can answer at once, something not meant for the AI, or the person is still partway.",
		un: "うん: they shared a thought, opinion or plan, or asked the AI to do something. The usual choice for a remark.",
		hee: "へえ: they told news or a fact that is new, surprising or interesting.",
		uun: "うーん: they asked the AI a question that takes real thought, such as for advice or an opinion.",
		sokka:
			"そっか: they told of trouble, tiredness, a change of plans, or the reason for something.",
	},
} as const satisfies ClassifierQuestion;
// 認識モデルは文の途中でも句点を付けることがある。言い終えた印と読ませないよう外して渡す。
const TRAILING_PERIODS = /[。．.]+$/u;

// 判定は pi-ai の classify に任せ、提供元（OpenAI の Decisions API、TypeSafe の Jev）は設定で選ぶ。
export class PiVoiceClassifier implements InterruptClassifierPort, TurnClassifierPort {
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
		const { turn: answer } = await this.#ask(
			{ luna_is_saying: question.lunaSaying, heard: question.heard },
			{
				turn: {
					type: "choice",
					instructions: INTERRUPT_INSTRUCTIONS,
					criteria: INTERRUPT_CRITERIA,
				},
			},
			signal,
		);
		if (answer?.type !== "choice") {
			throw new Error("interrupt classification returned no choice");
		}
		return VerdictSchema.parse(answer.choice);
	}

	async judgeTurn(question: TurnQuestion, signal: AbortSignal): Promise<TurnVerdict> {
		const { finished, opener } = await this.#ask(
			{ luna_said: question.lunaSaid, heard: question.heard.replace(TRAILING_PERIODS, "") },
			{ finished: FINISHED_QUESTION, opener: OPENER_QUESTION },
			signal,
		);
		if (finished?.type !== "bool" || opener?.type !== "choice") {
			throw new Error("turn classification returned no answer");
		}
		const choice = OpenerSchema.parse(opener.choice);
		return { finished: finished.probability, opener: choice === "none" ? null : choice };
	}

	async #ask(
		state: ClassifierContext["state"],
		questions: ClassifierContext["questions"],
		signal: AbortSignal,
	): Promise<ClassifierResult["answers"]> {
		const result = await this.models.classify(
			this.model,
			{ state, questions },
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
		return result.answers;
	}
}
