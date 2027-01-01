import { describe, expect, it, vi } from "vitest";

import { settleMicrotasks } from "../../../shared/testing/settle-microtasks";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { InterruptQuestion, InterruptVerdict } from "../ports/interrupt-classifier-port";
import { speechSegment } from "../testing/fake-voice";
import { InterruptJudge } from "./interrupt-judge";
import type { InterruptScene } from "./interrupt-judge";

const scene = (lunaSaying: string): InterruptScene => ({
	lunaSaying,
	answeringTo: "ハル",
	conversation: ["[09:05:03] ハル: 天気は？"],
});

function setup() {
	const logger = createRecordingLogger();
	const classify =
		vi.fn<(question: InterruptQuestion, signal: AbortSignal) => Promise<InterruptVerdict>>();
	const interruptions: string[] = [];
	const judge = new InterruptJudge(
		{
			classifier: { classify },
			speakerName: async (userId) => `話者${userId}`,
			logger,
			now: () => Date.now(),
		},
		{ onInterruption: (userId) => interruptions.push(userId) },
	);
	return { judge, classify, logger, interruptions };
}

describe("InterruptJudge", () => {
	it("区切れた声の文字起こしが空なら雑音として扱い、判定にかけない", async () => {
		const { judge, classify, interruptions } = setup();

		judge.start("1", scene("今日は晴れです。"));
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

			judge.start("1", scene("今日は晴れです。"));
			const hearing = await judge.end("1", speechSegment("うんうん"));

			expect(hearing).toEqual({ kind: "aside", aside: verdict, text: "うんうん" });
			expect(classify).toHaveBeenCalledWith(
				{ ...scene("今日は晴れです。"), speaker: "話者1", heard: "うんうん" },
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

		judge.start("1", scene("今日は晴れです。"));

		await expect(judge.end("1", speechSegment("ちょっと待って"))).resolves.toEqual({
			kind: "interruption",
		});
		expect(interruptions).toEqual(["1"]);
		expect(judge.isJudging("1")).toBe(false);
	});

	it("判定に失敗したら、ログに残して割り込みとして扱う", async () => {
		const { judge, classify, interruptions, logger } = setup();
		classify.mockRejectedValueOnce(new Error("timeout"));

		judge.start("1", scene("今日は晴れです。"));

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

		judge.start("1", scene("一文目。"));
		judge.start("1", scene("二文目。"));
		await judge.end("1", speechSegment("うん"));

		expect(classify).toHaveBeenCalledWith(
			{ ...scene("一文目。"), speaker: "話者1", heard: "うん" },
			expect.any(AbortSignal),
		);
	});

	it("声が続いている間も途中の文字起こしで判定し、割り込みならその場で止めて、以後は判定しない", async () => {
		const { judge, classify, interruptions } = setup();
		classify.mockResolvedValueOnce("interruption");

		judge.start("1", scene("今日は晴れです。"));
		judge.progress("1", "違う");
		await settleMicrotasks();
		judge.progress("1", "違う違う");

		expect(classify).toHaveBeenCalledExactlyOnceWith(
			{ ...scene("今日は晴れです。"), speaker: "話者1", heard: "違う" },
			expect.any(AbortSignal),
		);
		expect(interruptions).toEqual(["1"]);
		await expect(judge.end("1", speechSegment("違う違う"))).resolves.toEqual({
			kind: "interruption",
		});
		expect(interruptions).toEqual(["1"]);
	});

	it("判定している間に届いた途中の文字起こしは、終わってから最新のものだけを判定する", async () => {
		const { judge, classify, interruptions } = setup();
		const first = Promise.withResolvers<InterruptVerdict>();
		classify.mockReturnValueOnce(first.promise).mockResolvedValueOnce("interruption");

		judge.start("1", scene("今日は晴れです。"));
		judge.progress("1", "う");
		judge.progress("1", "うん");
		judge.progress("1", "うん、待って");
		await settleMicrotasks();
		expect(classify).toHaveBeenCalledTimes(1);
		first.resolve("backchannel");
		await settleMicrotasks();

		expect(classify.mock.calls.map(([question]) => question.heard)).toEqual(["う", "うん、待って"]);
		expect(interruptions).toEqual(["1"]);
	});

	it("判定を始めていない話者の途中の文字起こしは使わない", async () => {
		const { judge, classify } = setup();

		judge.progress("1", "ねえ");
		await settleMicrotasks();

		expect(classify).not.toHaveBeenCalled();
	});

	it("区切れる前の判定が相づちなら止めず、区切れた声で改めて判定する", async () => {
		const { judge, classify, interruptions } = setup();
		classify.mockResolvedValueOnce("backchannel").mockResolvedValueOnce("interruption");

		judge.start("1", scene("今日は晴れです。"));
		judge.progress("1", "うん");
		await settleMicrotasks();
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

		judge.start("1", scene("今日は晴れです。"));
		judge.progress("1", "うん");
		await settleMicrotasks();
		const hearing = await judge.end("1", speechSegment("うん"));
		earlyVerdict.resolve("interruption");
		await settleMicrotasks();

		expect(hearing).toEqual({ kind: "aside", aside: "backchannel", text: "うん" });
		expect(earlySignal?.aborted).toBe(true);
		expect(interruptions).toEqual([]);
	});

	it("区切れた声の判定中に区切れる前の判定が割り込みと決まれば、割り込みを返す", async () => {
		const { judge, classify, interruptions } = setup();
		const earlyVerdict = Promise.withResolvers<InterruptVerdict>();
		classify.mockReturnValueOnce(earlyVerdict.promise).mockResolvedValueOnce("backchannel");

		judge.start("1", scene("今日は晴れです。"));
		judge.progress("1", "うん");
		await settleMicrotasks();
		const ending = judge.end("1", speechSegment("ちょっと待って"));
		earlyVerdict.resolve("interruption");

		await expect(ending).resolves.toEqual({ kind: "interruption" });
		expect(interruptions).toEqual(["1"]);
	});

	it("cancelAll で区切れる前の判定を取りやめ、進行中の判定を中断して割り込みにしない", async () => {
		const { judge, classify, interruptions } = setup();
		const signals: AbortSignal[] = [];
		const verdict = Promise.withResolvers<InterruptVerdict>();
		classify.mockImplementation((_, signal) => {
			signals.push(signal);
			return verdict.promise;
		});

		judge.start("1", scene("今日は晴れです。"));
		judge.start("2", scene("今日は晴れです。"));
		judge.progress("1", "ちょっと");
		judge.progress("2", "ちょっと");
		judge.cancelAll();
		verdict.resolve("interruption");
		await settleMicrotasks();

		expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
		expect(interruptions).toEqual([]);
		expect(judge.judging).toBe(false);
		await expect(judge.end("1", speechSegment("ちょっと"))).resolves.toEqual({ kind: "noise" });
	});
});
