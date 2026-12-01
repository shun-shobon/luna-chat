import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readCompleteLines } from "./complete-lines";

describe("readCompleteLines", () => {
	let directory: string;

	beforeEach(async () => {
		directory = await mkdtemp(join(tmpdir(), "complete-lines-"));
	});

	afterEach(async () => {
		await rm(directory, { recursive: true, force: true });
	});

	it("改行で終わる行だけを渡し、最後の改行の次の位置を返す", async () => {
		const path = await writeText("first\nsecond\nunfinished");

		const { lines, readOffset } = await readAll(path, 0);

		expect(lines).toEqual(["first", "second"]);
		expect(readOffset).toBe(Buffer.byteLength("first\nsecond\n"));
	});

	it("読み込みの区切りをまたぐ長い行と多バイト文字を1行として渡す", async () => {
		const longLine = "あ".repeat(70_000);
		const path = await writeText(`${longLine}\nnext\n`);

		const { lines } = await readAll(path, 0);

		expect(lines).toEqual([longLine, "next"]);
	});

	it("指定した位置から読み始める", async () => {
		const path = await writeText("old\nnew\n");

		const { lines, readOffset } = await readAll(path, Buffer.byteLength("old\n"));

		expect(lines).toEqual(["new"]);
		expect(readOffset).toBe(Buffer.byteLength("old\nnew\n"));
	});

	it("改行がなければ読み始めた位置を返す", async () => {
		const path = await writeText("unfinished");

		const { lines, readOffset } = await readAll(path, 0);

		expect(lines).toEqual([]);
		expect(readOffset).toBe(0);
	});

	it("読んでいる間にファイルが短くなれば例外にする", async () => {
		const path = await writeText("line\n");
		await using handle = await open(path, "r");

		const reading = readCompleteLines(handle, { start: 0, end: 100 }, () => {});

		await expect(reading).rejects.toThrow("Session transcript was truncated while reading.");
	});

	async function writeText(text: string): Promise<string> {
		const path = join(directory, "session.jsonl");
		await writeFile(path, text);
		return path;
	}
});

async function readAll(path: string, start: number) {
	await using handle = await open(path, "r");
	const { size } = await handle.stat();
	const lines: string[] = [];

	const readOffset = await readCompleteLines(handle, { start, end: size }, (line) => {
		lines.push(line);
	});

	return { lines, readOffset };
}
