import type { LoggerPort } from "../../observability/ports/logger-port";
import type { TranscriberPort, Transcription } from "../ports/transcriber-port";
import type { TurnEndClassifierPort } from "../ports/turn-end-classifier-port";

const SAMPLE_RATE = 16_000;

// 1人の話者がひと続きに話した内容。区切りごとに音声をつなげて認識し直す。
export type Turn = Readonly<{
	userId: string;
	speaker: string;
	text: string;
	// 同じ話者の区切りを受けるたびに増える。先行生成がどの版に対するものかを見分ける。
	version: number;
	// 話し終えた時刻の見積もり（区切れた時刻から silence_ms を引いたもの、performance.now() の値）。
	speechEndedAt: number;
	sttMs: number;
}>;

type TurnTrackerDependencies = Readonly<{
	transcriber: TranscriberPort;
	turnEndClassifier: TurnEndClassifierPort;
	// エージェントが直前に声に出したこと。短い答えが言い終えたものかを見分ける手がかりにする。
	lunaSaid(): string;
	speakerName(userId: string): Promise<string>;
	logger: LoggerPort;
	now(): number;
	silenceMs: number;
	turnWaitMs: number;
	unfinishedTurnWaitMs: number;
}>;

export type TurnHandlers = Readonly<{
	// 区切りを認識した。まだターンの終わりとは限らない。
	onDraft(turn: Turn): void;
	onCommit(turn: Turn): void;
	// 待っていた話者の続きが、声のない音だけだった。
	onDiscard(userId: string): void;
}>;

type Pending = {
	samples: Float32Array;
	turn: Turn | undefined;
	version: number;
	// 話者が続きを話している間は、ターンの確定を待たない。
	continuing: boolean;
	wait: Wait | undefined;
};

// ターンの確定待ち。中止すると、返っていない判定の結果も使わない。
type Wait = {
	readonly controller: AbortController;
	timer: ReturnType<typeof setTimeout>;
};

// 話者ごとに区切りをつなげ、続きが来なければターンを確定する。
export class TurnTracker {
	readonly #pending = new Map<string, Pending>();

	constructor(
		private readonly dependencies: TurnTrackerDependencies,
		private readonly handlers: TurnHandlers,
	) {}

	get idle(): boolean {
		return this.#pending.size === 0;
	}

	speechStarted(userId: string): void {
		const pending = this.#pending.get(userId);
		if (pending === undefined) return;
		cancelWait(pending);
		pending.continuing = true;
	}

	async segment(userId: string, samples: Float32Array): Promise<void> {
		const arrivedAt = this.dependencies.now();
		const pending = this.#pending.get(userId) ?? {
			samples: new Float32Array(0),
			turn: undefined,
			version: 0,
			continuing: false,
			wait: undefined,
		};
		this.#pending.set(userId, pending);
		cancelWait(pending);
		pending.continuing = false;
		pending.samples = concat(pending.samples, samples);
		pending.version += 1;
		const version = pending.version;

		let result: Transcription;
		let speaker: string;
		try {
			[result, speaker] = await Promise.all([
				this.dependencies.transcriber.transcribe(pending.samples),
				this.dependencies.speakerName(userId),
			]);
		} catch (error: unknown) {
			// 待ったままにすると、前の区切りまでのターンが確定しなくなる。
			if (this.#pending.get(userId) === pending && pending.version === version) {
				this.#skipSegment(userId, pending);
			}
			throw error;
		}
		this.dependencies.logger.info("voice.segment.transcribed", {
			userId,
			durationSec: pending.samples.length / SAMPLE_RATE,
			sttMs: result.elapsedMs,
			chars: result.text.length,
		});
		if (this.#pending.get(userId) !== pending || pending.version !== version) return;

		if (result.text === "") {
			this.#skipSegment(userId, pending);
			return;
		}
		pending.turn = {
			userId,
			speaker,
			text: result.text,
			version,
			speechEndedAt: arrivedAt - this.dependencies.silenceMs,
			sttMs: result.elapsedMs,
		};
		this.handlers.onDraft(pending.turn);
		if (!isContinuing(pending)) this.#arm(userId, pending);
	}

	dispose(): void {
		for (const pending of this.#pending.values()) cancelWait(pending);
		this.#pending.clear();
	}

	// 何も足さない区切り。前の区切りまでのターンがあればそれを確定へ回す。
	#skipSegment(userId: string, pending: Pending): void {
		if (pending.turn === undefined) {
			this.#pending.delete(userId);
			this.handlers.onDiscard(userId);
			return;
		}
		if (!pending.continuing) this.#arm(userId, pending);
	}

	// turnWaitMs の間に「まだ途中」と判定されたときだけ、unfinishedTurnWaitMs まで待ちを延ばす。
	#arm(userId: string, pending: Pending): void {
		const turn = pending.turn;
		if (turn === undefined) return;
		const { logger, now, turnWaitMs, unfinishedTurnWaitMs } = this.dependencies;
		const startedAt = now();
		const controller = new AbortController();
		let judged = false;
		const commit = (): void => {
			controller.abort();
			if (!judged) logger.warn("voice.turn.judgement_late", { userId });
			this.#pending.delete(userId);
			this.handlers.onCommit(turn);
		};
		const wait: Wait = { controller, timer: setTimeout(commit, turnWaitMs) };
		pending.wait = wait;
		this.dependencies.turnEndClassifier
			.hasFinished({ heard: turn.text, lunaSaid: this.dependencies.lunaSaid() }, controller.signal)
			.then((finished) => {
				if (controller.signal.aborted) return;
				judged = true;
				const classifyMs = Math.round(now() - startedAt);
				logger.info("voice.turn.judged", { userId, finished, classifyMs });
				if (finished) return;
				clearTimeout(wait.timer);
				wait.timer = setTimeout(commit, Math.max(0, unfinishedTurnWaitMs - classifyMs));
			})
			.catch((error: unknown) => {
				if (controller.signal.aborted) return;
				judged = true;
				logger.error("voice.turn.classification_failed", { userId, error });
			});
	}
}

function cancelWait(pending: Pending): void {
	if (pending.wait === undefined) return;
	clearTimeout(pending.wait.timer);
	pending.wait.controller.abort();
	pending.wait = undefined;
}

// 認識を待つ間に speechStarted で変わるため、読むたびに確かめる。
function isContinuing(pending: Pending): boolean {
	return pending.continuing;
}

function concat(left: Float32Array, right: Float32Array): Float32Array {
	const out = new Float32Array(left.length + right.length);
	out.set(left);
	out.set(right, left.length);
	return out;
}
