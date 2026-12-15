import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { AgentTool, AgentToolResult } from "../../../ports/outbound/agent-session-port";
import { saveLongResults } from "./long-result-file";

const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map(async (directory) => await rm(directory, { force: true, recursive: true })),
	);
});

describe("saveLongResults", () => {
	it("30000文字までの結果はそのまま返し、ファイルを作らない", async () => {
		const directory = await createDirectory();
		const text = "あ".repeat(30_000);

		const result = await run(saveLongResults(tool({ text }), path.join(directory, "results")));

		expect(result).toEqual({ text, images: [], isError: false });
		await expect(readdir(directory)).resolves.toEqual([]);
	});

	it("サロゲートペアは1文字として数える", async () => {
		const directory = await createDirectory();
		const text = "🌙".repeat(30_000);

		const result = await run(saveLongResults(tool({ text }), directory));

		expect(result.text).toBe(text);
	});

	it("30000文字を超えるJSONは字下げして保存し、パスと先頭2000文字を返す", async () => {
		const directory = await createDirectory();
		const resultDir = path.join(directory, "tool-results");
		const value = Array.from({ length: 1_000 }, (_, index) => ({
			id: String(index),
			name: `channel-${String(index)}`,
		}));
		const text = JSON.stringify(value);

		const result = await run(saveLongResults(tool({ text }, "list_channels"), resultDir));

		const [fileName] = await readdir(resultDir);
		expect(fileName).toMatch(/^list_channels-[0-9a-f-]{36}\.json$/u);
		const filePath = path.join(resultDir, fileName ?? "");
		const saved = await readFile(filePath, "utf8");
		expect(saved).toBe(`${JSON.stringify(value, null, 2)}\n`);
		expect(result).toEqual({
			text: [
				`Result too large (${String(text.length)} characters). Full result saved to: ${filePath}`,
				"Read or search that file when you need the rest.",
				"",
				"Preview (first 2000 characters):",
				saved.slice(0, 2_000),
			].join("\n"),
			images: [],
			isError: false,
		});
	});

	it("JSONでない長い結果はそのまま .txt に保存する", async () => {
		const directory = await createDirectory();
		const text = `${"x".repeat(30_000)}\nend`;

		const result = await run(saveLongResults(tool({ text }, "web_fetch"), directory));

		const [fileName] = await readdir(directory);
		expect(fileName).toMatch(/^web_fetch-.+\.txt$/u);
		await expect(readFile(path.join(directory, fileName ?? ""), "utf8")).resolves.toBe(text);
		expect(result.text).toContain("Result too large (30004 characters).");
	});

	it("失敗の結果は長くても保存せずにそのまま返す", async () => {
		const directory = await createDirectory();
		const failed: AgentToolResult = { text: "e".repeat(40_000), images: [], isError: true };

		const result = await run(saveLongResults(tool(failed), directory));

		expect(result).toEqual(failed);
		await expect(readdir(directory)).resolves.toEqual([]);
	});

	it("保存できなければ結果を返さずに失敗する", async () => {
		const directory = await createDirectory();
		const blocked = path.join(directory, "blocked");
		await writeFile(blocked, "not a directory");

		await expect(
			run(saveLongResults(tool({ text: "x".repeat(30_001) }), path.join(blocked, "results"))),
		).rejects.toThrow("ENOTDIR");
	});
});

function tool(result: Partial<AgentToolResult>, name = "sample_tool"): AgentTool {
	return {
		name,
		description: name,
		parameters: {},
		execute: async () => ({ text: "", images: [], isError: false, ...result }),
	};
}

async function run(wrapped: AgentTool): Promise<AgentToolResult> {
	return await wrapped.execute({}, new AbortController().signal);
}

async function createDirectory(): Promise<string> {
	const directory = await mkdtemp(path.join(tmpdir(), "luna-long-result-"));
	temporaryDirectories.push(directory);
	return directory;
}
