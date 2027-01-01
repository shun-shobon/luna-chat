import { afterEach, describe, expect, it, vi } from "vitest";

import { settleMicrotasks } from "../../../shared/testing/settle-microtasks";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { Opener } from "../domain/opener";
import type { VoiceRecordEntry } from "../domain/voice-record";
import type { InterruptClassifierPort } from "../ports/interrupt-classifier-port";
import {
	createFakeFront,
	createFakePlayback,
	speechSegment,
	textSynthesizer,
} from "../testing/fake-voice";
import type { OpenerVoice } from "./opener-voices";
import { SpeechOutput } from "./speech-output";
import { TurnTracker } from "./turn-tracker";
import type { Turn } from "./turn-tracker";
import { VoiceResponder } from "./voice-responder";
import { VoiceSession } from "./voice-session";

const SPEAKERS = new Map([
	["42", "ハル"],
	["7", "ユウ"],
]);
const AT = new Date(2026, 10, 19, 12, 0, 0);
const TURN_WAIT_MS = 800;

function setup() {
	vi.useFakeTimers();
	const logger = createRecordingLogger();
	const clock = { at: AT };
	const front = createFakeFront();
	const playback = createFakePlayback();
	const classifier = {
		classify: vi.fn<InterruptClassifierPort["classify"]>(async () => "interruption"),
	};
	const openers = new Map<Opener, OpenerVoice>([
		["un", { text: "うん。", audio: { pcm: Buffer.from("うん。") } }],
	]);
	const verdict: { finished: number; opener: Opener | null } = { finished: 0.7, opener: null };
	const delegated: Array<Readonly<{ request: string; transcript: readonly VoiceRecordEntry[] }>> =
		[];
	const hear = vi.fn<(turn: Turn) => boolean>(() => false);
	const speakerName = async (userId: string): Promise<string> => SPEAKERS.get(userId) ?? userId;
	const handlers: { session?: VoiceSession } = {};
	const turns = new TurnTracker(
		{
			classifier: { judgeTurn: async () => ({ ...verdict }) },
			scene: () => ({ conversation: [], peopleInCall: 2 }),
			speakerName,
			logger,
			now: () => Date.now(),
			silenceMs: 500,
			turnWaitMs: TURN_WAIT_MS,
			unfinishedTurnWaitMs: 2000,
		},
		{
			onDraft: (turn) => handlers.session?.draft(turn),
			onCommit: (turn, opener) => handlers.session?.commit(turn, opener),
			onDiscard: () => handlers.session?.discard(),
		},
	);
	const session = new VoiceSession(
		{
			responder: new VoiceResponder(front.stream, logger),
			output: new SpeechOutput({
				synthesizer: textSynthesizer,
				playback,
				logger,
				now: () => Date.now(),
			}),
			classifier,
			openers,
			speakerName,
			back: {
				delegate: (request, transcript) => {
					delegated.push({ request, transcript });
					return true;
				},
				hear,
			},
			logger,
			now: () => Date.now(),
			clock: () => clock.at,
		},
		turns,
	);
	handlers.session = session;

	const speak = async (userId: string, text: string): Promise<void> => {
		session.speechStarted(userId);
		session.segment(userId, speechSegment(text));
		await settleMicrotasks();
	};
	const commitTurn = async (): Promise<void> => {
		await vi.advanceTimersByTimeAsync(TURN_WAIT_MS);
		await settleMicrotasks();
	};
	const finishPlaying = async (): Promise<void> => {
		playback.finishPlaying();
		await settleMicrotasks();
	};
	const events = () => logger.entries.map((entry) => entry.event);
	return {
		session,
		clock,
		front,
		playback,
		classifier,
		verdict,
		delegated,
		hear,
		logger,
		speak,
		commitTurn,
		finishPlaying,
		events,
	};
}

const call = (front: ReturnType<typeof createFakeFront>, index: number) => {
	const found = front.calls[index];
	if (found === undefined) throw new Error(`front was not asked ${String(index + 1)} times`);
	return found;
};

const heard = (userId: string, text: string): VoiceRecordEntry => ({
	kind: "heard",
	at: AT,
	userId,
	speaker: SPEAKERS.get(userId) ?? userId,
	text,
	aside: null,
});

async function speakingSecondSentence(context: ReturnType<typeof setup>) {
	await context.speak("42", "ルナ、昔話をお願い");
	call(context.front, 0).say("一文目。二文目。三文目。");
	await context.commitTurn();
	await context.finishPlaying();
	expect(context.playback.plays.map((play) => play.text)).toEqual(["一文目。", "二文目。"]);
}

afterEach(() => {
	vi.useRealTimers();
});

describe("VoiceSession", () => {
	describe("ターンへの返事", () => {
		it("区切りの時点で表に返事を作らせ始め、ターンが確定してから再生する", async () => {
			const { front, playback, speak, finishPlaying } = setup();

			await speak("42", "ルナ、こんにちは");

			const first = call(front, 0);
			expect(first.recordLines()).toEqual(["[12:00:00] ハル: ルナ、こんにちは"]);
			expect(first.prompt).toMatch(/ハル just finished speaking\. .*$/u);
			first.say("こんにちは。元気");
			first.say("？");
			first.end();
			await settleMicrotasks();
			await vi.advanceTimersByTimeAsync(TURN_WAIT_MS - 1);
			expect(playback.plays).toEqual([]);

			await vi.advanceTimersByTimeAsync(1);
			await settleMicrotasks();
			expect(playback.plays.map((play) => play.text)).toEqual(["こんにちは。"]);
			await finishPlaying();
			expect(playback.plays.map((play) => play.text)).toEqual(["こんにちは。", "元気？"]);
		});

		it("再生し終えた返事を会話記録に残し、次の返事の材料にする", async () => {
			const { front, speak, commitTurn, finishPlaying, events } = setup();
			await speak("42", "ルナ、こんにちは");
			call(front, 0).say("こんにちは。");
			call(front, 0).end();
			await commitTurn();
			await finishPlaying();

			await speak("42", "元気だよ");

			expect(call(front, 1).recordLines()).toEqual([
				"[12:00:00] ハル: ルナ、こんにちは",
				"[12:00:00] You: こんにちは。",
				"[12:00:00] ハル: 元気だよ",
			]);
			expect(events()).toContain("voice.turn.latency");
		});

		it("確定前に同じ話者の続きが来たら作りかけを捨て、つなげた発話で作り直す", async () => {
			const { session, front, playback, delegated, speak, commitTurn, finishPlaying } = setup();
			await speak("42", "ルナ");
			const discarded = call(front, 0);
			discarded.say("なに？");
			discarded.delegate("捨てた返事の依頼");
			await settleMicrotasks();

			session.speechStarted("42");
			session.segment("42", speechSegment("明日の天気は"));
			await settleMicrotasks();

			expect(discarded.signal.aborted).toBe(true);
			const remade = call(front, 1);
			expect(remade.recordLines()).toEqual(["[12:00:00] ハル: ルナ明日の天気は"]);
			remade.say("晴れだよ。");
			remade.end();
			await commitTurn();
			await finishPlaying();
			expect(playback.plays.map((play) => play.text)).toEqual(["晴れだよ。"]);
			expect(delegated).toEqual([]);

			await speak("42", "ありがとう");
			expect(call(front, 2).recordLines()).toEqual([
				"[12:00:00] ハル: ルナ明日の天気は",
				"[12:00:00] You: 晴れだよ。",
				"[12:00:00] ハル: ありがとう",
			]);
		});

		it("確定前に別の話者の発話が来たら、作りかけを捨ててその人への返事を作り始める", async () => {
			const { front, playback, speak } = setup();
			await speak("42", "ねえルナ");
			call(front, 0).say("なに？");

			await speak("7", "今日さ");

			expect(call(front, 0).signal.aborted).toBe(true);
			expect(call(front, 1).prompt).toContain("ユウ just finished speaking.");
			expect(playback.plays).toEqual([]);
		});

		it("先行生成が何も言わずに終わったら、確定しても表に頼み直さず黙る", async () => {
			const { session, front, playback, speak, commitTurn } = setup();
			await speak("42", "それでさ、昨日");
			call(front, 0).end();
			await commitTurn();

			expect(front.calls).toHaveLength(1);
			expect(playback.plays).toEqual([]);

			session.report("昨日の件は調べた");
			await settleMicrotasks();
			expect(call(front, 1).prompt).toContain("A new backstage report arrived");
		});

		it("表が途中で失敗したら、それまでに出た文だけを再生してログに残す", async () => {
			const { front, playback, speak, commitTurn, finishPlaying, logger } = setup();
			await speak("42", "ルナ、こんにちは");
			call(front, 0).say("えっと。それは");
			call(front, 0).fail(new Error("upstream 500"));
			await commitTurn();
			await finishPlaying();

			expect(playback.plays.map((play) => play.text)).toEqual(["えっと。"]);
			expect(logger.entries).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ level: "error", event: "voice.front.failed" }),
					expect.objectContaining({
						event: "voice.front.responded",
						details: expect.objectContaining({ failed: true, pregenerated: true }),
					}),
				]),
			);
		});

		it("先行生成で表が何も言わずに失敗しても、確定時に頼み直さない", async () => {
			const { front, playback, speak, commitTurn } = setup();
			await speak("42", "ルナ、こんにちは");
			call(front, 0).fail(new Error("timeout"));
			await commitTurn();

			expect(front.calls).toHaveLength(1);
			expect(playback.plays).toEqual([]);
		});
	});

	describe("裏への依頼", () => {
		it("確定前に表が出した依頼は、確定してから裏へまだ渡していない会話記録と一緒に渡す", async () => {
			const { front, delegated, speak, commitTurn, finishPlaying } = setup();
			await speak("42", "明日の天気わかる？");
			call(front, 0).say("調べるね。");
			call(front, 0).delegate("明日の東京の天気");
			call(front, 0).end();
			await settleMicrotasks();
			expect(delegated).toEqual([]);

			await commitTurn();
			expect(delegated).toEqual([
				{ request: "明日の東京の天気", transcript: [heard("42", "明日の天気わかる？")] },
			]);
			await finishPlaying();

			await speak("42", "傘はいる？");
			call(front, 1).delegate("明日の東京で傘が要るか");
			await commitTurn();

			expect(delegated[1]).toEqual({
				request: "明日の東京で傘が要るか",
				transcript: [
					{
						kind: "said",
						at: AT,
						played: ["調べるね。"],
						cut: null,
						dropped: [],
						openerOnly: false,
					},
					heard("42", "傘はいる？"),
				],
			});
		});

		it("確定した後に表が出した依頼は、すぐに裏へ渡す", async () => {
			const { front, delegated, speak, commitTurn } = setup();
			await speak("42", "電気を消してほしい");
			await commitTurn();

			call(front, 0).delegate("リビングの電気を消す");
			await settleMicrotasks();

			expect(delegated.map((entry) => entry.request)).toEqual(["リビングの電気を消す"]);
		});

		it("先行生成が依頼だけを出して終わっても、確定したら裏へ渡す", async () => {
			const { front, delegated, speak, commitTurn } = setup();
			await speak("42", "電気を消してほしい");
			call(front, 0).delegate("リビングの電気を消す");
			call(front, 0).end();
			await commitTurn();

			expect(delegated.map((entry) => entry.request)).toEqual(["リビングの電気を消す"]);
			expect(front.calls).toHaveLength(1);
		});

		it("表の知らないツール呼び出しや空の依頼は、裏へ渡さずログに残す", async () => {
			const { front, delegated, speak, commitTurn, logger } = setup();
			await speak("42", "調べて");
			await commitTurn();

			call(front, 0).toolCall("web_search", { query: "天気" });
			call(front, 0).toolCall("delegate", { request: "  " });
			call(front, 0).toolCall("delegate", "明日の天気");
			call(front, 0).end();
			await settleMicrotasks();

			expect(delegated).toEqual([]);
			expect(
				logger.entries.filter((entry) => entry.event === "voice.front.invalid_tool_call"),
			).toHaveLength(3);
		});

		it("確定した発話を裏が受け取ったら、閉じる時の会話記録に重ねて入れない", async () => {
			const { session, front, hear, speak, commitTurn } = setup();
			await speak("42", "電気を消してほしい");
			call(front, 0).delegate("リビングの電気を消す");
			call(front, 0).end();
			await commitTurn();

			hear.mockReturnValue(true);
			await speak("42", "寝室もお願い");
			call(front, 1).end();
			await commitTurn();

			expect(hear).toHaveBeenLastCalledWith(
				expect.objectContaining({ userId: "42", speaker: "ハル", text: "寝室もお願い" }),
			);
			await expect(session.close()).resolves.toEqual([]);
		});
	});

	describe("読み上げ中に聞こえた声", () => {
		it("割り込みなら再生と表の要求を止め、言えた所を残して、その声を次のターンにする", async () => {
			const context = setup();
			const { session, front, playback, classifier, commitTurn, logger } = context;
			await speakingSecondSentence(context);
			call(front, 0).say("四文目");
			await settleMicrotasks();

			session.speechStarted("7");
			expect(playback.volumes).toEqual([0.3]);
			session.segment("7", speechSegment("ちょっと待った"));
			await settleMicrotasks();

			expect(classifier.classify).toHaveBeenCalledWith(
				{
					speaker: "ユウ",
					heard: "ちょっと待った",
					lunaSaying: "二文目。",
					answeringTo: "ハル",
					conversation: ["[12:00:00] ハル: ルナ、昔話をお願い"],
				},
				expect.any(AbortSignal),
			);
			expect(playback.stops()).toBe(1);
			await expect(playback.plays[1]?.done.promise).resolves.toBe(false);
			expect(call(front, 0).signal.aborted).toBe(true);
			expect(playback.volumes.at(-1)).toBe(1);
			expect(logger.entries).toContainEqual(
				expect.objectContaining({
					event: "voice.speech.interrupted",
					details: { userId: "7", played: ["一文目。"], cut: "二文目。", dropped: ["三文目。"] },
				}),
			);
			expect(call(front, 1).recordLines()).toEqual([
				"[12:00:00] ハル: ルナ、昔話をお願い",
				"[12:00:00] You: 一文目。 [cut off while saying: 二文目。] [did not get to say: 三文目。]",
				"[12:00:00] ユウ: ちょっと待った",
			]);

			call(front, 1).say("どうしたの？");
			call(front, 1).end();
			await commitTurn();
			expect(playback.plays.at(-1)?.text).toBe("どうしたの？");
		});

		it.each([
			["backchannel", "ユウ (while you were speaking, a backchannel): うんうん"],
			["not_to_luna", "ユウ (while you were speaking, not to you): うんうん"],
		] as const)("%s なら止めずに音量を戻し、会話記録にだけ残す", async (verdict, line) => {
			const context = setup();
			const { session, front, playback, classifier, speak, finishPlaying } = context;
			classifier.classify.mockResolvedValue(verdict);
			await speakingSecondSentence(context);

			session.speechStarted("7");
			session.segment("7", speechSegment("うんうん"));
			await settleMicrotasks();

			expect(playback.stops()).toBe(0);
			expect(playback.volumes).toEqual([0.3, 1]);
			expect(front.calls).toHaveLength(1);
			await finishPlaying();
			call(front, 0).end();
			await settleMicrotasks();
			await finishPlaying();

			await speak("42", "続きは？");
			expect(call(front, 1).recordLines()).toEqual([
				"[12:00:00] ハル: ルナ、昔話をお願い",
				`[12:00:00] ${line}`,
				"[12:00:00] You: 一文目。二文目。三文目。",
				"[12:00:00] ハル: 続きは？",
			]);
		});

		it("声を聞き取れなければ判定にかけず、何も残さずに音量を戻す", async () => {
			const context = setup();
			const { session, front, playback, classifier } = context;
			await speakingSecondSentence(context);

			session.speechStarted("7");
			session.segment("7", speechSegment(""));
			await settleMicrotasks();

			expect(classifier.classify).not.toHaveBeenCalled();
			expect(playback.stops()).toBe(0);
			expect(playback.volumes).toEqual([0.3, 1]);
			expect(front.calls).toHaveLength(1);
		});

		it("判定に失敗したら割り込みとみなして止める", async () => {
			const context = setup();
			const { session, playback, classifier, events } = context;
			classifier.classify.mockRejectedValue(new Error("timeout"));
			await speakingSecondSentence(context);

			session.speechStarted("7");
			session.segment("7", speechSegment("あのさ"));
			await settleMicrotasks();

			expect(playback.stops()).toBe(1);
			expect(events()).toEqual(
				expect.arrayContaining([
					"voice.interrupt.classification_failed",
					"voice.speech.interrupted",
				]),
			);
		});

		it("声が区切れる前の文字起こしで割り込みと決まったら、区切りを待たずに止める", async () => {
			const context = setup();
			const { session, front, playback, classifier } = context;
			await speakingSecondSentence(context);

			session.speechStarted("7");
			session.speechProgress("7", "ストップ");
			await settleMicrotasks();
			expect(playback.stops()).toBe(1);

			session.segment("7", speechSegment("ストップストップ、話を聞いて"));
			await settleMicrotasks();
			expect(classifier.classify).toHaveBeenCalledTimes(1);
			expect(call(front, 1).recordLines().at(-1)).toBe(
				"[12:00:00] ユウ: ストップストップ、話を聞いて",
			);
		});
	});

	describe("割り込んだ後も話し続けている声", () => {
		it("割り込みの判定を待つ間に次の声が始まったら、その続きが終わるまで確定しない", async () => {
			const context = setup();
			const { session, front, playback, commitTurn } = context;
			await speakingSecondSentence(context);
			session.speechStarted("42");

			session.segment("42", speechSegment("ちょっと待って、"));
			session.speechStarted("42");
			await settleMicrotasks();
			await commitTurn();
			call(front, 1).say("どうしたの？");
			await settleMicrotasks();
			expect(playback.plays).toHaveLength(2);

			session.segment("42", speechSegment("その話は聞いた"));
			await settleMicrotasks();
			expect(call(front, 2).recordLines().at(-1)).toBe(
				"[12:00:00] ハル: ちょっと待って、その話は聞いた",
			);
		});

		it("相づちの判定を待つ間に次の声が始まったら、その声も改めて判定する", async () => {
			const context = setup();
			const { session, playback, classifier } = context;
			await speakingSecondSentence(context);
			classifier.classify.mockResolvedValueOnce("backchannel");
			session.speechStarted("7");

			session.segment("7", speechSegment("うん"));
			session.speechStarted("7");
			await settleMicrotasks();
			expect(playback.stops()).toBe(0);
			session.segment("7", speechSegment("いや、違うって"));
			await settleMicrotasks();

			expect(classifier.classify).toHaveBeenCalledTimes(2);
			expect(playback.stops()).toBe(1);
		});
	});

	describe("返事を待つ間に別の人が話した声", () => {
		async function answeringHaru() {
			const context = setup();
			await context.speak("42", "ルナ、つなぎ方を教えて");
			await context.commitTurn();
			return context;
		}

		it("エージェント向けでなければ、先の人への返事をそのまま話す", async () => {
			const { session, front, playback, classifier } = await answeringHaru();
			classifier.classify.mockResolvedValue("not_to_luna");

			session.speechStarted("7");
			session.segment("7", speechSegment("いいね"));
			await settleMicrotasks();
			call(front, 0).say("設定を開いてね。");
			call(front, 0).end();
			await settleMicrotasks();

			expect(classifier.classify).toHaveBeenCalledWith(
				expect.objectContaining({ speaker: "ユウ", answeringTo: "ハル", lunaSaying: "" }),
				expect.any(AbortSignal),
			);
			expect(call(front, 0).signal.aborted).toBe(false);
			expect(front.calls).toHaveLength(1);
			expect(playback.plays.map((play) => play.text)).toEqual(["設定を開いてね。"]);
		});

		it("エージェントに話しかけていれば、先の返事をやめて聞く", async () => {
			const { session, front } = await answeringHaru();

			session.speechStarted("7");
			session.segment("7", speechSegment("ルナ、ちょっと待って"));
			await settleMicrotasks();

			expect(call(front, 0).signal.aborted).toBe(true);
			expect(call(front, 1).recordLines()).toEqual([
				"[12:00:00] ハル: ルナ、つなぎ方を教えて",
				"[12:00:00] ユウ: ルナ、ちょっと待って",
			]);
		});

		it("先に話し終えていた別の人には、今の返事を話し終えてから答える", async () => {
			const { session, front, playback, verdict, speak, commitTurn, finishPlaying } = setup();
			await speak("7", "今日は寒いね");
			verdict.finished = 1;
			await speak("42", "ルナ、つなぎ方を教えて");
			await vi.advanceTimersByTimeAsync(0);
			const answer = call(front, 1);
			await commitTurn();
			expect(answer.signal.aborted).toBe(false);
			expect(front.calls).toHaveLength(2);

			answer.say("設定を開いてね。");
			answer.end();
			await settleMicrotasks();
			await finishPlaying();

			expect(playback.plays.map((play) => play.text)).toEqual(["設定を開いてね。"]);
			expect(call(front, 2).prompt).toContain("ユウ just finished speaking.");
			expect(call(front, 2).recordLines()).toContain("[12:00:00] ユウ: 今日は寒いね");
			session.report("終わった");
			expect(front.calls).toHaveLength(3);
		});
	});

	describe("表に渡す会話記録", () => {
		it("直近10分の会話を件数によらず渡す", async () => {
			const { session, clock, front, speak, commitTurn } = setup();
			await speak("42", "古い話");
			call(front, 0).end();
			await commitTurn();
			clock.at = new Date(AT.getTime() + 60_000);
			for (let i = 1; i <= 50; i++) {
				await speak("42", `話${i}`);
				call(front, i).end();
				await commitTurn();
			}

			clock.at = new Date(AT.getTime() + 11 * 60_000);
			await speak("42", "続きは？");

			const lines = call(front, 51).recordLines();
			expect(lines).toHaveLength(51);
			expect(lines[0]).toBe("[12:01:00] ハル: 話1");
			expect(session.recentConversation).toHaveLength(30);
		});

		it("ひとことだけで終わった返事は表には渡さず、判定にだけ見せる", async () => {
			const { session, front, verdict, speak, commitTurn, finishPlaying } = setup();
			verdict.opener = "un";
			await speak("42", "明日は早起きするんだ");
			await commitTurn();
			call(front, 0).end();
			await settleMicrotasks();
			await finishPlaying();

			await speak("42", "六時");

			expect(call(front, 1).recordLines()).toEqual([
				"[12:00:00] ハル: 明日は早起きするんだ",
				"[12:00:00] ハル: 六時",
			]);
			expect(session.recentConversation).toContain("[12:00:00] You: うん。");
		});
	});

	describe("最初のひとこと", () => {
		it("返事の声がまだなければ先にひとことを出し、続けて返事を話して、両方を記録に残す", async () => {
			const { front, playback, verdict, speak, commitTurn, finishPlaying, logger } = setup();
			verdict.opener = "un";
			await speak("42", "明日は早起きするんだ");
			await commitTurn();
			expect(playback.plays.map((play) => play.text)).toEqual(["うん。"]);

			call(front, 0).say("[cheerful]何時に起きるの？");
			call(front, 0).end();
			await settleMicrotasks();
			await finishPlaying();
			expect(playback.plays.at(-1)?.text).toBe("[cheerful]何時に起きるの？");
			await finishPlaying();

			await speak("42", "六時");
			expect(call(front, 1).recordLines()).toContain("[12:00:00] You: うん。何時に起きるの？");
			expect(logger.entries).toContainEqual(
				expect.objectContaining({
					event: "voice.turn.latency",
					details: expect.objectContaining({
						speechEndToVoiceMs: expect.any(Number),
						speechEndToReplyMs: expect.any(Number),
					}),
				}),
			);
		});

		it("返事の声がもう用意できているか、表が黙ると決めていれば、ひとことを出さない", async () => {
			const ready = setup();
			ready.verdict.opener = "un";
			await ready.speak("42", "おはよう");
			call(ready.front, 0).say("おはよう。");
			call(ready.front, 0).end();
			await settleMicrotasks();
			await ready.commitTurn();
			expect(ready.playback.plays.map((play) => play.text)).toEqual(["おはよう。"]);

			const silent = setup();
			silent.verdict.opener = "un";
			await silent.speak("42", "独り言だけどね");
			call(silent.front, 0).end();
			await settleMicrotasks();
			await silent.commitTurn();
			expect(silent.playback.plays).toEqual([]);
		});

		it("ひとことの途中で話の続きが来たら、返事の言葉は扱いが決まるまで控え、割り込みでなければ続ける", async () => {
			const { session, front, playback, classifier, verdict, speak, commitTurn, finishPlaying } =
				setup();
			classifier.classify.mockResolvedValue("backchannel");
			verdict.opener = "un";
			await speak("42", "明日は早起きするんだ");
			await commitTurn();
			call(front, 0).say("何時に起きるの？");
			call(front, 0).end();
			await settleMicrotasks();

			session.speechStarted("42");
			await finishPlaying();
			expect(playback.plays).toHaveLength(1);
			session.segment("42", speechSegment("うん"));
			await settleMicrotasks();

			expect(playback.plays.at(-1)?.text).toBe("何時に起きるの？");
		});
	});

	describe("声が出る直前に始まった話", () => {
		it("続きなら、控えていた返事を出さずに作り直す", async () => {
			const { session, front, playback, speak, commitTurn } = setup();
			await speak("42", "明日は早起きするんだ");
			await commitTurn();

			session.speechStarted("42");
			call(front, 0).say("何時に起きるの？");
			call(front, 0).end();
			await settleMicrotasks();
			expect(playback.plays).toEqual([]);
			session.segment("42", speechSegment("釣りに行くから"));
			await settleMicrotasks();

			expect(call(front, 1).recordLines()).toEqual([
				"[12:00:00] ハル: 明日は早起きするんだ",
				"[12:00:00] You: [did not get to say: 何時に起きるの？]",
				"[12:00:00] ハル: 釣りに行くから",
			]);
			expect(playback.plays).toEqual([]);
		});

		it("文字にならない音だけだったら、控えていた返事を出す", async () => {
			const { session, front, playback, speak, commitTurn } = setup();
			await speak("42", "明日は早起きするんだ");
			await commitTurn();

			session.speechStarted("42");
			call(front, 0).say("何時に起きるの？");
			call(front, 0).end();
			await settleMicrotasks();
			session.segment("42", speechSegment(""));
			await settleMicrotasks();

			expect(playback.plays.map((play) => play.text)).toEqual(["何時に起きるの？"]);
		});
	});

	describe("裏の報告", () => {
		it("誰も話しておらず表も話していなければ、すぐ表に伝えさせる", async () => {
			const { session, front, playback } = setup();

			session.report("明日の東京は晴れ");
			await settleMicrotasks();

			const told = call(front, 0);
			expect(told.recordLines()).toEqual(["[12:00:00] Backstage report: 明日の東京は晴れ"]);
			expect(told.prompt).toMatch(/A new backstage report arrived and nobody is talking\./u);
			told.say("明日は晴れだって。");
			told.end();
			await settleMicrotasks();
			expect(playback.plays.map((play) => play.text)).toEqual(["明日は晴れだって。"]);
		});

		it("人が話している間は伝えず、続きがないと分かってから伝える", async () => {
			const { session, front } = setup();
			session.speechStarted("42");

			session.report("明日の東京は晴れ");
			await settleMicrotasks();
			expect(front.calls).toEqual([]);

			session.segment("42", speechSegment(""));
			await settleMicrotasks();
			expect(call(front, 0).prompt).toContain("A new backstage report arrived");
		});

		it("声に出す前に人が話し始めて報告を捨てたら、その人に答えてから改めて伝える", async () => {
			const { session, front, playback, speak, commitTurn } = setup();
			session.report("明日の東京は晴れ");
			await settleMicrotasks();

			await speak("42", "ルナ、こんにちは");
			expect(call(front, 0).signal.aborted).toBe(true);
			call(front, 1).end();
			await commitTurn();

			expect(playback.plays).toEqual([]);
			expect(call(front, 2).prompt).toContain("A new backstage report arrived");
		});

		it("一文でも声に出した報告は、途中で止められても繰り返さない", async () => {
			const { session, front, speak, commitTurn, finishPlaying } = setup();
			session.report("明日の東京は晴れ");
			await settleMicrotasks();
			call(front, 0).say("明日は晴れだって。傘はいらないよ。");
			await settleMicrotasks();
			await finishPlaying();

			await speak("42", "そっか、ありがとう");
			call(front, 1).end();
			await commitTurn();

			expect(front.calls).toHaveLength(2);
		});

		it("表が話している間に届いた報告は、話し終えてから伝える", async () => {
			const { session, front, speak, commitTurn, finishPlaying } = setup();
			await speak("42", "ルナ、こんにちは");
			call(front, 0).say("こんにちは。");
			call(front, 0).end();
			await commitTurn();

			session.report("頼まれた件が終わった");
			await settleMicrotasks();
			expect(front.calls).toHaveLength(1);

			await finishPlaying();
			expect(call(front, 1).prompt).toContain("A new backstage report arrived");
			expect(call(front, 1).recordLines()).toContain(
				"[12:00:00] Backstage report: 頼まれた件が終わった",
			);
		});
	});

	describe("閉じる", () => {
		it("読み上げと表の要求を止め、裏へまだ渡していない会話記録を返す", async () => {
			const { session, front, playback, speak, commitTurn } = setup();
			await speak("42", "ルナ、こんにちは");
			call(front, 0).say("こんにちは。今日は");
			await commitTurn();

			const transcript = await session.close();

			expect(transcript).toEqual([
				heard("42", "ルナ、こんにちは"),
				{
					kind: "said",
					at: AT,
					played: [],
					cut: "こんにちは。",
					dropped: [],
					openerOnly: false,
				},
			]);
			expect(call(front, 0).signal.aborted).toBe(true);
			expect(front.closed()).toBe(true);
			expect(playback.stops()).toBe(1);
			expect(playback.volumes.at(-1)).toBe(1);
		});

		it("人の声もエージェントの声もなければ、会話記録を返さない", async () => {
			const { session, front } = setup();
			session.report("明日の東京は晴れ");
			await settleMicrotasks();
			call(front, 0).end();
			await settleMicrotasks();

			await expect(session.close()).resolves.toEqual([]);
		});

		it("閉じた後の声は聞き取らず、報告も伝えない", async () => {
			const { session, front } = setup();
			await session.close();

			session.speechStarted("42");
			session.segment("42", speechSegment("ルナ？"));
			session.report("明日の東京は晴れ");
			await vi.advanceTimersByTimeAsync(TURN_WAIT_MS);

			expect(front.calls).toEqual([]);
		});
	});
});
