import { describe, expect, it, vi } from "vitest";

import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { VoicePcm } from "../ports/speech-port";
import { OpenerVoices } from "./opener-voices";

function setup(tags: boolean) {
	const logger = createRecordingLogger();
	const synthesize = vi.fn(async (text: string): Promise<VoicePcm> => ({ pcm: Buffer.from(text) }));
	return {
		voices: new OpenerVoices({ synthesizer: { synthesize }, tags, logger }),
		synthesize,
		logger,
	};
}

describe("OpenerVoices", () => {
	it("合成しておいたひとことを、言葉はタグなし、声はタグ付きで返す", async () => {
		const { voices } = setup(true);
		expect(voices.get("hee")).toBeUndefined();

		await voices.prepare();

		expect(voices.get("hee")).toEqual({
			text: "へえー。",
			audio: { pcm: Buffer.from("[impressed]へえー。") },
		});
	});

	it("タグを読まない TTS にはタグを渡さない", async () => {
		const { voices, synthesize } = setup(false);

		await voices.prepare();

		expect(synthesize.mock.calls.map(([text]) => text)).toEqual([
			"うん、うん。",
			"へえー。",
			"うーん、そうだなあ。",
			"そっかあ。",
		]);
	});

	it("合成に失敗したひとことはログに残して使わず、次に用意する時に合成し直す", async () => {
		const { voices, synthesize, logger } = setup(true);
		synthesize.mockRejectedValueOnce(new Error("tts down"));

		await voices.prepare();
		expect(voices.get("un")).toBeUndefined();
		expect(voices.get("hee")).toBeDefined();
		expect(logger.entries).toContainEqual(
			expect.objectContaining({ level: "error", event: "voice.opener.synthesis_failed" }),
		);

		synthesize.mockClear();
		await voices.prepare();
		expect(voices.get("un")).toBeDefined();
		expect(synthesize).toHaveBeenCalledTimes(1);
	});
});
