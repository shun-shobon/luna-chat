import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { InterruptQuestion, InterruptVerdict } from "../ports/interrupt-classifier-port";
import { speechSegment } from "../testing/fake-voice";
import { InterruptJudge } from "./interrupt-judge";

const EARLY_CHECK_MS = 1000;

function setup() {
	const logger = createRecordingLogger();
	const classify =
		vi.fn<(question: InterruptQuestion, signal: AbortSignal) => Promise<InterruptVerdict>>();
	const ongoingSpeech = vi.fn<(userId: string) => string>(() => "ちょっと");
	const interruptions: string[] = [];
	const judge = new InterruptJudge(
		{
			classifier: { classify },
			ongoingSpeech,
			logger,
			now: () => Date.now(),
			earlyCheckMs: EARLY_CHECK_MS,
		},
		{ onInterruption: (userId) => interruptions.push(userId) },
	);
	return { judge, classify, ongoingSpeech, logger, interruptions };
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("InterruptJudge", () => {
	it("区切れた声の文字起こしが空なら雑音として扱い、判定にかけない", async () => {
		const { judge, classify, interruptions } = setup();

		judge.start("1", "今日は晴れです。");
		const hearing = await judge.end("1", speechSegment(""));

		expect(hearing).toEqual({ kind: "noise" });
		expect(classify).not.toHaveBeenCalled();
		expect(interruptions).toEqual([]);
		expect(judge.judging).toBe(false);
	});

	it.each(["backchannel", "not_to_luna"] as const)(
		"%s と判定された声は止まらずに、認識した文字と扱いを返す",
		async (verdict) => {
			const { judge, classify, interruptions, logger } = setup();
			classify.mockResolvedValueOnce(verdict);

			judge.start("1", "今日は晴れです。");
			const hearing = await judge.end("1", speechSegment("うんうん"));

			expect(hearing).toEqual({ kind: "aside", aside: verdict, text: "うんうん" });
			expect(classify).toHaveBeenCalledWith(
				{ heard: "うんうん", lunaSaying: "今日は晴れです。" },
				expect.any(AbortSignal),
			);
			expect(interruptions).toEqual([]);
			expect(logger.entries).toContainEqual(
				expect.objectContaining({
					event: "voice.interrupt.judged",
					details: expect.objectContaining({ userId: "1", stage: "final", verdict }),
				}),
			);
		},
	);

	it("割り込みと判定されたら onInterruption を1度呼び、割り込みを返す", async () => {
		const { judge, classify, interruptions } = setup();
		classify.mockResolvedValueOnce("interruption");

		judge.start("1", "今日は晴れです。");

		await expect(judge.end("1", speechSegment("ちょっと待って"))).resolves.toEqual({
			kind: "interruption",
		});
		expect(interruptions).toEqual(["1"]);
		expect(judge.isJudging("1")).toBe(false);
	});

	it("判定に失敗したら、ログに残して割り込みとして扱う", async () => {
		const { judge, classify, interruptions, logger } = setup();
		classify.mockRejectedValueOnce(new Error("timeout"));

		judge.start("1", "今日は晴れです。");

		await expect(judge.end("1", speechSegment("ねえ"))).resolves.toEqual({ kind: "interruption" });
		expect(interruptions).toEqual(["1"]);
		expect(logger.entries).toContainEqual(
			expect.objectContaining({ level: "error", event: "voice.interrupt.classification_failed" }),
		);
	});

	it("判定を始めていない話者の声は雑音として扱う", async () => {
		const { judge } = setup();

		await expect(judge.end("1", speechSegment("ねえ"))).resolves.toEqual({ kind: "noise" });
	});

	it("判定中の話者の start は無視し、最初に読み上げていた文で判定する", async () => {
		const { judge, classify } = setup();
		classify.mockResolvedValueOnce("backchannel");

		judge.start("1", "一文目。");
		judge.start("1", "二文目。");
		await judge.end("1", speechSegment("うん"));

		expect(classify).toHaveBeenCalledWith(
			{ heard: "うん", lunaSaying: "一文目。" },
			expect.any(AbortSignal),
		);
	});

	it("earlyCheckMs 続いた声はその時点までの文字起こしで判定し、割り込みならその場で止める", async () => {
		const { judge, classify, ongoingSpeech, interruptions } = setup();
		classify.mockResolvedValueOnce("interruption");

		judge.start("1", "今日は晴れです。");
		await vi.advanceTimersByTimeAsync(EARLY_CHECK_MS - 1);
		expect(ongoingSpeech).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);

		expect(ongoingSpeech).toHaveBeenCalledWith("1");
		expect(interruptions).toEqual(["1"]);
		await expect(judge.end("1", speechSegment("ちょっと待って"))).resolves.toEqual({
			kind: "interruption",
		});
		expect(interruptions).toEqual(["1"]);
	});

	it("文字起こしがまだなければ、区切れる前の判定はしない", async () => {
		const { judge, classify, ongoingSpeech } = setup();
		ongoingSpeech.mockReturnValue("");

		judge.start("1", "今日は晴れです。");
		await vi.advanceTimersByTimeAsync(EARLY_CHECK_MS * 5);

		expect(classify).not.toHaveBeenCalled();
	});

	it("区切れる前の判定が相づちなら止めず、区切れた声で改めて判定する", async () => {
		const { judge, classify, interruptions } = setup();
		classify.mockResolvedValueOnce("backchannel").mockResolvedValueOnce("interruption");

		judge.start("1", "今日は晴れです。");
		await vi.advanceTimersByTimeAsync(EARLY_CHECK_MS);
		expect(interruptions).toEqual([]);

		await expect(judge.end("1", speechSegment("うん、ちょっと待って"))).resolves.toEqual({
			kind: "interruption",
		});
		expect(interruptions).toEqual(["1"]);
	});

	it("区切れた後に返った区切れる前の判定は、決まった扱いを覆さない", async () => {
		const { judge, classify, interruptions } = setup();
		const earlyVerdict = Promise.withResolvers<InterruptVerdict>();
		let earlySignal: AbortSignal | undefined;
		classify
			.mockImplementationOnce((_, signal) => {
				earlySignal = signal;
				return earlyVerdict.promise;
			})
			.mockResolvedValueOnce("backchannel");

		judge.start("1", "今日は晴れです。");
		await vi.advanceTimersByTimeAsync(EARLY_CHECK_MS);
		const hearing = await judge.end("1", speechSegment("うん"));
		earlyVerdict.resolve("interruption");
		await vi.advanceTimersByTimeAsync(0);

		expect(hearing).toEqual({ kind: "aside", aside: "backchannel", text: "うん" });
		expect(earlySignal?.aborted).toBe(true);
		expect(interruptions).toEqual([]);
	});

	it("区切れた声の判定中に区切れる前の判定が割り込みと決まれば、割り込みを返す", async () => {
		const { judge, classify, interruptions } = setup();
		const earlyVerdict = Promise.withResolvers<InterruptVerdict>();
		classify.mockReturnValueOnce(earlyVerdict.promise).mockResolvedValueOnce("backchannel");

		judge.start("1", "今日は晴れです。");
		await vi.advanceTimersByTimeAsync(EARLY_CHECK_MS);
		const ending = judge.end("1", speechSegment("ちょっと待って"));
		earlyVerdict.resolve("interruption");

		await expect(ending).resolves.toEqual({ kind: "interruption" });
		expect(interruptions).toEqual(["1"]);
	});

	it("cancelAll で区切れる前の判定を取りやめ、進行中の判定を中断して割り込みにしない", async () => {
		const { judge, classify, ongoingSpeech, interruptions } = setup();
		const signals: AbortSignal[] = [];
		const verdict = Promise.withResolvers<InterruptVerdict>();
		classify.mockImplementation((_, signal) => {
			signals.push(signal);
			return verdict.promise;
		});

		judge.start("1", "今日は晴れです。");
		judge.start("2", "今日は晴れです。");
		await vi.advanceTimersByTimeAsync(EARLY_CHECK_MS - 500);
		judge.start("3", "今日は晴れです。");
		await vi.advanceTimersByTimeAsync(500);
		judge.cancelAll();
		verdict.resolve("interruption");
		await vi.advanceTimersByTimeAsync(EARLY_CHECK_MS);

		expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
		expect(ongoingSpeech.mock.calls).toEqual([["1"], ["2"]]);
		expect(interruptions).toEqual([]);
		expect(judge.judging).toBe(false);
		await expect(judge.end("1", speechSegment("ちょっと"))).resolves.toEqual({ kind: "noise" });
	});
});
