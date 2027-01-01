import type { LoggerPort } from "../../observability/ports/logger-port";
import type { Opener } from "../domain/opener";
import { SentenceSplitter } from "../domain/sentence-splitter";
import { formatRecordLine, VoiceRecord } from "../domain/voice-record";
import type { VoiceRecordEntry } from "../domain/voice-record";
import type { InterruptClassifierPort } from "../ports/interrupt-classifier-port";
import type { SpeechSegment } from "../ports/voice-gateway-port";
import { InterruptJudge } from "./interrupt-judge";
import type { OpenerVoices } from "./opener-voices";
import type { SpeechOutput, SpeechReply, Spoken } from "./speech-output";
import type { Turn, TurnTracker } from "./turn-tracker";
import type { ResponderTrigger, VoiceResponder } from "./voice-responder";

// 件数で切ると、人数が多いほど早く話題を忘れる。
const FRONT_RECORD_MS = 10 * 60_000;
// 判定は発話のたびに走るので、話の流れが分かる分だけを渡す。
const CLASSIFIER_RECORD_ENTRIES = 30;
const DUCKED_VOLUME = 0.3;

type VoiceSessionDependencies = Readonly<{
	responder: VoiceResponder;
	output: SpeechOutput;
	classifier: InterruptClassifierPort;
	openers: Pick<OpenerVoices, "get">;
	speakerName(userId: string): Promise<string>;
	back: Readonly<{
		delegate(request: string, transcript: readonly VoiceRecordEntry[]): boolean;
		hear(turn: Turn): boolean;
	}>;
	logger: LoggerPort;
	now(): number;
	clock(): Date;
}>;

type Reply = {
	readonly speech: SpeechReply;
	readonly controller: AbortController;
	readonly trigger: ResponderTrigger;
	readonly turn: Turn | undefined;
	readonly pregenerated: boolean;
	readonly startedAt: number;
	committedAt: number | undefined;
	firstTextAt: number | undefined;
	held: string[];
	recorded: boolean;
	settledEarly: Spoken | undefined;
};

export class VoiceSession {
	readonly #record = new VoiceRecord();
	readonly #judge: InterruptJudge;
	readonly #speaking = new Set<string>();
	#reply: Reply | undefined;
	#waitingTurn: Turn | undefined;
	#unreadReport = false;
	#deliveredSeq = 0;
	#closed = false;

	constructor(
		private readonly dependencies: VoiceSessionDependencies,
		private readonly turns: TurnTracker,
	) {
		this.#judge = new InterruptJudge(
			{
				classifier: dependencies.classifier,
				speakerName: dependencies.speakerName,
				logger: dependencies.logger,
				now: dependencies.now,
			},
			{ onInterruption: (userId) => this.#interrupt(userId) },
		);
	}

	get recentConversation(): readonly string[] {
		return this.#record.recent(CLASSIFIER_RECORD_ENTRIES).map(formatRecordLine);
	}

	speechStarted(userId: string): void {
		if (this.#closed) return;
		this.#speaking.add(userId);
		// 前の声の扱いがまだ決まっていなければ、決まった後に #endHearing が聞き始める。
		if (!this.#judge.isJudging(userId)) this.#startHearing(userId);
	}

	speechProgress(userId: string, text: string): void {
		if (!this.#closed) this.#judge.progress(userId, text);
	}

	segment(userId: string, segment: SpeechSegment): void {
		if (this.#closed) return;
		this.#speaking.delete(userId);
		if (this.#judge.isJudging(userId)) {
			void this.#endHearing(userId, segment);
			return;
		}
		this.#forwardToTurns(userId, segment);
	}

	draft(turn: Turn): void {
		if (this.#closed || this.#isAnsweringOther(turn.userId)) return;
		this.#startReply({ kind: "turn", speaker: turn.speaker }, turn, false);
	}

	commit(turn: Turn, opener: Opener | null): void {
		if (this.#closed) return;
		this.#record.add({
			kind: "heard",
			at: this.dependencies.clock(),
			userId: turn.userId,
			speaker: turn.speaker,
			text: turn.text,
			aside: null,
		});
		if (this.dependencies.back.hear(turn) && this.#deliveredSeq === this.#record.endSeq - 1) {
			this.#deliveredSeq = this.#record.endSeq;
		}
		const reply = this.#reply;
		if (
			reply !== undefined &&
			!reply.speech.released &&
			reply.turn?.userId === turn.userId &&
			reply.turn.version === turn.version
		) {
			if (reply.settledEarly === undefined) this.#openWith(reply, opener);
			this.#release(reply);
			if (reply.settledEarly !== undefined) this.#finishReply(reply, reply.settledEarly);
			return;
		}
		if (this.#isAnsweringOther(turn.userId)) {
			this.#waitingTurn = turn;
			return;
		}
		this.#startReply({ kind: "turn", speaker: turn.speaker }, turn, true, opener);
	}

	discard(): void {
		this.#resumeReply();
		this.#startNext();
	}

	report(text: string): void {
		if (this.#closed) return;
		this.#record.add({ kind: "report", at: this.dependencies.clock(), text });
		this.#unreadReport = true;
		this.#startNext();
	}

	async close(): Promise<readonly VoiceRecordEntry[]> {
		if (this.#closed) return [];
		this.#closed = true;
		this.#judge.cancelAll();
		const reply = this.#reply;
		this.#reply = undefined;
		if (reply !== undefined) this.#stopReply(reply);
		this.dependencies.output.setVolume(1);
		await this.dependencies.responder.close();
		const rest = this.#record.since(this.#deliveredSeq);
		return rest.some((entry) => entry.kind === "heard" || entry.kind === "said") ? rest : [];
	}

	#startHearing(userId: string): void {
		const reply = this.#reply;
		// 確定していない発話の続きは、ターンとして受け取らないと途中で確定してしまう。
		const continuing = this.turns.has(userId);
		const holdsFloor = this.dependencies.output.speaking || this.#isAnsweringOther(userId);
		if (reply !== undefined && !continuing && holdsFloor) {
			this.#judge.start(userId, {
				lunaSaying: reply.speech.current() ?? "",
				answeringTo: reply.turn?.speaker ?? "",
				conversation: this.recentConversation,
			});
			this.dependencies.output.setVolume(DUCKED_VOLUME);
			if (reply.speech.playingOpener) reply.speech.pause();
			return;
		}
		if ((reply?.speech.released ?? false) && !this.#isAnsweringOther(userId)) reply?.speech.pause();
		this.turns.speechStarted(userId);
	}

	#isAnsweringOther(userId: string): boolean {
		const reply = this.#reply;
		return reply?.turn !== undefined && reply.speech.released && reply.turn.userId !== userId;
	}

	#resumeReply(): void {
		if (this.#speaking.size === 0) this.#reply?.speech.resume();
	}

	#forwardToTurns(userId: string, segment: SpeechSegment): void {
		this.turns.segment(userId, segment).catch((error: unknown) => {
			this.dependencies.logger.error("voice.segment.failed", { userId, error });
		});
	}

	async #endHearing(userId: string, segment: SpeechSegment): Promise<void> {
		const hearing = await this.#judge.end(userId, segment);
		if (!this.#judge.judging) this.dependencies.output.setVolume(1);
		if (this.#closed) return;
		if (hearing.kind === "interruption") {
			this.#forwardToTurns(userId, segment);
			if (this.#speaking.has(userId)) this.#startHearing(userId);
			return;
		}
		if (this.#speaking.has(userId)) this.#startHearing(userId);
		this.#resumeReply();
		if (hearing.kind === "aside") {
			this.#record.add({
				kind: "heard",
				at: this.dependencies.clock(),
				userId,
				speaker: await this.dependencies.speakerName(userId),
				text: hearing.text,
				aside: hearing.aside,
			});
		}
		this.#startNext();
	}

	#startReply(
		trigger: ResponderTrigger,
		turn: Turn | undefined,
		committed: boolean,
		opener: Opener | null = null,
	): void {
		const previous = this.#reply;
		if (previous !== undefined) this.#stopReply(previous);
		const reply: Reply = {
			speech: this.dependencies.output.begin(),
			controller: new AbortController(),
			trigger,
			turn,
			pregenerated: !committed,
			startedAt: this.dependencies.now(),
			committedAt: undefined,
			firstTextAt: undefined,
			held: [],
			recorded: false,
			settledEarly: undefined,
		};
		this.#reply = reply;
		const record = this.#record
			.after(this.dependencies.clock().getTime() - FRONT_RECORD_MS)
			.filter((entry) => entry.kind !== "said" || !entry.openerOnly);
		const prompt: readonly VoiceRecordEntry[] =
			committed || turn === undefined
				? record
				: [
						...record,
						{
							kind: "heard",
							at: this.dependencies.clock(),
							userId: turn.userId,
							speaker: turn.speaker,
							text: turn.text,
							aside: null,
						},
					];
		if (committed) {
			this.#openWith(reply, opener);
			this.#release(reply);
		}
		void reply.speech.done.then((spoken) => {
			this.#finishReply(reply, spoken);
		});
		void this.#generate(reply, prompt);
	}

	async #generate(reply: Reply, record: readonly VoiceRecordEntry[]): Promise<void> {
		const splitter = new SentenceSplitter();
		let chars = 0;
		let delegations = 0;
		let failed = false;
		try {
			for await (const event of this.dependencies.responder.respond(
				{ record, trigger: reply.trigger },
				reply.controller.signal,
			)) {
				if (event.type === "text") {
					reply.firstTextAt ??= this.dependencies.now();
					chars += event.delta.length;
					for (const sentence of splitter.push(event.delta)) reply.speech.add(sentence);
				} else {
					delegations += 1;
					if (reply.speech.released) this.#delegate(event.request);
					else reply.held.push(event.request);
				}
			}
			const rest = splitter.flush();
			if (rest !== undefined) reply.speech.add(rest);
		} catch (error: unknown) {
			if (reply.controller.signal.aborted) return;
			failed = true;
			this.dependencies.logger.error("voice.front.failed", { error });
		}
		this.dependencies.logger.info("voice.front.responded", {
			trigger: reply.trigger.kind,
			pregenerated: reply.pregenerated,
			ms: Math.round(this.dependencies.now() - reply.startedAt),
			firstTextMs: elapsed(reply.startedAt, reply.firstTextAt),
			chars,
			delegations,
			failed,
		});
		reply.speech.finish();
	}

	#openWith(reply: Reply, opener: Opener | null): void {
		const voice = opener == null ? undefined : this.dependencies.openers.get(opener);
		if (voice !== undefined) reply.speech.openWith(voice.text, voice.audio);
	}

	#release(reply: Reply): void {
		reply.committedAt = this.dependencies.now();
		if (reply.turn !== undefined) this.#waitingTurn = undefined;
		reply.speech.release();
		for (const request of reply.held.splice(0)) this.#delegate(request);
	}

	#delegate(request: string): void {
		const transcript = this.#record.since(this.#deliveredSeq);
		this.#record.add({ kind: "delegated", at: this.dependencies.clock(), request });
		if (this.dependencies.back.delegate(request, transcript)) {
			this.#deliveredSeq = this.#record.endSeq;
		}
	}

	#interrupt(userId: string): void {
		const reply = this.#reply;
		this.dependencies.output.setVolume(1);
		if (reply === undefined) return;
		this.#reply = undefined;
		const spoken = this.#stopReply(reply);
		const { played, cut, dropped } = spoken;
		this.dependencies.logger.info("voice.speech.interrupted", { userId, played, cut, dropped });
	}

	#stopReply(reply: Reply): Spoken {
		reply.controller.abort();
		const spoken = reply.speech.cancel();
		this.#recordSaid(reply, spoken);
		if (reply.trigger.kind === "report" && spoken.played.length === 0) this.#unreadReport = true;
		return spoken;
	}

	#finishReply(reply: Reply, spoken: Spoken): void {
		// 黙ると決めた先行生成を確定前に手放すと、確定時に表へ頼み直し、控えた依頼も失う。
		if (!reply.speech.released && this.#reply === reply) {
			reply.settledEarly = spoken;
			return;
		}
		this.#recordSaid(reply, spoken);
		this.#logLatency(reply);
		if (this.#reply === reply) this.#reply = undefined;
		this.#startNext();
	}

	#recordSaid(reply: Reply, spoken: Spoken): void {
		if (reply.recorded || !reply.speech.released) return;
		reply.recorded = true;
		if (spoken.played.length === 0 && spoken.cut == null && spoken.dropped.length === 0) return;
		this.#record.add({ kind: "said", at: this.dependencies.clock(), ...spoken });
	}

	#logLatency(reply: Reply): void {
		const turn = reply.turn;
		if (turn === undefined || reply.committedAt === undefined) return;
		const timings = reply.speech.timings;
		this.dependencies.logger.info("voice.turn.latency", {
			userId: turn.userId,
			pregenerated: reply.pregenerated,
			sttMs: turn.sttMs,
			speechEndToCommitMs: elapsed(turn.speechEndedAt, reply.committedAt),
			firstTextMs: elapsed(reply.startedAt, reply.firstTextAt),
			firstAudioMs: elapsed(reply.startedAt, timings.firstSynthesizedAt),
			speechEndToVoiceMs: elapsed(turn.speechEndedAt, timings.firstPlayedAt),
			speechEndToReplyMs: elapsed(turn.speechEndedAt, timings.firstReplyPlayedAt),
		});
	}

	#startNext(): void {
		if (
			this.#closed ||
			this.#reply !== undefined ||
			!this.turns.idle ||
			this.#speaking.size > 0 ||
			this.#judge.judging
		) {
			return;
		}
		const waiting = this.#waitingTurn;
		if (waiting !== undefined) {
			this.#startReply({ kind: "turn", speaker: waiting.speaker }, waiting, true);
			return;
		}
		if (!this.#unreadReport) return;
		this.#unreadReport = false;
		this.#startReply({ kind: "report" }, undefined, true);
	}
}

function elapsed(from: number, to: number | undefined): number | undefined {
	return to === undefined ? undefined : Math.round(to - from);
}
