import { describe, expect, it } from "vitest";

import { formatJsonText, truncate } from "./text";

describe("truncate", () => {
	it("上限を超える分を省いて「…」を付ける", () => {
		expect(truncate("あいうえお", 3)).toBe("あいう…");
	});

	it("上限以内ならそのまま返す", () => {
		expect(truncate("あいう", 3)).toBe("あいう");
	});
});

describe("formatJsonText", () => {
	it("JSONとして読めれば字下げする", () => {
		expect(formatJsonText('{"a":1}')).toBe('{\n  "a": 1\n}');
	});

	it("切り詰められて読めない本文はそのまま返す", () => {
		expect(formatJsonText('{"a":')).toBe('{"a":');
	});
});
