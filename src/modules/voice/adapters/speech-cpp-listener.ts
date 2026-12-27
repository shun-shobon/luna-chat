import { z } from "zod";

import type { SpeechSegment } from "../ports/voice-gateway-port";

// speech.cpp の /v1/realtime が受け取る形式。
export const LISTEN_SAMPLE_RATE = 24_000;
const BYTES_PER_MS = (LISTEN_SAMPLE_RATE * 2) / 1000;
const VAD_THRESHOLD = 0.5;
// 発話の頭と末尾の子音を切り落とさないよう、声の区間の前後に残す長さ。
const PADDING_MS = 200;
const TICK_MS = 100;
// 検知の遅れを見込んで、区切れるはずの長さより余分に送る無音。
const EXTRA_SILENCE_MS = 500;
// 別のホストが落ちたり返事をしなくなったりした時に、話者を待ち続けないため。
const RESPONSE_TIMEOUT_MS = 5_000;

const ServerEventSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("input_audio_buffer.speech_started"),
		item_id: z.string(),
		audio_start_ms: z.number(),
	}),
	z.object({
		type: z.literal("input_audio_buffer.speech_stopped"),
		item_id: z.string(),
		audio_end_ms: z.number(),
	}),
	z.object({
		type: z.literal("conversation.item.input_audio_transcription.delta"),
		item_id: z.string(),
		delta: z.string(),
	}),
	z.object({
		type: z.literal("conversation.item.input_audio_transcription.completed"),
		item_id: z.string(),
		transcript: z.string(),
	}),
	z.object({
		type: z.literal("conversation.item.input_audio_transcription.failed"),
		error: z.object({ message: z.string() }),
	}),
	z.object({ type: z.literal("error"), error: z.object({ message: z.string() }) }),
	z.object({ type: z.literal("session.created") }),
	z.object({ type: z.literal("session.updated") }),
	z.object({ type: z.literal("input_audio_buffer.committed") }),
]);

export type SpeechSocketHandlers = Readonly<{
	onOpen(): void;
	onMessage(text: string): void;
	onClose(reason: string): void;
}>;

export type CreateSpeechSocket = (
	url: URL,
	handlers: SpeechSocketHandlers,
) => Readonly<{ send(text: string): void; close(): void }>;

export type SpeechListenerHandlers = Readonly<{
	onSpeechStarted(): void;
	// ここまでの文字起こし。
	onProgress(text: string): void;
	// onSpeechStarted と必ず対で、同じ順に呼ぶ。
	onSegment(segment: SpeechSegment): void;
	// 使えなくなった。以後は何も呼ばない。
	onFailed(error: Error): void;
}>;

type Utterance = {
	readonly itemId: string;
	readonly startMs: number;
	text: string;
	stopped: Readonly<{ at: number; endMs: number }> | undefined;
};

// 1人の話者の音声を speech.cpp に流し続け、声の始まりと、区切れた発話の文字起こしを受け取る。
export class SpeechCppListener {
	readonly #socket: ReturnType<CreateSpeechSocket>;
	readonly #utterances: Utterance[] = [];
	// つながるまでに受け取った音声。つながったら undefined。
	#unsent: string[] | undefined = [];
	#timer: ReturnType<typeof setInterval> | undefined;
	#lastAudioAt: number;
	#sentUntil: number;
	#closed = false;

	constructor(
		private readonly input: Readonly<{
			baseUrl: URL;
			silenceMs: number;
			createSocket: CreateSpeechSocket;
			now(): number;
		}>,
		private readonly handlers: SpeechListenerHandlers,
	) {
		this.#lastAudioAt = input.now();
		this.#sentUntil = this.#lastAudioAt;
		const url = new URL("v1/realtime", input.baseUrl);
		url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
		this.#socket = input.createSocket(url, {
			onOpen: () => this.#onOpen(),
			onMessage: (text) => this.#onMessage(text),
			onClose: (reason) => this.#fail(new Error(`speech.cpp closed the connection: ${reason}`)),
		});
	}

	// 24kHzモノラルの符号付き16bitリトルエンディアンPCM。
	append(pcm: Buffer): void {
		if (this.#closed) return;
		this.#lastAudioAt = this.input.now();
		this.#sentUntil = this.#lastAudioAt;
		this.#send(pcm);
		this.#timer ??= setInterval(() => this.#tick(), TICK_MS);
	}

	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		clearInterval(this.#timer);
		this.#socket.close();
	}

	#onOpen(): void {
		if (this.#closed) return;
		this.#socket.send(
			JSON.stringify({
				type: "session.update",
				session: {
					type: "transcription",
					audio: {
						input: {
							format: { type: "audio/pcm", rate: LISTEN_SAMPLE_RATE },
							transcription: { language: "ja" },
							turn_detection: {
								type: "server_vad",
								threshold: VAD_THRESHOLD,
								prefix_padding_ms: PADDING_MS,
								silence_duration_ms: this.input.silenceMs,
							},
						},
					},
				},
			}),
		);
		const unsent = this.#unsent ?? [];
		this.#unsent = undefined;
		for (const message of unsent) this.#socket.send(message);
	}

	#send(pcm: Buffer): void {
		const message = JSON.stringify({
			type: "input_audio_buffer.append",
			audio: pcm.toString("base64"),
		});
		if (this.#unsent === undefined) this.#socket.send(message);
		else this.#unsent.push(message);
	}

	// Discord は黙っている間の音声を送ってこない。サーバーが声の終わりを見つけられるよう、途切れた分の無音を補う。
	#tick(): void {
		const now = this.input.now();
		const quietMs = now - this.#lastAudioAt;
		if (quietMs < TICK_MS) return;
		const waiting = this.#unsent !== undefined || this.#utterances.length > 0;
		if (waiting && quietMs >= this.input.silenceMs + RESPONSE_TIMEOUT_MS) {
			this.#fail(new Error("speech.cpp did not respond in time"));
			return;
		}
		if (!waiting && quietMs >= this.input.silenceMs + EXTRA_SILENCE_MS) {
			clearInterval(this.#timer);
			this.#timer = undefined;
			return;
		}
		this.#send(Buffer.alloc(Math.round(now - this.#sentUntil) * BYTES_PER_MS));
		this.#sentUntil = now;
	}

	#onMessage(text: string): void {
		if (this.#closed) return;
		let event: z.infer<typeof ServerEventSchema>;
		try {
			event = ServerEventSchema.parse(JSON.parse(text));
		} catch (error: unknown) {
			this.#fail(new Error("speech.cpp sent an unexpected event", { cause: error }));
			return;
		}
		switch (event.type) {
			case "input_audio_buffer.speech_started":
				this.#utterances.push({
					itemId: event.item_id,
					startMs: event.audio_start_ms,
					text: "",
					stopped: undefined,
				});
				// 前の発話の文字起こしがまだなら、それを渡し終えてから知らせる。
				if (this.#utterances.length === 1) this.handlers.onSpeechStarted();
				return;
			case "input_audio_buffer.speech_stopped": {
				const utterance = this.#find(event.item_id);
				if (utterance !== undefined) {
					utterance.stopped = { at: this.input.now(), endMs: event.audio_end_ms };
				}
				return;
			}
			case "conversation.item.input_audio_transcription.delta": {
				const utterance = this.#find(event.item_id);
				if (utterance === undefined) return;
				utterance.text += event.delta;
				if (utterance === this.#utterances[0]) this.handlers.onProgress(utterance.text);
				return;
			}
			case "conversation.item.input_audio_transcription.completed":
				this.#complete(event.item_id, event.transcript.trim());
				return;
			case "conversation.item.input_audio_transcription.failed":
			case "error":
				this.#fail(new Error(`speech.cpp transcription failed: ${event.error.message}`));
				break;
			case "session.created":
			case "session.updated":
			case "input_audio_buffer.committed":
				break;
		}
	}

	#find(itemId: string): Utterance | undefined {
		return this.#utterances.find((utterance) => utterance.itemId === itemId);
	}

	// サーバーは発話を始まった順に認識する。
	#complete(itemId: string, text: string): void {
		const [utterance] = this.#utterances;
		if (utterance?.itemId !== itemId || utterance.stopped === undefined) {
			this.#fail(new Error("speech.cpp completed an utterance out of order"));
			return;
		}
		this.#utterances.shift();
		this.handlers.onSegment({
			text,
			durationMs: utterance.stopped.endMs - utterance.startMs,
			sttMs: Math.round(this.input.now() - utterance.stopped.at),
		});
		const [next] = this.#utterances;
		if (next === undefined) return;
		this.handlers.onSpeechStarted();
		if (next.text !== "") this.handlers.onProgress(next.text);
	}

	#fail(error: Error): void {
		if (this.#closed) return;
		this.close();
		// 始まりを知らせた発話を閉じないと、受け手がその話者を待ち続ける。
		if (this.#utterances.length > 0) {
			this.handlers.onSegment({ text: "", durationMs: 0, sttMs: 0 });
		}
		this.handlers.onFailed(error);
	}
}

export const createNodeSpeechSocket: CreateSpeechSocket = (url, handlers) => {
	const socket = new WebSocket(url);
	socket.addEventListener("open", () => handlers.onOpen());
	socket.addEventListener("message", (event) => {
		if (typeof event.data === "string") handlers.onMessage(event.data);
	});
	socket.addEventListener("close", (event) => {
		handlers.onClose(`code ${event.code}${event.reason === "" ? "" : `: ${event.reason}`}`);
	});
	return {
		send: (text) => socket.send(text),
		close: () => socket.close(),
	};
};
