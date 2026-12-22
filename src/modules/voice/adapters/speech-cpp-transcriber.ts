import { z } from "zod";

import type { TranscriberPort, Transcription } from "../ports/transcriber-port";
import { encodeMonoWav } from "./wav";

const SAMPLE_RATE = 16_000;
const ResponseSchema = z.object({ text: z.string() });

// speech.cpp の OpenAI 互換 API（POST /v1/audio/transcriptions）で認識する。モデルはサーバーの起動時に決まる。
export class SpeechCppTranscriber implements TranscriberPort {
	constructor(
		private readonly input: Readonly<{
			baseUrl: URL;
			// 別のホストが落ちていると接続の待ちが長引くので、1回ごとに打ち切る。
			timeoutMs: number;
		}>,
	) {}

	async transcribe(samples: Float32Array): Promise<Transcription> {
		const startedAt = performance.now();
		const form = new FormData();
		form.set(
			"file",
			new Blob([encodeMonoWav(samples, SAMPLE_RATE)], { type: "audio/wav" }),
			"audio.wav",
		);
		form.set("language", "ja");
		const response = await fetch(new URL("v1/audio/transcriptions", this.input.baseUrl), {
			method: "POST",
			body: form,
			signal: AbortSignal.timeout(this.input.timeoutMs),
		});
		if (!response.ok) {
			throw new Error(
				`speech.cpp transcription failed: ${response.status} ${await response.text()}`,
			);
		}
		const { text } = ResponseSchema.parse(await response.json());
		return {
			text: text.trim(),
			elapsedMs: Math.round(performance.now() - startedAt),
		};
	}
}
