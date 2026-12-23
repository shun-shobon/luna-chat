import { describe, expect, it } from "vitest";

import { voiceFrontInstructions } from "./voice-front-instructions";

describe("voiceFrontInstructions", () => {
	it("絵文字を読む TTS では、感情と音の絵文字の使い方を指示する", () => {
		expect(voiceFrontInstructions({ style: "emoji" })).toMatchSnapshot();
	});

	it("指示を読まない TTS では、絵文字を書かせない", () => {
		const instructions = voiceFrontInstructions({ style: "none" });

		expect(instructions).toContain("without Markdown, emoji, URLs");
		expect(instructions).not.toContain("😊");
		expect(instructions).not.toContain("[cheerful]");
	});

	it("タグを読む TTS では、感情と音のタグの使い方を指示し、絵文字は書かせない", () => {
		const instructions = voiceFrontInstructions({ style: "tags" });

		expect(instructions).toContain("[cheerful]");
		expect(instructions).toContain("[giggle]");
		expect(instructions).toContain("<whisper>…</whisper>");
		expect(instructions).toContain("always close it within the same sentence");
		expect(instructions).not.toContain("😊");
	});
});
