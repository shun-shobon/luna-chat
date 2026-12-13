import { describe, expect, it } from "vitest";

import { describeMemoryFileChange } from "./memory-file-change";

const BASE = [
	"# 記憶",
	"- しゅんは朝が弱い",
	"- 猫が好き",
	"- 週末は山へ行く",
	"- 珈琲は浅煎り",
].join("\n");

describe("describeMemoryFileChange", () => {
	it("同じなら変化なし", () => {
		expect(describeMemoryFileChange("MEMORY.md", BASE, BASE, "")).toBeUndefined();
		expect(describeMemoryFileChange("MEMORY.md", undefined, undefined, "")).toBeUndefined();
	});

	it("増えた行と消えた行を返し、空行だけの違いは変化としない", () => {
		const current = BASE.replace("- 猫が好き", "- 犬も好き");

		expect(describeMemoryFileChange("MEMORY.md", BASE, current, "")).toEqual({
			file: "MEMORY.md",
			added: ["- 犬も好き"],
			removed: ["- 猫が好き"],
		});
		expect(describeMemoryFileChange("MEMORY.md", BASE, `${BASE}\n\n`, "")).toBeUndefined();
	});

	it("同じ行が重なる時は回数で比べる", () => {
		expect(describeMemoryFileChange("MEMORY.md", `${BASE}\n- 猫が好き`, BASE, "")).toEqual({
			file: "MEMORY.md",
			added: [],
			removed: ["- 猫が好き"],
		});
	});

	it("自分のツール呼び出しの引数に含まれる行は除く", () => {
		const current = `${BASE.replace("- 猫が好き", "- 犬も好き")}\n## 夜の会話\n- 誰かが書いた`;
		const own = "cat >> MEMORY.md <<'EOF'\n## 夜の会話\nEOF\n- 猫が好き";

		expect(describeMemoryFileChange("MEMORY.md", BASE, current, own)).toEqual({
			file: "MEMORY.md",
			added: ["- 犬も好き", "- 誰かが書いた"],
			removed: [],
		});
		expect(
			describeMemoryFileChange("MEMORY.md", BASE, `${BASE}\n## 夜の会話`, own),
		).toBeUndefined();
	});

	it("書き換えが大きければ全文を返す", () => {
		const current = "# 記憶\n- まったく別の内容に書き直した長い一行";

		expect(describeMemoryFileChange("LUNA.md", BASE, current, "")).toEqual({
			file: "LUNA.md",
			content: current,
		});
	});

	it("追記だけなら大きくても増えた行で返し、現れたファイルも同じにする", () => {
		expect(
			describeMemoryFileChange("memory/2026-12-14.md", "# 12/14", `# 12/14\n${BASE}`, ""),
		).toEqual({
			file: "memory/2026-12-14.md",
			added: BASE.split("\n"),
			removed: [],
		});
		expect(
			describeMemoryFileChange("memory/2026-12-14.md", undefined, "## 朝\n- 起きた", ""),
		).toEqual({ file: "memory/2026-12-14.md", added: ["## 朝", "- 起きた"], removed: [] });
	});

	it("載せきれない変化は増減した行の数だけを返す", () => {
		const long = Array.from(
			{ length: 100 },
			(_, index) => `- ${String(index)} ${"あ".repeat(100)}`,
		);

		expect(describeMemoryFileChange("memory/topics/a.md", undefined, long.join("\n"), "")).toEqual({
			file: "memory/topics/a.md",
			omitted: { added: 100, removed: 0 },
		});
		const rewritten = long.map((line) => line.replace("あ", "い"));
		expect(
			describeMemoryFileChange("memory/topics/a.md", long.join("\n"), rewritten.join("\n"), ""),
		).toEqual({ file: "memory/topics/a.md", omitted: { added: 100, removed: 100 } });
		// 全文が短ければ、大きな書き換えでも全文を渡す。
		expect(describeMemoryFileChange("memory/topics/a.md", long.join("\n"), "- 短い", "")).toEqual({
			file: "memory/topics/a.md",
			content: "- 短い",
		});
	});

	it("消えたファイルは null を返す", () => {
		expect(describeMemoryFileChange("MEMORY.md", BASE, undefined, "")).toEqual({
			file: "MEMORY.md",
			content: null,
		});
	});
});
