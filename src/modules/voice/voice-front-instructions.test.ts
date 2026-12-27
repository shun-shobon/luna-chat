import { describe, expect, it } from "vitest";

import { voiceFrontInstructions } from "./voice-front-instructions";

describe("voiceFrontInstructions", () => {
	it("タグを読む TTS では、読み方と音のタグの使い方を指示する", () => {
		expect(voiceFrontInstructions({ tags: true })).toMatchSnapshot();
	});

	it("タグを読まない TTS では、タグの使い方を教えない", () => {
		const instructions = voiceFrontInstructions({ tags: false });

		expect(instructions).toContain("without Markdown, emoji, URLs");
		expect(instructions).not.toContain("[cheerful]");
	});
});
