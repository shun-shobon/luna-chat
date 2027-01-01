import type { LoggerPort } from "../../observability/ports/logger-port";
import type { AsideKind } from "../domain/voice-record";
import type {
	InterruptClassifierPort,
	InterruptQuestion,
} from "../ports/interrupt-classifier-port";
import type { SpeechSegment } from "../ports/voice-gateway-port";

export type Hearing =
	| Readonly<{ kind: "noise" }>
	| Readonly<{ kind: "aside"; aside: AsideKind; text: string }>
	| Readonly<{ kind: "interruption" }>;

export type InterruptScene = Omit<InterruptQuestion, "speaker" | "heard">;

type InterruptJudgeDependencies = Readonly<{
	classifier: InterruptClassifierPort;
	speakerName(userId: string): Promise<string>;
	logger: LoggerPort;
	now(): number;
}>;

type JudgeHandlers = Readonly<{
	onInterruption(userId: string): void;
}>;

type Open = {
	readonly scene: InterruptScene;
	readonly startedAt: number;
	readonly controller: AbortController;
	unchecked: string;
	checking: boolean;
	interrupted: boolean;
};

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

	start(userId: string, scene: InterruptScene): void {
		if (this.#open.has(userId)) return;
		const open: Open = {
			scene,
			startedAt: this.dependencies.now(),
			controller: new AbortController(),
			unchecked: "",
			checking: false,
			interrupted: false,
		};
		this.#open.set(userId, open);
	}

	progress(userId: string, text: string): void {
		const open = this.#open.get(userId);
		if (open === undefined || open.interrupted) return;
		open.unchecked = text;
		if (!open.checking) void this.#checkProgress(userId, open);
	}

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
		const speaker = await this.dependencies.speakerName(userId);
		const classifiedAt = this.dependencies.now();
		let verdict: "interruption" | AsideKind;
		try {
			verdict = await this.dependencies.classifier.classify(
				{ ...open.scene, speaker, heard: text },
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
