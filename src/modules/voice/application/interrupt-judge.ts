import type { LoggerPort } from "../../observability/ports/logger-port";
import type { AsideKind } from "../domain/voice-record";
import type { InterruptClassifierPort } from "../ports/interrupt-classifier-port";
import type { SpeechSegment } from "../ports/voice-gateway-port";

// 読み上げ中に聞こえた1回分の声をどう扱うか。
export type Hearing =
	| Readonly<{ kind: "noise" }>
	| Readonly<{ kind: "aside"; aside: AsideKind; text: string }>
	| Readonly<{ kind: "interruption" }>;

type InterruptJudgeDependencies = Readonly<{
	classifier: InterruptClassifierPort;
	logger: LoggerPort;
	now(): number;
}>;

type JudgeHandlers = Readonly<{
	// 割り込みと決まった。1回の声につき1度だけ呼ぶ。
	onInterruption(userId: string): void;
}>;

type Open = {
	readonly lunaSaying: string;
	readonly startedAt: number;
	readonly controller: AbortController;
	// 区切れる前の途中の文字起こしのうち、まだ判定していないもの。
	unchecked: string;
	checking: boolean;
	interrupted: boolean;
};

// 再生中に聞こえた声を話者ごとに追い、相づちや雑音では止まらず、割り込みのときだけ止める。
export class InterruptJudge {
	readonly #open = new Map<string, Open>();

	constructor(
		private readonly dependencies: InterruptJudgeDependencies,
		private readonly handlers: JudgeHandlers,
	) {}

	get judging(): boolean {
		return this.#open.size > 0;
	}

	isJudging(userId: string): boolean {
		return this.#open.has(userId);
	}

	start(userId: string, lunaSaying: string): void {
		if (this.#open.has(userId)) return;
		const open: Open = {
			lunaSaying,
			startedAt: this.dependencies.now(),
			controller: new AbortController(),
			unchecked: "",
			checking: false,
			interrupted: false,
		};
		this.#open.set(userId, open);
	}

	// 声が続いている間の、ここまでの文字起こし。区切れるのを待たずに、割り込みならすぐ止める。
	progress(userId: string, text: string): void {
		const open = this.#open.get(userId);
		if (open === undefined || open.interrupted) return;
		open.unchecked = text;
		if (!open.checking) void this.#checkProgress(userId, open);
	}

	// 声が区切れた。この声の扱いを決めて返す。
	async end(userId: string, segment: SpeechSegment): Promise<Hearing> {
		const open = this.#open.get(userId);
		if (open === undefined) return { kind: "noise" };
		try {
			if (open.interrupted) return { kind: "interruption" };
			const hearing = await this.#check(userId, open, segment.text, "final");
			return isSettled(open) ? { kind: "interruption" } : hearing;
		} finally {
			// 区切れる前の判定がまだ返っていなければ、決まった扱いを後から覆させない。
			open.controller.abort();
			if (this.#open.get(userId) === open) this.#open.delete(userId);
		}
	}

	cancelAll(): void {
		for (const open of this.#open.values()) {
			open.controller.abort();
		}
		this.#open.clear();
	}

	// 判定している間に届いた続きは、終わってから最新のものだけを判定する。
	async #checkProgress(userId: string, open: Open): Promise<void> {
		open.checking = true;
		while (open.unchecked !== "" && !isSettled(open) && !isAborted(open)) {
			const text = open.unchecked;
			open.unchecked = "";
			await this.#check(userId, open, text, "early");
		}
		open.checking = false;
	}

	async #check(
		userId: string,
		open: Open,
		text: string,
		stage: "early" | "final",
	): Promise<Hearing> {
		const logger = this.dependencies.logger;
		if (text === "") {
			logger.info("voice.interrupt.judged", { userId, stage, verdict: "noise" });
			return { kind: "noise" };
		}
		const classifiedAt = this.dependencies.now();
		let verdict: "interruption" | AsideKind;
		try {
			verdict = await this.dependencies.classifier.classify(
				{ heard: text, lunaSaying: open.lunaSaying },
				open.controller.signal,
			);
		} catch (error: unknown) {
			if (isAborted(open)) return { kind: "interruption" };
			logger.error("voice.interrupt.classification_failed", { userId, stage, error });
			verdict = "interruption";
		}
		logger.info("voice.interrupt.judged", {
			userId,
			stage,
			verdict,
			classifyMs: Math.round(this.dependencies.now() - classifiedAt),
			sinceOverlapMs: Math.round(this.dependencies.now() - open.startedAt),
		});
		if (verdict !== "interruption") return { kind: "aside", aside: verdict, text };
		return this.#interrupt(userId, open);
	}

	// 判定できない時も、聞き逃すより止まって聞く方を選ぶ。
	#interrupt(userId: string, open: Open): Hearing {
		if (!open.interrupted && !open.controller.signal.aborted) {
			open.interrupted = true;
			this.handlers.onInterruption(userId);
		}
		return { kind: "interruption" };
	}
}

// 以下は await の間に別の判定や cancelAll で変わるため、読むたびに確かめる。
function isSettled(open: Open): boolean {
	return open.interrupted;
}

function isAborted(open: Open): boolean {
	return open.controller.signal.aborted;
}
