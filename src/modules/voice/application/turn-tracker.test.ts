import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { Opener } from "../domain/opener";
import type { TurnClassifierPort, TurnVerdict } from "../ports/turn-classifier-port";
import { speechSegment } from "../testing/fake-voice";
import type { Turn } from "./turn-tracker";
import { TurnTracker } from "./turn-tracker";

const TURN_WAIT_MS = 500;
const UNFINISHED_TURN_WAIT_MS = 3000;
const SILENCE_MS = 800;

const SCENE = { conversation: ["[09:05:03] You: どこに着いた？"], peopleInCall: 2 };

const LIKELY: TurnVerdict = { finished: 0.7, opener: "un" };
const PARTWAY: TurnVerdict = { finished: 0.2, opener: null };

function setup() {
	const logger = createRecordingLogger();
	const clock = { now: 10_000 };
	const judgeTurn = vi.fn<TurnClassifierPort["judgeTurn"]>(async () => LIKELY);
	const openers: Array<Opener | null> = [];
	const speakerName = vi.fn(async (userId: string) => `話者${userId}`);
	const drafts: Turn[] = [];
	const commits: Turn[] = [];
	const discards: string[] = [];
	const tracker = new TurnTracker(
		{
			classifier: { judgeTurn },
			scene: () => SCENE,
			speakerName,
			logger,
			now: () => clock.now,
			silenceMs: SILENCE_MS,
			turnWaitMs: TURN_WAIT_MS,
			unfinishedTurnWaitMs: UNFINISHED_TURN_WAIT_MS,
		},
		{
			onDraft: (turn) => drafts.push(turn),
			onCommit: (turn, opener) => {
				commits.push(turn);
				openers.push(opener);
			},
			onDiscard: (userId) => discards.push(userId),
		},
	);
	return {
		tracker,
		judgeTurn,
		speakerName,
		logger,
		clock,
		drafts,
		commits,
		openers,
		discards,
	};
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("TurnTracker", () => {
	it("区切りを認識すると下書きを渡し、turnWaitMs の間続きがなければ同じターンを確定する", async () => {
		const { tracker, logger, drafts, commits } = setup();

		await tracker.segment("1", speechSegment("こんにちは。"));

		const expected: Turn = {
			userId: "1",
			speaker: "話者1",
			text: "こんにちは。",
			version: 1,
			speechEndedAt: 10_000 - 40 - SILENCE_MS,
			sttMs: 40,
		};
		expect(drafts).toEqual([expected]);
		expect(tracker.idle).toBe(false);
		await vi.advanceTimersByTimeAsync(TURN_WAIT_MS - 1);
		expect(commits).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(commits).toEqual([expected]);
		expect(tracker.idle).toBe(true);
		expect(logger.entries).toContainEqual(
			expect.objectContaining({
				event: "voice.segment.transcribed",
				details: { userId: "1", durationSec: 0.5, sttMs: 40, behindMs: 300, chars: 6 },
			}),
		);
	});

	it("言い終えたのが確かなら turnWaitMs を待たずに確定し、最初のひとことを添える", async () => {
		const { tracker, judgeTurn, openers, logger, commits } = setup();
		judgeTurn.mockResolvedValueOnce({ finished: 0.95, opener: "hee" });

		await tracker.segment("1", speechSegment("猫を飼い始めたんだ。"));
		await vi.advanceTimersByTimeAsync(0);

		expect(commits).toMatchObject([{ text: "猫を飼い始めたんだ。" }]);
		expect(openers).toEqual(["hee"]);
		expect(tracker.idle).toBe(true);
		expect(logger.entries).toContainEqual(
			expect.objectContaining({
				event: "voice.turn.judged",
				details: { userId: "1", finished: 0.95, opener: "hee", classifyMs: 0 },
			}),
		);
	});

	it("確かでなければ turnWaitMs まで待ってから、判定のひとことを添えて確定する", async () => {
		const { tracker, openers, commits } = setup();

		await tracker.segment("1", speechSegment("いい感じかな。"));
		await vi.advanceTimersByTimeAsync(TURN_WAIT_MS - 1);
		expect(commits).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);

		expect(commits).toHaveLength(1);
		expect(openers).toEqual(["un"]);
	});

	it("途中と判定されたら unfinishedTurnWaitMs まで確定を待つ", async () => {
		const { tracker, judgeTurn, commits } = setup();
		judgeTurn.mockResolvedValueOnce(PARTWAY);

		await tracker.segment("1", speechSegment("駅に着いたんだけど。"));
		await vi.advanceTimersByTimeAsync(UNFINISHED_TURN_WAIT_MS - 1);
		expect(commits).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);

		expect(commits).toMatchObject([{ text: "駅に着いたんだけど。" }]);
		expect(judgeTurn).toHaveBeenCalledExactlyOnceWith(
			{ speaker: "話者1", heard: "駅に着いたんだけど。", ...SCENE },
			expect.any(AbortSignal),
		);
	});

	it("判定にかかった時間は、途中と判定された時の待ちに含める", async () => {
		const { tracker, judgeTurn, clock, commits } = setup();
		const verdict = Promise.withResolvers<TurnVerdict>();
		judgeTurn.mockReturnValueOnce(verdict.promise);

		await tracker.segment("1", speechSegment("駅に着いたら。"));
		await vi.advanceTimersByTimeAsync(200);
		clock.now += 200;
		verdict.resolve(PARTWAY);
		await vi.advanceTimersByTimeAsync(UNFINISHED_TURN_WAIT_MS - 200 - 1);
		expect(commits).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);

		expect(commits).toHaveLength(1);
	});

	it("turnWaitMs のうちに判定が返らなければ確定し、遅れた結果は使わない", async () => {
		const { tracker, judgeTurn, openers, logger, commits } = setup();
		const verdict = Promise.withResolvers<TurnVerdict>();
		judgeTurn.mockReturnValueOnce(verdict.promise);

		await tracker.segment("1", speechSegment("駅に着いたら。"));
		await vi.advanceTimersByTimeAsync(TURN_WAIT_MS);
		expect(commits).toHaveLength(1);
		verdict.resolve(PARTWAY);
		await vi.advanceTimersByTimeAsync(UNFINISHED_TURN_WAIT_MS);

		expect(commits).toHaveLength(1);
		expect(openers).toEqual([null]);
		expect(judgeTurn.mock.calls[0]?.[1].aborted).toBe(true);
		expect(logger.entries.map((entry) => entry.event)).toEqual([
			"voice.segment.transcribed",
			"voice.turn.judgement_late",
		]);
	});

	it("判定に失敗したらログに残し、turnWaitMs で確定する", async () => {
		const { tracker, judgeTurn, logger, commits } = setup();
		judgeTurn.mockRejectedValueOnce(new Error("decisions down"));

		await tracker.segment("1", speechSegment("駅に着いたら。"));
		await vi.advanceTimersByTimeAsync(TURN_WAIT_MS);

		expect(commits).toHaveLength(1);
		expect(logger.entries.map((entry) => entry.event)).toEqual([
			"voice.segment.transcribed",
			"voice.turn.classification_failed",
		]);
	});

	it("判定を待つ間に話し始めたら、途中という判定が返っても確定待ちを始めない", async () => {
		const { tracker, judgeTurn, commits } = setup();
		const verdict = Promise.withResolvers<TurnVerdict>();
		judgeTurn.mockReturnValueOnce(verdict.promise);

		await tracker.segment("1", speechSegment("あの。"));
		tracker.speechStarted("1");
		verdict.resolve(PARTWAY);
		await vi.advanceTimersByTimeAsync(UNFINISHED_TURN_WAIT_MS * 10);

		expect(commits).toEqual([]);
		expect(tracker.idle).toBe(false);
	});

	it("確定前に続きの区切りが来たら文字をつなぎ、版を上げて待ち直す", async () => {
		const { tracker, clock, drafts, commits } = setup();

		await tracker.segment("1", speechSegment("駅に"));
		await vi.advanceTimersByTimeAsync(300);
		clock.now = 20_000;
		await tracker.segment("1", speechSegment("着いた。"));

		expect(drafts).toMatchObject([
			{ text: "駅に", version: 1 },
			{ text: "駅に着いた。", version: 2, speechEndedAt: 20_000 - 40 - SILENCE_MS },
		]);
		await vi.advanceTimersByTimeAsync(TURN_WAIT_MS - 1);
		expect(commits).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(commits).toMatchObject([{ text: "駅に着いた。", version: 2 }]);
	});

	it("話し始めたら確定待ちを止め、次の区切りまで確定しない", async () => {
		const { tracker, commits } = setup();

		await tracker.segment("1", speechSegment("あの"));
		tracker.speechStarted("1");
		await vi.advanceTimersByTimeAsync(UNFINISHED_TURN_WAIT_MS * 10);

		expect(commits).toEqual([]);
		expect(tracker.idle).toBe(false);
		await tracker.segment("1", speechSegment("明日。"));
		await vi.advanceTimersByTimeAsync(TURN_WAIT_MS);
		expect(commits).toMatchObject([{ text: "あの明日。", version: 2 }]);
	});

	it("話者名を待つ間に話し始めたら、名前が届いても確定待ちを始めない", async () => {
		const { tracker, speakerName, drafts, commits } = setup();
		const name = Promise.withResolvers<string>();
		speakerName.mockReturnValueOnce(name.promise);

		const segment = tracker.segment("1", speechSegment("はい。"));
		tracker.speechStarted("1");
		name.resolve("ハル");
		await segment;
		await vi.advanceTimersByTimeAsync(UNFINISHED_TURN_WAIT_MS * 10);

		expect(drafts).toMatchObject([{ text: "はい。" }]);
		expect(commits).toEqual([]);
	});

	it("待っている話者がいなければ speechStarted は何もしない", async () => {
		const { tracker } = setup();

		tracker.speechStarted("1");

		expect(tracker.idle).toBe(true);
	});

	it("空の文字起こしだけの話者はターンを確定せず onDiscard を呼ぶ", async () => {
		const { tracker, drafts, commits, discards } = setup();

		await tracker.segment("1", speechSegment(""));
		await vi.advanceTimersByTimeAsync(UNFINISHED_TURN_WAIT_MS);

		expect(drafts).toEqual([]);
		expect(commits).toEqual([]);
		expect(discards).toEqual(["1"]);
		expect(tracker.idle).toBe(true);
	});

	it("下書きの後の空の文字起こしはターンに何も足さず、前の内容を確定する", async () => {
		const { tracker, drafts, commits, discards } = setup();

		await tracker.segment("1", speechSegment("はい。"));
		await tracker.segment("1", speechSegment(""));
		await vi.advanceTimersByTimeAsync(TURN_WAIT_MS);

		expect(drafts).toHaveLength(1);
		expect(commits).toMatchObject([{ text: "はい。", version: 1 }]);
		expect(discards).toEqual([]);
	});

	it("話者名を待つ間に次の区切りが届いたら、つないだ発話だけを使う", async () => {
		const { tracker, speakerName, drafts, commits } = setup();
		const first = Promise.withResolvers<string>();
		speakerName.mockReturnValueOnce(first.promise);

		const firstSegment = tracker.segment("1", speechSegment("駅に"));
		await tracker.segment("1", speechSegment("着いた。"));
		first.resolve("ハル");
		await firstSegment;
		await vi.advanceTimersByTimeAsync(TURN_WAIT_MS);

		expect(drafts).toMatchObject([{ text: "駅に着いた。", version: 2 }]);
		expect(commits).toMatchObject([{ text: "駅に着いた。", version: 2 }]);
	});

	it("話者名を待つ間に空の区切りが届いても、前の区切りを失わない", async () => {
		const { tracker, speakerName, commits, discards } = setup();
		const name = Promise.withResolvers<string>();
		speakerName.mockReturnValueOnce(name.promise);

		const segment = tracker.segment("1", speechSegment("はい。"));
		await tracker.segment("1", speechSegment(""));
		name.resolve("ハル");
		await segment;
		await vi.advanceTimersByTimeAsync(TURN_WAIT_MS);

		expect(commits).toMatchObject([{ text: "はい。" }]);
		expect(discards).toEqual([]);
	});

	it("話者ごとに別々に待ち、ほかの話者の区切りでは確定待ちを延ばさない", async () => {
		const { tracker, commits } = setup();

		await tracker.segment("1", speechSegment("一。"));
		await vi.advanceTimersByTimeAsync(300);
		await tracker.segment("2", speechSegment("二。"));
		await vi.advanceTimersByTimeAsync(200);

		expect(commits).toMatchObject([{ userId: "1", speaker: "話者1", text: "一。" }]);
		await vi.advanceTimersByTimeAsync(300);
		expect(commits).toMatchObject([{ userId: "1" }, { userId: "2", speaker: "話者2" }]);
	});

	it("dispose で確定待ちを捨て、話者名を待っていた区切りも使わない", async () => {
		const { tracker, speakerName, drafts, commits } = setup();
		await tracker.segment("1", speechSegment("一。"));
		const name = Promise.withResolvers<string>();
		speakerName.mockReturnValueOnce(name.promise);
		const pending = tracker.segment("2", speechSegment("二。"));

		tracker.dispose();
		name.resolve("ユウ");
		await pending;
		await vi.advanceTimersByTimeAsync(UNFINISHED_TURN_WAIT_MS);

		expect(drafts).toMatchObject([{ text: "一。" }]);
		expect(commits).toEqual([]);
		expect(tracker.idle).toBe(true);
	});
});
