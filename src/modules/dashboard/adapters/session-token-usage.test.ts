import { appendFile, mkdir, mkdtemp, open, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import type { UsageDay } from "../domain/token-usage";
import type { OpenTranscript, SessionFileUsage } from "./session-file-usage";
import { SessionTokenUsage } from "./session-token-usage";

const COUNTS = { input: 2, output: 3, cacheRead: 5, cacheWrite: 7 };

const ASSISTANT_LINE = line({
	type: "message",
	message: { role: "assistant", content: "private", usage: COUNTS },
});

describe("SessionTokenUsage", () => {
	let sessionsDir: string;
	let now: Date;
	let usage: SessionTokenUsage;
	let openTranscript: Mock<OpenTranscript>;
	let usageFile: ReturnType<typeof createUsageFile>;

	beforeEach(async () => {
		sessionsDir = await mkdtemp(join(tmpdir(), "session-token-usage-"));
		await mkdir(join(sessionsDir, "2026-11-30"));
		now = new Date(2026, 11, 1, 10);
		openTranscript = vi.fn(async (path) => await open(path, "r"));
		usageFile = createUsageFile();
		usage = new SessionTokenUsage({ sessionsDir, now: () => now, openTranscript, usageFile });
	});

	afterEach(async () => {
		await rm(sessionsDir, { recursive: true, force: true });
	});

	function transcriptPath(name = "session.jsonl"): string {
		return join(sessionsDir, "2026-11-30", name);
	}

	function expireCache(): void {
		now = new Date(now.getTime() + 60_001);
	}

	it("今日を含む30日分を古い順に返し、記録のない日は空にする", async () => {
		await writeFile(transcriptPath(), ASSISTANT_LINE);

		const days = await usage.dailyUsage();

		expect(days).toHaveLength(30);
		expect(days[0]).toEqual({ date: "2026-11-02", groups: [] });
		expect(dayOf(days, "2026-11-30")).toEqual([{ model: null, kind: null, ...COUNTS }]);
		expect(days.at(-1)).toEqual({ date: "2026-12-01", groups: [] });
	});

	it("同じ日の複数ファイルを、モデルと種類の組ごとにまとめる", async () => {
		const kinds = ["conversation", "event", "conversation"];
		for (const [index, kind] of kinds.entries()) {
			const opening = line({ type: "session_open", kind, model: { provider: "p", model: "m" } });
			await writeFile(transcriptPath(`${String(index)}.jsonl`), opening + ASSISTANT_LINE);
		}

		const groups = dayOf(await usage.dailyUsage(), "2026-11-30");

		expect(groups).toEqual([
			{ model: "p/m", kind: "conversation", input: 4, output: 6, cacheRead: 10, cacheWrite: 14 },
			{ model: "p/m", kind: "event", ...COUNTS },
		]);
	});

	it("同時の取得は1回の集計を共有し、60秒間は同じ結果を返す", async () => {
		await writeFile(transcriptPath(), ASSISTANT_LINE);

		const [first, second] = await Promise.all([usage.dailyUsage(), usage.dailyUsage()]);
		await appendFile(transcriptPath(), ASSISTANT_LINE);
		const cached = await usage.dailyUsage();

		expect(second).toBe(first);
		expect(cached).toBe(first);
		expect(openTranscript).toHaveBeenCalledTimes(1);
	});

	it("日付が変われば60秒以内でも集計し直す", async () => {
		await usage.dailyUsage();

		now = new Date(2026, 11, 2, 0, 0, 1);
		const days = await usage.dailyUsage();

		expect(days.at(-1)?.date).toBe("2026-12-02");
	});

	it("期限後は書きかけの行の続きから読み、追記された行を一度だけ数える", async () => {
		const unfinished = Buffer.from(ASSISTANT_LINE);
		const completedPart = Buffer.from("broken\n" + ASSISTANT_LINE);
		await writeFile(transcriptPath(), Buffer.concat([completedPart, unfinished.subarray(0, -5)]));
		await usage.dailyUsage();

		await appendFile(transcriptPath(), unfinished.subarray(-5));
		expireCache();
		const readPositions = await watchReadPositions(openTranscript, transcriptPath());
		const days = await usage.dailyUsage();

		expect(dayOf(days, "2026-11-30")[0]?.input).toBe(4);
		expect(Math.min(...readPositions())).toBe(completedPart.length);
	});

	it("変わっていないファイルは読み直さない", async () => {
		await writeFile(transcriptPath(), ASSISTANT_LINE);
		await usage.dailyUsage();

		expireCache();
		const readPositions = await watchReadPositions(openTranscript, transcriptPath());
		const days = await usage.dailyUsage();

		expect(dayOf(days, "2026-11-30")[0]?.input).toBe(2);
		expect(readPositions()).toEqual([]);
	});

	it("再起動の後は、保存した集計値に追記分だけを足す", async () => {
		await writeFile(transcriptPath(), ASSISTANT_LINE);
		await writeFile(transcriptPath("unchanged.jsonl"), ASSISTANT_LINE);
		await usage.dailyUsage();
		await appendFile(transcriptPath(), ASSISTANT_LINE);

		usage = new SessionTokenUsage({ sessionsDir, now: () => now, openTranscript, usageFile });
		const readPositions = await watchReadPositions(openTranscript, transcriptPath());
		const days = await usage.dailyUsage();

		expect(dayOf(days, "2026-11-30")[0]?.input).toBe(6);
		expect(Math.min(...readPositions())).toBe(ASSISTANT_LINE.length);
	});

	it("集計値が変わったときだけ保存する", async () => {
		await writeFile(transcriptPath(), ASSISTANT_LINE);
		await usage.dailyUsage();
		expect(usageFile.save).toHaveBeenCalledTimes(1);

		expireCache();
		await usage.dailyUsage();
		expect(usageFile.save).toHaveBeenCalledTimes(1);

		await rm(transcriptPath());
		expireCache();
		await usage.dailyUsage();
		expect(usageFile.save).toHaveBeenLastCalledWith(new Map());
	});

	it("切り詰め・入れ替え・削除を反映する", async () => {
		await writeFile(transcriptPath(), ASSISTANT_LINE.repeat(3));
		expect(await inputOn("2026-11-30")).toBe(6);

		await writeFile(transcriptPath(), ASSISTANT_LINE);
		expireCache();
		expect(await inputOn("2026-11-30")).toBe(2);

		await writeFile(transcriptPath("replacement.tmp"), ASSISTANT_LINE.repeat(2));
		await rename(transcriptPath("replacement.tmp"), transcriptPath());
		expireCache();
		expect(await inputOn("2026-11-30")).toBe(4);

		await rm(transcriptPath());
		expireCache();
		expect(await inputOn("2026-11-30")).toBeUndefined();
	});

	it("30日より前になった日は数えない", async () => {
		await writeFile(transcriptPath(), ASSISTANT_LINE);
		await usage.dailyUsage();

		now = new Date(2026, 11, 31);
		const days = await usage.dailyUsage();

		expect(days.every((day) => day.groups.length === 0)).toBe(true);
	});

	it("ファイルを読めなければ例外にして結果を残さず、次の取得で追記を一度だけ数える", async () => {
		await writeFile(transcriptPath(), ASSISTANT_LINE);
		await usage.dailyUsage();
		await appendFile(transcriptPath(), ASSISTANT_LINE);
		expireCache();
		const failure = new Error("read failed");
		openTranscript.mockRejectedValueOnce(failure);

		await expect(usage.dailyUsage()).rejects.toBe(failure);

		expect(await inputOn("2026-11-30")).toBe(4);
	});

	it("日付のディレクトリを一覧できなければ例外にし、解消後の取得では集計する", async () => {
		await writeFile(join(sessionsDir, "2026-12-01"), "");

		await expect(usage.dailyUsage()).rejects.toMatchObject({ code: "ENOTDIR" });

		await rm(join(sessionsDir, "2026-12-01"));
		await writeFile(transcriptPath(), ASSISTANT_LINE);
		expect(await inputOn("2026-11-30")).toBe(2);
	});

	it("記録のディレクトリがなければ全日を空にする", async () => {
		await rm(sessionsDir, { recursive: true });

		const days = await usage.dailyUsage();

		expect(days.every((day) => day.groups.length === 0)).toBe(true);
	});

	async function inputOn(date: string): Promise<number | undefined> {
		return dayOf(await usage.dailyUsage(), date)[0]?.input;
	}
});

function line(entry: unknown): string {
	return JSON.stringify(entry) + "\n";
}

function dayOf(days: readonly UsageDay[], date: string): UsageDay["groups"] {
	const day = days.find((candidate) => candidate.date === date);
	if (day === undefined) {
		throw new Error(`No usage for ${date}.`);
	}
	return day.groups;
}

// 次に open されるハンドルを差し替え、read に渡された読み取り位置を記録する。
async function watchReadPositions(
	openTranscript: Mock<OpenTranscript>,
	path: string,
): Promise<() => number[]> {
	const handle = await open(path, "r");
	const read = vi.spyOn(handle, "read");
	openTranscript.mockResolvedValueOnce(handle);

	return () => read.mock.calls.map((call) => Number(call.at(3)));
}

// 保存した集計値を、再起動をまたぐ間だけメモリに持つ。
function createUsageFile() {
	let saved: ReadonlyMap<string, SessionFileUsage> = new Map();
	return {
		load: vi.fn(async () => new Map(saved)),
		save: vi.fn(async (files: ReadonlyMap<string, SessionFileUsage>) => {
			saved = files;
		}),
	};
}
