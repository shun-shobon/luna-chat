import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createRecordingLogger } from "../../../../observability/testing/recording-logger";
import {
	findTranscriptFile,
	listTranscriptFiles,
	pruneTranscripts,
	TranscriptWriter,
} from "./pi-transcript";
import { TranscriptImageStore } from "./pi-transcript-images";

const DAY_MS = 86_400_000;
const NOW = new Date("2026-11-14T12:00:00+09:00");
const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

async function createRoot(): Promise<string> {
	const root = await mkdtemp(path.join(tmpdir(), "pi-transcript-"));
	temporaryDirectories.push(root);
	return root;
}

async function createFile(
	root: string,
	directory: string,
	name: string,
	modifiedAt: Date,
): Promise<string> {
	const filePath = path.join(root, directory, name);
	await mkdir(path.dirname(filePath), { recursive: true });
	await writeFile(filePath, "{}\n");
	await utimes(filePath, modifiedAt, modifiedAt);
	return filePath;
}

describe("pruneTranscripts", () => {
	it("保持期間より前に更新された記録を消し、空になった日付ディレクトリも消す", async () => {
		const root = await createRoot();
		await createFile(root, "2026-11-01", "old.jsonl", new Date(NOW.getTime() - 10 * DAY_MS));
		await createFile(root, "2026-11-05", "old.jsonl", new Date(NOW.getTime() - 8 * DAY_MS));
		// 開いた日は古くても、追記が続いているセッションは残す。
		await createFile(root, "2026-11-05", "active.jsonl", new Date(NOW.getTime() - DAY_MS));
		await createFile(root, "2026-11-13", "new.jsonl", new Date(NOW.getTime() - DAY_MS));
		await createFile(root, "not-a-date", "old.jsonl", new Date(NOW.getTime() - 10 * DAY_MS));

		const removed = await pruneTranscripts(root, NOW, 7 * DAY_MS);

		expect(removed).toBe(2);
		expect((await readdir(root)).toSorted()).toEqual(["2026-11-05", "2026-11-13", "not-a-date"]);
		expect(await readdir(path.join(root, "2026-11-05"))).toEqual(["active.jsonl"]);
	});

	it("記録のディレクトリがまだなければ何もしない", async () => {
		const root = await createRoot();

		await expect(pruneTranscripts(path.join(root, "missing"), NOW, DAY_MS)).resolves.toBe(0);
	});
});

describe("TranscriptWriter", () => {
	it("消された日付ディレクトリを作り直して追記を続ける", async () => {
		const root = await createRoot();
		const filePath = path.join(root, "2026-11-14", "session.jsonl");
		const logger = createRecordingLogger();
		const images = new TranscriptImageStore({ root: path.join(root, "blobs"), logger });
		const writer = new TranscriptWriter({ filePath, images, logger, sessionId: "session" });

		writer.append({ type: "a" });
		await writer.flush();
		await rm(path.dirname(filePath), { recursive: true });
		writer.append({ type: "b" });
		await writer.flush();

		expect(await readFile(filePath, "utf8")).toBe('{"type":"b"}\n');
		expect(logger.entries).toEqual([]);
	});

	it("書き込みに失敗してもログに残して後続を止めない", async () => {
		const root = await createRoot();
		const blocker = path.join(root, "blocker");
		await writeFile(blocker, "");
		const logger = createRecordingLogger();
		const writer = new TranscriptWriter({
			filePath: path.join(blocker, "session.jsonl"),
			images: new TranscriptImageStore({ root: path.join(root, "blobs"), logger }),
			logger,
			sessionId: "session",
		});

		writer.append({ type: "a" });
		await writer.flush();

		expect(logger.entries).toContainEqual({
			level: "error",
			event: "agent.pi.transcript_write_failed",
			context: {},
			details: expect.objectContaining({ sessionId: "session" }),
		});
	});
});

describe("画像を含む記録", () => {
	const jpeg = Buffer.from("jpeg");
	const imageRecord = {
		type: "message",
		message: {
			role: "toolResult",
			content: [{ type: "image", data: jpeg.toString("base64"), mimeType: "image/jpeg" }],
		},
	};

	it("画像を参照に置き換え、追記した順番を保つ", async () => {
		const root = await createRoot();
		const filePath = path.join(root, "2026-11-14", "session.jsonl");
		const logger = createRecordingLogger();
		const images = new TranscriptImageStore({ root: path.join(root, "blobs"), logger });
		const writer = new TranscriptWriter({ filePath, images, logger, sessionId: "session" });

		writer.append(imageRecord);
		writer.append({ type: "after" });
		await writer.flush();

		const lines = (await readFile(filePath, "utf8")).trimEnd().split("\n");
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain('"type":"image_ref"');
		expect(lines[0]).not.toContain(jpeg.toString("base64"));
		expect(lines[1]).toBe('{"type":"after"}');
	});

	it("画像を保存できなければログに残し、後続の記録は書く", async () => {
		const root = await createRoot();
		const filePath = path.join(root, "2026-11-14", "session.jsonl");
		const blocker = path.join(root, "blobs");
		await writeFile(blocker, "");
		const logger = createRecordingLogger();
		const images = new TranscriptImageStore({ root: blocker, logger });
		const writer = new TranscriptWriter({ filePath, images, logger, sessionId: "session" });

		writer.append(imageRecord);
		writer.append({ type: "after" });
		await writer.flush();

		expect(await readFile(filePath, "utf8")).toBe('{"type":"after"}\n');
		expect(logger.entries.map((entry) => entry.event)).toEqual([
			"agent.pi.transcript_write_failed",
		]);
	});
});

describe("listTranscriptFiles", () => {
	it("日付のディレクトリの記録だけを返す", async () => {
		const root = await createRoot();
		const found = await createFile(root, "2026-11-01", "abc.jsonl", NOW);
		await createFile(root, "2026-11-01", "note.txt", NOW);
		await createFile(root, "blobs", "def.jsonl", NOW);

		await expect(listTranscriptFiles(root)).resolves.toEqual([found]);
	});
});

describe("findTranscriptFile", () => {
	it("日付のディレクトリからセッションIDの記録を探し、日付でないディレクトリは見ない", async () => {
		const root = await createRoot();
		const found = await createFile(root, "2026-11-01", "abc.jsonl", NOW);
		await createFile(root, "scratch", "def.jsonl", NOW);

		await expect(findTranscriptFile(root, "abc")).resolves.toBe(found);
		await expect(findTranscriptFile(root, "def")).resolves.toBeUndefined();
		await expect(findTranscriptFile(path.join(root, "none"), "abc")).resolves.toBeUndefined();
	});

	it("同じIDの記録が複数あれば例外にする", async () => {
		const root = await createRoot();
		await createFile(root, "2026-11-01", "abc.jsonl", NOW);
		await createFile(root, "2026-11-02", "abc.jsonl", NOW);

		await expect(findTranscriptFile(root, "abc")).rejects.toThrow(
			"Several transcripts exist for session abc",
		);
	});
});
