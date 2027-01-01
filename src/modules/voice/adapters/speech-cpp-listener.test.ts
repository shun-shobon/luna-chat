import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { SpeechSegment } from "../ports/voice-gateway-port";
import { SpeechCppListener } from "./speech-cpp-listener";
import type { SpeechSocketHandlers } from "./speech-cpp-listener";

const SILENCE_MS = 300;
const FRAME = Buffer.alloc(960, 1);

const SentSchema = z.object({
	type: z.string(),
	audio: z.string().optional(),
	session: z.unknown().optional(),
});

function setup(url = "http://stt.example:8093/") {
	const sent: Array<z.infer<typeof SentSchema>> = [];
	const events: Array<"started" | SpeechSegment> = [];
	const progress: string[] = [];
	const errors: Error[] = [];
	const opened: { url?: string; handlers?: SpeechSocketHandlers; closed: boolean } = {
		closed: false,
	};
	const listener = new SpeechCppListener(
		{
			baseUrl: new URL(url),
			silenceMs: SILENCE_MS,
			now: () => Date.now(),
			createSocket: (socketUrl, handlers) => {
				opened.url = socketUrl.href;
				opened.handlers = handlers;
				return {
					send: (text) => sent.push(SentSchema.parse(JSON.parse(text))),
					close: () => {
						opened.closed = true;
					},
				};
			},
		},
		{
			onSpeechStarted: () => events.push("started"),
			onProgress: (text) => progress.push(text),
			onSegment: (segment) => events.push(segment),
			onFailed: (error) => errors.push(error),
		},
	);
	const receive = (event: unknown): void => opened.handlers?.onMessage(JSON.stringify(event));
	const started = (id: string, startMs = 0): void =>
		receive({ type: "input_audio_buffer.speech_started", item_id: id, audio_start_ms: startMs });
	const stopped = (id: string, endMs = 1000): void =>
		receive({ type: "input_audio_buffer.speech_stopped", item_id: id, audio_end_ms: endMs });
	const delta = (id: string, text: string): void =>
		receive({
			type: "conversation.item.input_audio_transcription.delta",
			item_id: id,
			delta: text,
		});
	const completed = (id: string, transcript: string): void =>
		receive({
			type: "conversation.item.input_audio_transcription.completed",
			item_id: id,
			transcript,
		});
	const sentMs = (): number =>
		sent.reduce((sum, { audio }) => sum + Buffer.from(audio ?? "", "base64").length, 0) / 48;
	const open = (): void => opened.handlers?.onOpen();
	return {
		listener,
		sent,
		events,
		progress,
		errors,
		opened,
		open,
		receive,
		started,
		stopped,
		delta,
		completed,
		sentMs,
	};
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("SpeechCppListener", () => {
	it.each([
		["http://stt.example:8093/", "ws://stt.example:8093/v1/realtime"],
		["https://stt.example/", "wss://stt.example/v1/realtime"],
	])("%s から %s につなぐ", (url, expected) => {
		expect(setup(url).opened.url).toBe(expected);
	});

	it("つながったら声の検知と日本語を設定し、それまでに受け取った音声から送る", () => {
		const { listener, sent, open } = setup();
		listener.append(FRAME);
		expect(sent).toEqual([]);

		open();
		listener.append(FRAME);

		expect(sent.map(({ type }) => type)).toEqual([
			"session.update",
			"input_audio_buffer.append",
			"input_audio_buffer.append",
		]);
		expect(sent[0]?.session).toEqual({
			type: "transcription",
			audio: {
				input: {
					format: { type: "audio/pcm", rate: 24_000 },
					transcription: { language: "ja" },
					turn_detection: {
						type: "server_vad",
						threshold: 0.5,
						prefix_padding_ms: 200,
						silence_duration_ms: SILENCE_MS,
					},
				},
			},
		});
		expect(sent[1]?.audio).toBe(FRAME.toString("base64"));
	});

	it("声の始まりを知らせ、途中の文字起こしを渡し、区切れたら確定した文字起こしを渡す", async () => {
		const { events, progress, open, started, stopped, delta, completed } = setup();
		open();

		started("a", 200);
		expect(events).toEqual(["started"]);
		delta("a", "明日の");
		delta("a", "天気");
		expect(progress).toEqual(["明日の", "明日の天気"]);
		stopped("a", 1700);
		await vi.advanceTimersByTimeAsync(60);
		completed("a", " 明日の天気は？ ");

		expect(events).toEqual([
			"started",
			expect.objectContaining({ text: "明日の天気は？", durationMs: 1500, sttMs: 60 }),
		]);
	});

	it("話し終わりの知らせが届くまでに送っていた音声の長さから、知らせの遅れを添える", () => {
		const { listener, events, open, started, stopped, completed } = setup();
		open();
		for (let i = 0; i < 100; i++) listener.append(FRAME);

		started("a", 0);
		stopped("a", 500);
		completed("a", "うん。");

		expect(events.at(-1)).toMatchObject({ behindMs: 1500 });
	});

	it("前の発話の文字起こしより先に次の声が始まっても、前を渡し終えてから始まりを知らせる", () => {
		const { events, progress, open, started, stopped, delta, completed } = setup();
		open();

		started("a");
		stopped("a");
		started("b", 1500);
		delta("b", "二");
		expect(progress).toEqual([]);
		expect(events).toEqual(["started"]);
		completed("a", "一。");
		expect(progress).toEqual(["二"]);
		stopped("b", 2500);
		completed("b", "二。");

		expect(events).toEqual([
			"started",
			expect.objectContaining({ text: "一。" }),
			"started",
			expect.objectContaining({ text: "二。" }),
		]);
	});

	it("音声が途切れたら経った時間だけ無音を補い、声がなければ途中でやめる", async () => {
		const { listener, open, sentMs } = setup();
		open();
		listener.append(FRAME);

		await vi.advanceTimersByTimeAsync(SILENCE_MS);
		expect(sentMs()).toBe(20 + SILENCE_MS);
		await vi.advanceTimersByTimeAsync(10_000);

		expect(sentMs()).toBeLessThanOrEqual(20 + SILENCE_MS + 500);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("音声が届いている間は無音を足さない", async () => {
		const { listener, open, sentMs } = setup();
		open();

		for (let i = 0; i < 50; i++) {
			listener.append(FRAME);
			await vi.advanceTimersByTimeAsync(20);
		}

		expect(sentMs()).toBe(50 * 20);
	});

	it("声が途切れてから5秒の間に文字起こしが返らなければ、その発話を空で閉じて失敗する", async () => {
		const { listener, events, errors, opened, open, started } = setup();
		open();
		listener.append(FRAME);
		started("a");

		await vi.advanceTimersByTimeAsync(SILENCE_MS + 4_900);
		expect(errors).toEqual([]);
		await vi.advanceTimersByTimeAsync(200);

		expect(events).toEqual(["started", { text: "", durationMs: 0, sttMs: 0, behindMs: 0 }]);
		expect(errors.map((error) => error.message)).toEqual(["speech.cpp did not respond in time"]);
		expect(opened.closed).toBe(true);
	});

	it("つながらないまま時間が過ぎたら失敗し、始まりを知らせていないので何も閉じない", async () => {
		const { listener, events, errors } = setup();
		listener.append(FRAME);

		await vi.advanceTimersByTimeAsync(SILENCE_MS + 5_100);

		expect(events).toEqual([]);
		expect(errors).toHaveLength(1);
	});

	it.each([
		["サーバーのエラー", { type: "error", error: { message: "no detection model" } }],
		[
			"文字起こしの失敗",
			{
				type: "conversation.item.input_audio_transcription.failed",
				error: { message: "model_loading" },
			},
		],
		["知らないイベント", { type: "response.created" }],
		[
			"始まっていない発話の文字起こし",
			{
				type: "conversation.item.input_audio_transcription.completed",
				item_id: "x",
				transcript: "あ",
			},
		],
	])("%sで失敗し、以後のイベントは使わない", (_, event) => {
		const { events, errors, open, receive, started } = setup();
		open();
		started("a");

		receive(event);
		started("b");

		expect(events).toEqual(["started", { text: "", durationMs: 0, sttMs: 0, behindMs: 0 }]);
		expect(errors).toHaveLength(1);
	});

	it("接続が切れたら1度だけ失敗し、以後の音声は送らない", () => {
		const { listener, sent, errors, opened, open } = setup();
		open();

		opened.handlers?.onClose("code 1006");
		opened.handlers?.onClose("code 1006");
		listener.append(FRAME);

		expect(errors.map((error) => error.message)).toEqual([
			"speech.cpp closed the connection: code 1006",
		]);
		expect(sent.map(({ type }) => type)).toEqual(["session.update"]);
	});

	it("閉じたら接続と無音の補いをやめ、失敗も発話も知らせない", () => {
		const { listener, events, errors, opened, open, started, stopped, completed } = setup();
		open();
		listener.append(FRAME);
		started("a");

		listener.close();
		stopped("a");
		completed("a", "あ");
		opened.handlers?.onClose("code 1000");

		expect(events).toEqual(["started"]);
		expect(errors).toEqual([]);
		expect(opened.closed).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});
});
