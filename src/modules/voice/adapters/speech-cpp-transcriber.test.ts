import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import { SpeechCppTranscriber } from "./speech-cpp-transcriber";
import { readPcmWav } from "./wav";

const fetchMock = vi.fn<typeof fetch>();
const SAMPLES = new Float32Array([0, 1, -1, 2]);

function transcriber(timeoutMs = 5000): SpeechCppTranscriber {
	return new SpeechCppTranscriber({ baseUrl: new URL("http://stt.example:8093/"), timeoutMs });
}

describe("SpeechCppTranscriber", () => {
	beforeEach(() => {
		fetchMock.mockReset();
		vi.stubGlobal("fetch", fetchMock);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("16kHzモノラルのWAVと日本語の指定を送り、前後の空白を除いた認識結果を返す", async () => {
		fetchMock.mockResolvedValueOnce(Response.json({ text: " こんにちは。 " }));

		await expect(transcriber().transcribe(SAMPLES)).resolves.toEqual({
			text: "こんにちは。",
			elapsedMs: expect.any(Number),
		});

		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(url).toEqual(new URL("http://stt.example:8093/v1/audio/transcriptions"));
		expect(init?.method).toBe("POST");
		if (!(init?.body instanceof FormData)) throw new TypeError("expected a multipart body");
		expect(init.body.get("language")).toBe("ja");
		const file = init.body.get("file");
		if (!(file instanceof File)) throw new TypeError("expected an audio file");
		const { format, pcm } = readPcmWav(Buffer.from(await file.arrayBuffer()));
		expect(format).toEqual({ channels: 1, sampleRate: 16_000, bits: 16 });
		// 範囲を超えた値は、符号が反転しないよう端に丸める。
		expect([0, 2, 4, 6].map((offset) => pcm.readInt16LE(offset))).toEqual([
			0, 32_767, -32_767, 32_767,
		]);
	});

	it("声が聞き取れなければ空の結果を返す", async () => {
		fetchMock.mockResolvedValueOnce(Response.json({ text: "" }));

		await expect(transcriber().transcribe(SAMPLES)).resolves.toMatchObject({ text: "" });
	});

	it("認識が失敗したら、状態とサーバーの返した本文を含めて失敗する", async () => {
		fetchMock.mockResolvedValueOnce(new Response("not a WAV file", { status: 400 }));

		await expect(transcriber().transcribe(SAMPLES)).rejects.toThrow(
			"speech.cpp transcription failed: 400 not a WAV file",
		);
	});

	it("認識結果のない応答とJSONでない応答は失敗する", async () => {
		fetchMock.mockResolvedValueOnce(Response.json({ result: "あ" }));
		await expect(transcriber().transcribe(SAMPLES)).rejects.toThrow(ZodError);

		fetchMock.mockResolvedValueOnce(new Response("not json"));
		await expect(transcriber().transcribe(SAMPLES)).rejects.toThrow(SyntaxError);
	});

	it("接続できなければ失敗する", async () => {
		fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));

		await expect(transcriber().transcribe(SAMPLES)).rejects.toThrow("fetch failed");
	});

	it("時間内に返らなければ打ち切って失敗する", async () => {
		fetchMock.mockImplementationOnce(
			async (_url, init) =>
				await new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => reject(new Error("timed out")), {
						once: true,
					});
				}),
		);

		await expect(transcriber(20).transcribe(SAMPLES)).rejects.toThrow("timed out");
	});
});
