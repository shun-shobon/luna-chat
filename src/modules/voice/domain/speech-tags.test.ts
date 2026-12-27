import { describe, expect, it } from "vitest";

import { withoutSpeechTags } from "./speech-tags";

describe("withoutSpeechTags", () => {
	it.each([
		["[cheerful, animated]おはよう！", "おはよう！"],
		["え、ほんと？[giggle]いいね。", "え、ほんと？いいね。"],
		["[soft]<whisper>ここだけの話。</whisper>", "ここだけの話。"],
		["[sigh]", ""],
		["タグのない言葉。", "タグのない言葉。"],
	])("「%s」から読み方のタグを除く", (text, expected) => {
		expect(withoutSpeechTags(text)).toBe(expected);
	});
});
