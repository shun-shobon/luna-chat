import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ChokidarFileWatcher } from "./chokidar-file-watcher";

const directories: string[] = [];

afterEach(async () => {
	await Promise.all(directories.splice(0).map(async (path) => await rm(path, { recursive: true })));
});

describe("ChokidarFileWatcher", () => {
	it("ready待機中のcloseでstartを失敗させる", async () => {
		const directory = await mkdtemp(join(tmpdir(), "luna-schedule-watcher-"));
		directories.push(directory);
		const schedulePath = join(directory, "cron.toml");
		await writeFile(schedulePath, "");
		const onChange = vi.fn();
		const watcher = new ChokidarFileWatcher(schedulePath);
		const starting = watcher.start({ onChange, onError: vi.fn() });

		const closing = watcher.close();

		await expect(starting).rejects.toThrow("closed before becoming ready");
		await closing;
		expect(onChange).not.toHaveBeenCalled();
	});
});
