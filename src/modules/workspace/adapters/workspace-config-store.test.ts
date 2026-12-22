import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { waitFor } from "../../../shared/testing/wait-for";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { WorkspaceConfig } from "../domain/workspace-config";
import { parseWorkspaceConfig } from "./config-toml";
import { WorkspaceConfigStore } from "./workspace-config-store";

const MEMORY = '[memory]\nenabled = true\nmaintenance_cron = "0 4 * * *"\n';
const paths: string[] = [];

afterEach(async () => {
	vi.useRealTimers();
	await Promise.all(
		paths.splice(0).map(async (path) => await rm(path, { recursive: true, force: true })),
	);
});

describe("WorkspaceConfigStore", () => {
	it("変更の知らせが続いても待ってから1回だけ読み直し、置き換えた前後の設定を知らせる", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const harness = await createHarness(MEMORY);
		await harness.store.start(harness.hooks);

		await writeFile(harness.path, `${MEMORY}[discord]\ndebounce_ms = 1000\n`);
		harness.watcher.change();
		await vi.advanceTimersByTimeAsync(200);
		harness.watcher.change();
		await vi.advanceTimersByTimeAsync(249);
		expect(harness.hooks.validate).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await waitFor(() => expect(harness.hooks.onChange).toHaveBeenCalledOnce());

		expect(harness.hooks.validate).toHaveBeenCalledOnce();
		expect(harness.hooks.onChange).toHaveBeenCalledWith(harness.initial, harness.store.current);
		expect(harness.store.current.discord.debounceMs).toBe(1_000);
		expect(harness.logger.entries).toEqual([
			{
				level: "info",
				event: "workspace.config_reloaded",
				context: {},
				details: { path: harness.path },
			},
		]);
	});

	it.each([
		["不正なTOML", "[memory\n"],
		["項目の誤り", `${MEMORY}[discord]\ndebounce_ms = 0\n`],
	])("%sなら直前の設定のまま動き、エラーを記録する", async (_label, source) => {
		const harness = await createHarness(MEMORY);
		await harness.store.start(harness.hooks);

		await writeFile(harness.path, source);
		await harness.store.reload();

		expect(observe(harness)).toEqual(unchanged(harness));
	});

	it("追加の検証が通らなければ、直前の設定のまま動き、エラーを記録する", async () => {
		const harness = await createHarness(MEMORY);
		harness.hooks.validate.mockImplementation(() => {
			throw new Error("models.conversation: unknown model");
		});
		await harness.store.start(harness.hooks);

		await writeFile(harness.path, `${MEMORY}[discord]\ndebounce_ms = 1000\n`);
		await harness.store.reload();

		expect(observe(harness)).toEqual(unchanged(harness));
	});

	it("ファイルが消えたら、直前の設定のまま動き、エラーを記録する", async () => {
		const harness = await createHarness(MEMORY);
		await harness.store.start(harness.hooks);

		await rm(harness.path);
		await harness.store.reload();

		expect(observe(harness)).toEqual(unchanged(harness));
	});

	it("書き方だけが変わり内容が同じなら何もしない", async () => {
		const harness = await createHarness(MEMORY);
		await harness.store.start(harness.hooks);

		await writeFile(harness.path, `# コメント\n${MEMORY}\n[discord]\n`);
		await harness.store.reload();

		expect(harness.hooks.onChange).not.toHaveBeenCalled();
		expect(harness.logger.entries).toEqual([]);
	});

	it("閉じた後は変更を知らされても読み直さない", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const harness = await createHarness(MEMORY);
		await harness.store.start(harness.hooks);
		harness.watcher.change();

		await harness.store.close();
		await writeFile(harness.path, `${MEMORY}[discord]\ndebounce_ms = 1000\n`);
		harness.watcher.change();
		await vi.advanceTimersByTimeAsync(250);
		await harness.store.reload();

		expect(harness.watcher.close).toHaveBeenCalledOnce();
		expect(harness.hooks.validate).not.toHaveBeenCalled();
		expect(harness.store.current).toBe(harness.initial);
	});

	it("監視のエラーを記録する", async () => {
		const harness = await createHarness(MEMORY);
		await harness.store.start(harness.hooks);
		const failure = new Error("watch failed");

		harness.watcher.fail(failure);

		expect(harness.logger.entries).toEqual([
			{
				level: "error",
				event: "workspace.config_watcher_failed",
				context: {},
				details: { error: failure },
			},
		]);
	});

	it("書き換えは検証済みのファイルから読んだ設定に行い、書き込んだ設定をすぐ適用する", async () => {
		const harness = await createHarness(MEMORY);
		await harness.store.start(harness.hooks);
		await writeFile(harness.path, `${MEMORY}[discord]\nallow_dm = false\n`);

		const changed = await harness.store.update((config) => {
			config.discord.allowedChannelIds = ["100"];
			return true;
		});

		expect(changed).toBe(true);
		expect(harness.store.current.discord).toMatchObject({
			allowDm: false,
			allowedChannelIds: ["100"],
		});
		expect(harness.hooks.onChange).toHaveBeenCalledOnce();
	});

	it("追加の検証が通らないファイルは書き換えず、失敗を返す", async () => {
		const harness = await createHarness(MEMORY);
		harness.hooks.validate.mockImplementation(() => {
			throw new Error("models.conversation: unknown model");
		});
		await harness.store.start(harness.hooks);
		const change = vi.fn(() => true);

		await expect(harness.store.update(change)).rejects.toThrow("unknown model");

		expect(change).not.toHaveBeenCalled();
		expect(harness.store.current).toBe(harness.initial);
	});

	it("開始前の書き換えは失敗する", async () => {
		const harness = await createHarness(MEMORY);

		await expect(harness.store.update(() => true)).rejects.toThrow("not started");
	});
});

async function createHarness(source: string) {
	const directory = await mkdtemp(join(tmpdir(), "luna-config-store-"));
	paths.push(directory);
	const path = join(directory, "config.toml");
	await writeFile(path, source);
	const initial = parseWorkspaceConfig(source);
	const logger = createRecordingLogger();
	const watcher = createWatcher();
	const hooks = {
		validate: vi.fn<(config: WorkspaceConfig) => void>(),
		onChange: vi.fn<(previous: WorkspaceConfig, next: WorkspaceConfig) => void>(),
	};
	const store = new WorkspaceConfigStore({
		initial,
		logger,
		path,
		reloadDebounceMs: 250,
		watcher,
	});
	return { hooks, initial, logger, path, store, watcher };
}

function createWatcher() {
	let listeners: { onChange: () => void; onError: (error: unknown) => void } | undefined;
	const required = () => {
		if (listeners === undefined) throw new Error("Watcher is not started");
		return listeners;
	};
	return {
		start: vi.fn(async (input: { onChange: () => void; onError: (error: unknown) => void }) => {
			listeners = input;
		}),
		close: vi.fn(async () => undefined),
		change: () => required().onChange(),
		fail: (error: unknown) => required().onError(error),
	};
}

function observe(harness: Awaited<ReturnType<typeof createHarness>>) {
	return {
		current: harness.store.current,
		onChangeCalls: harness.hooks.onChange.mock.calls.length,
		logs: harness.logger.entries,
	};
}

function unchanged(harness: Awaited<ReturnType<typeof createHarness>>) {
	return {
		current: harness.initial,
		onChangeCalls: 0,
		logs: [
			{
				level: "error",
				event: "workspace.config_reload_failed",
				context: {},
				details: { error: expect.any(Error), path: harness.path },
			},
		],
	};
}
