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
	"An AI is one of the people in a voice chat. recent_conversation is what was said just before, oldest first, with the AI as You. The AI is now answering answering_to, or passing on a report when that is empty: it is saying luna_is_saying aloud, or is about to start when that is empty. Meanwhile speaker said heard (a speech-to-text transcript that can contain recognition errors, usually Japanese). Decide whether the AI should stop and listen to speaker now.";

const INTERRUPT_CRITERIA: Readonly<Record<InterruptVerdict, string>> = {
	interruption:
		"speaker wants the AI to stop and listen. Whoever they are, they call the AI by name, ask or tell it something, answer its question, correct it, disagree with it, or tell it to stop or be quiet; or speaker is answering_to and goes on with their story or says anything of substance.",
	backchannel:
		"A few words that show speaker follows and wants the AI to go on, such as うん, へえ, なるほど, そうなんだ, いいね, or laughing.",
	not_to_luna:
		"Speech not meant for the AI: speaker is someone other than answering_to and is talking or joking with the other people or cheering; or speaker is talking to themselves or to someone off the call.",
};

const OpenerSchema = z.enum(["none", "un", "hee", "uun", "sokka"]);

const TURN_SETTING =
	"An AI is one of the people in a voice chat. recent_conversation is what was said just before, oldest first, with the AI as You; people_in_call is how many people are there besides the AI. speaker has just paused, and heard is the speech-to-text transcript of this turn so far, usually casual spoken Japanese with fillers, restarts and recognition errors.";

const FINISHED_QUESTION = {
	type: "bool",
	instructions: `${TURN_SETTING} Decide from how the last clause of heard ends whether speaker has finished this turn, so that the others may speak now, or paused partway and is about to go on. Use recent_conversation only to understand what heard is about.`,
	criteria: {
		true: "The last clause completes what it says. A turn that ends by asking something, as in どうするの, なんだっけ, どう思う or 〜って言われたらどうする, or by calling the AI, is finished however long the story before it. So is a request, an answer, a greeting, thanks, a short reaction, or a remark or opinion, however rambling the way there. Spoken Japanese often closes softly, as in 〜かな, 〜なあ, 〜と思ってる, 〜気がする, 〜んだよね, 〜って感じ, or trails off with けど or から after the main point is already said.",
		false:
			"The last clause is left open: it stops at a particle, a noun with no predicate, a condition such as 〜した場合 or 〜って言われた時に, a connective such as て, たら, ので or とか that leads into what comes next, a filler, a stalling phrase such as そうだなあ or なんだろう, or an announcement such as 聞きたいことがあって or 思ったんだけどさ; or heard is nothing but an opening word such as でも, やっぱ, だから, あとの or その.",
	},
} as const satisfies ClassifierQuestion;
const OPENER_QUESTION = {
	type: "choice",
	instructions: `${TURN_SETTING} The AI needs a moment before it can answer. Decide whether it should make a short listening sound right now. A good listener makes one now and then, where it shows that something the speaker told them has landed, and otherwise waits quietly for its turn to speak.`,
	criteria: {
		none: "The AI just listens. Choose this when one of the last few You lines already has such a sound; someone in recent_conversation asked it to stop making them; people are talking among themselves, joking around or cheering; or heard is a question the AI can answer at once, a request, a greeting, a reaction, or something short.",
		un: "うん: speaker has just told the AI about a thought, plan or situation of their own, and the AI has been quiet for a while.",
		hee: "へえ: speaker told the AI news or a fact that is new, surprising or interesting.",
		uun: "うーん: speaker asked the AI a question that takes real thought, such as for advice or an opinion.",
		sokka:
			"そっか: speaker told the AI of trouble, tiredness, a change of plans, or the reason for something.",
	},
} as const satisfies ClassifierQuestion;
// 認識モデルは文の途中でも句点を付けることがある。言い終えた印と読ませないよう外して渡す。
const TRAILING_PERIODS = /[。．.]+$/u;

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
			{
				recent_conversation: [...question.conversation],
				answering_to: question.answeringTo,
				luna_is_saying: question.lunaSaying,
				speaker: question.speaker,
				heard: question.heard,
			},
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
			{
				people_in_call: question.peopleInCall,
				recent_conversation: [...question.conversation],
				speaker: question.speaker,
				heard: question.heard.replace(TRAILING_PERIODS, ""),
			},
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
