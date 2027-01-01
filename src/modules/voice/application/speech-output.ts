import { SerialQueue } from "../../../shared/serial-queue";
import type { LoggerPort } from "../../observability/ports/logger-port";
import { withoutSpeechTags } from "../domain/speech-tags";
import type { SpeechSynthesizerPort, VoicePcm } from "../ports/speech-port";
import type { VoiceLink } from "../ports/voice-gateway-port";

export type Spoken = Readonly<{
	played: readonly string[];
	cut: string | null;
	dropped: readonly string[];
	openerOnly: boolean;
}>;

export type SpeechTimings = Readonly<{
	firstSynthesizedAt: number | undefined;
	firstPlayedAt: number | undefined;
	firstReplyPlayedAt: number | undefined;
}>;

type Sentence = {
	readonly text: string;
	readonly opener: boolean;
	readonly audio: Promise<VoicePcm | undefined>;
	state: "waiting" | "playing" | "played" | "cut" | "dropped" | "failed";
};

type Playback = Pick<VoiceLink, "play" | "stop" | "setVolume">;

type SpeechOutputDependencies = Readonly<{
	synthesizer: SpeechSynthesizerPort;
	playback: Playback;
	logger: LoggerPort;
	now(): number;
}>;

export class SpeechOutput {
	readonly #synthesis = new SerialQueue();
	#active: SpeechReply | undefined;

	constructor(private readonly dependencies: SpeechOutputDependencies) {}

	get speaking(): boolean {
		return this.#active?.playing ?? false;
	}

	begin(): SpeechReply {
		this.#active?.cancel();
		const reply = new SpeechReply(this.#synthesis, this.dependencies, () => {
			if (this.#active === reply) this.#active = undefined;
		});
		this.#active = reply;
		return reply;
	}

	setVolume(volume: number): void {
		this.dependencies.playback.setVolume(volume);
	}
}

export class SpeechReply {
	readonly #sentences: Sentence[] = [];
	readonly #done = Promise.withResolvers<Spoken>();
	#wake: (() => void) | undefined;
	#released = false;
	#finished = false;
	#cancelled = false;
	#settled = false;
	#firstSynthesizedAt: number | undefined;
	#firstPlayedAt: number | undefined;
	#firstReplyPlayedAt: number | undefined;
	#paused: PromiseWithResolvers<void> | undefined;

	constructor(
		private readonly synthesis: SerialQueue,
		private readonly dependencies: SpeechOutputDependencies,
		private readonly onSettled: () => void,
	) {}

	get done(): Promise<Spoken> {
		return this.#done.promise;
	}

	get playing(): boolean {
		return this.#sentences.some((sentence) => sentence.state === "playing");
	}

	get playingOpener(): boolean {
		return this.#sentences.some((sentence) => sentence.opener && sentence.state === "playing");
	}

	get released(): boolean {
		return this.#released;
	}

	get timings(): SpeechTimings {
		return {
			firstSynthesizedAt: this.#firstSynthesizedAt,
			firstPlayedAt: this.#firstPlayedAt,
			firstReplyPlayedAt: this.#firstReplyPlayedAt,
		};
	}

	current(): string | undefined {
		return this.#sentences.find((sentence) => sentence.state === "playing")?.text;
	}

	add(text: string): void {
		if (this.#cancelled || this.#finished) return;
		const audio = this.synthesis
			.run(async () => {
				if (this.#cancelled) return undefined;
				const pcm = await this.dependencies.synthesizer.synthesize(text);
				this.#firstSynthesizedAt ??= this.dependencies.now();
				return pcm;
			})
			.catch((error: unknown) => {
				this.dependencies.logger.error("voice.speech.synthesis_failed", {
					error,
					chars: text.length,
				});
				return undefined;
			});
		this.#sentences.push({
			text: withoutSpeechTags(text),
			opener: false,
			audio,
			state: "waiting",
		});
		this.#wakeUp();
	}

	openWith(text: string, audio: VoicePcm): void {
		if (this.#cancelled || this.#released || this.#firstSynthesizedAt !== undefined) return;
		this.#sentences.unshift({
			text,
			opener: true,
			audio: Promise.resolve(audio),
			state: "waiting",
		});
	}

	pause(): void {
		this.#paused ??= Promise.withResolvers<void>();
	}

	resume(): void {
		this.#paused?.resolve();
		this.#paused = undefined;
	}

	release(): void {
		if (this.#released || this.#cancelled) return;
		this.#released = true;
		void this.#drain();
	}

	finish(): void {
		this.#finished = true;
		this.#wakeUp();
		if (this.#released || this.#sentences.length > 0) return;
		this.#settle();
	}

	cancel(): Spoken {
		if (!this.#cancelled && !this.#settled) {
			this.#cancelled = true;
			const playing = this.playing;
			for (const sentence of this.#sentences) {
				if (sentence.state === "playing") sentence.state = "cut";
				else if (sentence.state === "waiting") sentence.state = "dropped";
			}
			if (playing) this.dependencies.playback.stop();
			this.resume();
			this.#wakeUp();
			this.#settle();
		}
		return this.#spoken();
	}

	// await の間に cancel で変わるため、読むたびに確かめる。
	#isCancelled(): boolean {
		return this.#cancelled;
	}

	async #drain(): Promise<void> {
		try {
			for (let index = 0; !this.#cancelled; index += 1) {
				const sentence = await this.#next(index);
				if (sentence === undefined) break;
				const audio = await sentence.audio;
				await this.#paused?.promise;
				if (this.#isCancelled()) break;
				if (audio === undefined) {
					sentence.state = "failed";
					continue;
				}
				sentence.state = "playing";
				this.#firstPlayedAt ??= this.dependencies.now();
				if (!sentence.opener) this.#firstReplyPlayedAt ??= this.dependencies.now();
				const completed = await this.dependencies.playback.play(audio);
				if (this.#isCancelled()) break;
				sentence.state = completed ? "played" : "cut";
				if (!completed) break;
			}
		} catch (error: unknown) {
			this.dependencies.logger.error("voice.speech.playback_failed", { error });
			for (const sentence of this.#sentences) {
				if (sentence.state === "playing") sentence.state = "failed";
			}
		}
		this.#settle();
	}

	async #next(index: number): Promise<Sentence | undefined> {
		while (true) {
			const sentence = this.#sentences[index];
			if (sentence !== undefined) return sentence;
			if (this.#finished || this.#cancelled) return undefined;
			await new Promise<void>((resolve) => {
				this.#wake = resolve;
			});
		}
	}

	#wakeUp(): void {
		const wake = this.#wake;
		this.#wake = undefined;
		wake?.();
	}

	#settle(): void {
		if (this.#settled) return;
		this.#settled = true;
		for (const sentence of this.#sentences) {
			if (sentence.state === "waiting") sentence.state = "dropped";
		}
		this.onSettled();
		this.#done.resolve(this.#spoken());
	}

	#spoken(): Spoken {
		return {
			played: this.#sentences.filter((s) => s.state === "played").map((s) => s.text),
			cut: this.#sentences.find((s) => s.state === "cut")?.text ?? null,
			dropped: this.#sentences.filter((s) => s.state === "dropped").map((s) => s.text),
			openerOnly: this.#sentences.length > 0 && this.#sentences.every((s) => s.opener),
		};
	}
}
