import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LoggerPort } from "../../observability/ports/logger-port";
import { SessionUsageFile } from "./session-usage-file";
import { TranscriptUsage } from "./transcript-usage";

const PATH = "/luna-home/sessions/2026-11-30/session.jsonl";
const STAMP = { ino: 12, size: 345, mtimeMs: 1_795_000_000_000.123, ctimeMs: 1_795_000_000_000.5 };
const ASSISTANT_LINE = JSON.stringify({
	type: "message",
	message: { role: "assistant", usage: { input: 2, output: 3, cacheRead: 5, cacheWrite: 7 } },
});

describe("SessionUsageFile", () => {
	let directory: string;
	let warn: ReturnType<typeof vi.fn<LoggerPort["warn"]>>;

	beforeEach(async () => {
		directory = await mkdtemp(join(tmpdir(), "session-usage-file-"));
		warn = vi.fn<LoggerPort["warn"]>();
	});

	afterEach(async () => {
		await rm(directory, { recursive: true, force: true });
	});

	it("保存した集計値を読み込み、続きの行を保存前のモデルと種類で数える", async () => {
		const usage = new TranscriptUsage();
		usage.readLine(
			JSON.stringify({
				type: "session_open",
				kind: "worker",
				model: { provider: "p", model: "m" },
			}),
		);
		usage.readLine(ASSISTANT_LINE);
		await usageFile("state/token-usage.json").save(
			new Map([[PATH, { stamp: STAMP, readOffset: 300, usage }]]),
		);

		const loaded = (await usageFile("state/token-usage.json").load()).get(PATH);
		loaded?.usage.readLine(ASSISTANT_LINE);

		expect(loaded).toMatchObject({ stamp: STAMP, readOffset: 300 });
		expect(loaded?.usage.groups()).toEqual([
			{ model: "p/m", kind: "worker", input: 4, output: 6, cacheRead: 10, cacheWrite: 14 },
		]);
		expect(warn).not.toHaveBeenCalled();
	});

	it.each([
		["まだ保存していない", undefined],
		["形式の版が違う", JSON.stringify({ version: 0, files: { old: true } })],
	])("%sなら、警告せずに空から始める", async (_label, content) => {
		if (content !== undefined) await writeFile(join(directory, "usage.json"), content);

		await expect(usageFile("usage.json").load()).resolves.toEqual(new Map());

		expect(warn).not.toHaveBeenCalled();
	});

	it.each([
		["壊れたJSON", '{"version":1'],
		["形の違う内容", JSON.stringify({ version: 1, files: { [PATH]: { stamp: STAMP } } })],
	])("%sは警告して捨て、空から始める", async (_label, content) => {
		await writeFile(join(directory, "usage.json"), content);

		await expect(usageFile("usage.json").load()).resolves.toEqual(new Map());

		expect(warn).toHaveBeenCalledWith("dashboard.token_usage_load_failed", expect.anything());
	});

	it("保存できなければ警告し、書きかけのファイルを残さない", async () => {
		await writeFile(join(directory, "state"), "");

		await usageFile("state/token-usage.json").save(new Map());

		expect(warn).toHaveBeenCalledWith("dashboard.token_usage_save_failed", expect.anything());
		expect(await readdir(directory)).toEqual(["state"]);
	});

	function usageFile(name: string): SessionUsageFile {
		const logger: LoggerPort = { child: () => logger, info: vi.fn(), warn, error: vi.fn() };
		return new SessionUsageFile({ filePath: join(directory, name), logger });
	}
});
