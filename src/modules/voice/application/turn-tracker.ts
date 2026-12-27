import type { LoggerPort } from "../../observability/ports/logger-port";
import type { Opener } from "../domain/opener";
import type { TurnClassifierPort } from "../ports/turn-classifier-port";
import type { SpeechSegment } from "../ports/voice-gateway-port";

// 言い終えた確率がこれ以上なら、続きを待たずに確定する。
const SURELY_FINISHED = 0.9;
// これに満たなければ、まだ続きを言う途中と見る。
const LIKELY_FINISHED = 0.5;

// 1人の話者がひと続きに話した内容。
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
	classifier: TurnClassifierPort;
	// エージェントが直前に声に出したこと。短い答えが言い終えたものかを見分ける手がかりにする。
	lunaSaid(): string;
	// 取得できなくても失敗せず、代わりの名前を返す。
	speakerName(userId: string): Promise<string>;
	logger: LoggerPort;
	now(): number;
	silenceMs: number;
	turnWaitMs: number;
	unfinishedTurnWaitMs: number;
}>;

export type TurnHandlers = Readonly<{
	// 区切りの文字起こしが届いた。まだターンの終わりとは限らない。
	onDraft(turn: Turn): void;
	// opener は返事の前に出すひとこと。判定が間に合わなかった時と、出さない方がよい時は null。
	onCommit(turn: Turn, opener: Opener | null): void;
	// 待っていた話者の声が、文字にならなかった。
	onDiscard(userId: string): void;
}>;

type Pending = {
	// これまでの区切りをつないだ文字。
	text: string;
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

	async segment(userId: string, segment: SpeechSegment): Promise<void> {
		const { logger, now, silenceMs } = this.dependencies;
		const speechEndedAt = now() - segment.sttMs - silenceMs;
		const pending = this.#pending.get(userId) ?? {
			text: "",
			turn: undefined,
			version: 0,
			continuing: false,
			wait: undefined,
		};
		this.#pending.set(userId, pending);
		cancelWait(pending);
		pending.continuing = false;
		logger.info("voice.segment.transcribed", {
			userId,
			durationSec: segment.durationMs / 1000,
			sttMs: segment.sttMs,
			chars: segment.text.length,
		});
		if (segment.text === "") {
			// 前の区切りの話者名を待っている途中なら、それが届いた時に確定へ回る。
			if (pending.turn?.version === pending.version || pending.version === 0) {
				this.#skipSegment(userId, pending);
			}
			return;
		}
		pending.text += segment.text;
		pending.version += 1;
		const { text, version } = pending;

		const speaker = await this.dependencies.speakerName(userId);
		if (this.#pending.get(userId) !== pending || pending.version !== version) return;
		pending.turn = { userId, speaker, text, version, speechEndedAt, sttMs: segment.sttMs };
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

	// 言い終えた見込みに応じて待ちを変える。判定が返るまでは turnWaitMs で確定するつもりで待つ。
	#arm(userId: string, pending: Pending): void {
		const turn = pending.turn;
		if (turn === undefined) return;
		const { logger, now, turnWaitMs, unfinishedTurnWaitMs } = this.dependencies;
		const startedAt = now();
		const controller = new AbortController();
		let judged = false;
		let opener: Opener | null = null;
		const commit = (): void => {
			controller.abort();
			if (!judged) logger.warn("voice.turn.judgement_late", { userId });
			this.#pending.delete(userId);
			this.handlers.onCommit(turn, opener);
		};
		const wait: Wait = { controller, timer: setTimeout(commit, turnWaitMs) };
		pending.wait = wait;
		this.dependencies.classifier
			.judgeTurn({ heard: turn.text, lunaSaid: this.dependencies.lunaSaid() }, controller.signal)
			.then((verdict) => {
				if (controller.signal.aborted) return;
				judged = true;
				({ opener } = verdict);
				const classifyMs = Math.round(now() - startedAt);
				logger.info("voice.turn.judged", { userId, ...verdict, classifyMs });
				if (verdict.finished >= LIKELY_FINISHED && verdict.finished < SURELY_FINISHED) return;
				clearTimeout(wait.timer);
				const waitMs = verdict.finished >= SURELY_FINISHED ? 0 : unfinishedTurnWaitMs - classifyMs;
				wait.timer = setTimeout(commit, Math.max(0, waitMs));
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

// 話者名を待つ間に speechStarted で変わるため、読むたびに確かめる。
function isContinuing(pending: Pending): boolean {
	return pending.continuing;
}
