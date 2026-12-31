import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Worker } from "../domain/worker";
import { JsonFileWorkerStore } from "./json-file-worker-store";

const directories: string[] = [];

afterEach(async () => {
	await Promise.all(
		directories.splice(0).map(async (path) => await rm(path, { force: true, recursive: true })),
	);
});

describe("JsonFileWorkerStore", () => {
	it("作業エージェントを1件1ファイルで保存し、読み戻す", async () => {
		const directory = await createDirectory();
		const store = new JsonFileWorkerStore(directory, vi.fn());

		await store.save(worker("worker-1"));
		await store.save({ ...worker("worker-1"), running: true });

		expect(await readdir(directory)).toEqual(["worker-1.json"]);
		await expect(store.loadAll()).resolves.toEqual([{ ...worker("worker-1"), running: true }]);
	});

	it("壊れたファイルとスキーマ違反を報告して読み飛ばし、json以外は無視する", async () => {
		const directory = await createDirectory();
		const onInvalidFile = vi.fn<(path: string, error: unknown) => void>();
		const store = new JsonFileWorkerStore(directory, onInvalidFile);
		await store.save(worker("valid"));
		await writeFile(join(directory, "broken.json"), "{");
		await writeFile(
			join(directory, "invalid.json"),
			JSON.stringify({ ...worker("x"), running: "?" }),
		);
		await writeFile(
			join(directory, "other.json"),
			JSON.stringify({ ...worker("other"), version: 2 }),
		);
		await writeFile(join(directory, "valid.json.tmp"), "{");

		await expect(store.loadAll()).resolves.toEqual([worker("valid")]);
		expect(onInvalidFile.mock.calls.map(([path]) => path)).toEqual([
			join(directory, "broken.json"),
			join(directory, "invalid.json"),
			join(directory, "other.json"),
		]);
	});

	it("保存は一時ファイルからのrenameで置き換える", async () => {
		const directory = await createDirectory();
		const store = new JsonFileWorkerStore(directory, vi.fn());

		await store.save(worker("worker-1"));

		expect(JSON.parse(await readFile(join(directory, "worker-1.json"), "utf8"))).toEqual(
			worker("worker-1"),
		);
		expect((await readdir(directory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
	});
});

async function createDirectory(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "luna-worker-store-"));
	directories.push(directory);
	return directory;
}

function worker(id: string): Worker {
	return {
		version: 1,
		id,
		title: "title",
		instructions: "instructions",
		worker: {
			name: "standard",
			provider: "openai-codex",
			model: "gpt-6.2-sol",
			thinking: "medium",
		},
		startedBy: {
			label: "system.heartbeat.fired.v1",
			address: { kind: "no_reply", origin: "system.heartbeat.fired.v1" },
		},
		running: false,
		interruptions: 0,
		createdAt: "2026-10-19T00:00:00.000Z",
		updatedAt: "2026-10-19T00:00:00.000Z",
		messages: [],
		lastStop: null,
		sessionId: null,
	};
}
