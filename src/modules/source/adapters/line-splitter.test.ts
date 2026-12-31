import { expect, it } from "vitest";

import { LineSplitter } from "./line-splitter";

it("分かれて届いた行をつなぎ、空行を除き、改行のない最後の行も渡す", () => {
	const { lines, splitter } = create(10);

	splitter.write("ab");
	splitter.write("c\r\n\n  \nde");
	splitter.write("f");
	expect(lines).toEqual(["abc"]);
	splitter.end();

	expect(lines).toEqual(["abc", "def"]);
});

it("長すぎる行は1度だけ知らせて改行まで捨て、次の行から続ける", () => {
	const { lines, splitter } = create(5);

	splitter.write("1234");
	splitter.write("56");
	splitter.write("789012345\nok");
	splitter.write("\n12345\n");
	splitter.end();

	expect(lines).toEqual(["<oversized>", "ok", "12345"]);
});

function create(maxLength: number) {
	const lines: string[] = [];
	const splitter = new LineSplitter({
		maxLength,
		onLine: (line) => lines.push(line),
		onOversizedLine: () => lines.push("<oversized>"),
	});
	return { lines, splitter };
}
