import type { LoggerPort } from "../../observability/ports/logger-port";
import type { Opener } from "../domain/opener";
import type { TurnClassifierPort } from "../ports/turn-classifier-port";
import type { SpeechSegment } from "../ports/voice-gateway-port";

const SURELY_FINISHED = 0.9;
const LIKELY_FINISHED = 0.5;

export type Turn = Readonly<{
	userId: string;
	speaker: string;
	text: string;
	version: number;
	speechEndedAt: number;
	sttMs: number;
}>;

type TurnTrackerDependencies = Readonly<{
	classifier: TurnClassifierPort;
	scene(): Readonly<{ conversation: readonly string[]; peopleInCall: number }>;
	speakerName(userId: string): Promise<string>;
	logger: LoggerPort;
	now(): number;
	silenceMs: number;
	turnWaitMs: number;
	unfinishedTurnWaitMs: number;
}>;

export type TurnHandlers = Readonly<{
	onDraft(turn: Turn): void;
	onCommit(turn: Turn, opener: Opener | null): void;
	onDiscard(userId: string): void;
}>;

type Pending = {
	text: string;
	turn: Turn | undefined;
	version: number;
	continuing: boolean;
	wait: Wait | undefined;
};

type Wait = {
	readonly controller: AbortController;
	timer: ReturnType<typeof setTimeout>;
};

export class TurnTracker {
	readonly #pending = new Map<string, Pending>();

	constructor(
		private readonly dependencies: TurnTrackerDependencies,
		private readonly handlers: TurnHandlers,
	) {}

	get idle(): boolean {
		return this.#pending.size === 0;
	}

	has(userId: string): boolean {
		return this.#pending.has(userId);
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
			behindMs: segment.behindMs,
			chars: segment.text.length,
		});
		if (segment.text === "") {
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

	#skipSegment(userId: string, pending: Pending): void {
		if (pending.turn === undefined) {
			this.#pending.delete(userId);
			this.handlers.onDiscard(userId);
			return;
		}
		if (!pending.continuing) this.#arm(userId, pending);
	}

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
			.judgeTurn(
				{ speaker: turn.speaker, heard: turn.text, ...this.dependencies.scene() },
				controller.signal,
			)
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
