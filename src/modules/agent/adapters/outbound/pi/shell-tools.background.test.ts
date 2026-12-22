import { readFile } from "node:fs/promises";
import * as path from "node:path";

import { describe, expect } from "vitest";

import { waitFor } from "../../../../../shared/testing/wait-for";
import { isAlive, it, waitForExit } from "./shell-tools-testing";

describe.concurrent("バックグラウンド実行", () => {
	it("すぐidと出力ファイルを返し、終了したら出力の末尾と終了コードを通知する", async ({
		shell,
	}) => {
		const started = await shell.startBackground({
			cmd: "echo out; sleep 0.2; echo err >&2; exit 3",
		});

		expect(started.id).toMatch(/^bg-[0-9a-f]{8}$/u);
		expect(started.output_path).toBe(
			path.join(shell.workspace, "scratch", "background", `${started.id}.log`),
		);
		expect(shell.tools.background.count()).toBe(1);
		const exit = await shell.nextExit();

		expect(exit).toEqual({
			id: started.id,
			command: "echo out; sleep 0.2; echo err >&2; exit 3",
			reason: "exited",
			exit_code: 3,
			started_at: expect.any(String),
			ended_at: expect.any(String),
			output_path: started.output_path,
			output_tail: "out\nerr\n",
		});
		await expect(readFile(started.output_path, "utf8")).resolves.toBe("out\nerr\n");
		expect(shell.tools.background.count()).toBe(0);
		expect(shell.stops).toBe(0);
	});

	it("出力の末尾は8KiBまでにし、文字の途中から始めない", async ({ shell }) => {
		await shell.startBackground({ cmd: "for i in $(seq 1 4000); do printf 'あ'; done" });

		const { output_tail: tail } = await shell.nextExit();

		expect(Buffer.byteLength(tail)).toBeLessThanOrEqual(8 * 1024);
		expect(Buffer.byteLength(tail)).toBeGreaterThan(8 * 1024 - 3);
		expect(tail).toMatch(/^あ+$/u);
	});

	it("timeout_secondsを過ぎたらグループごと止めてtimed_outで通知する", async ({ shell }) => {
		await shell.startBackground({ cmd: "sleep 30", timeout_seconds: 1 });

		const exit = await shell.nextExit();

		expect(exit).toMatchObject({ reason: "timed_out", exit_code: 143 });
	});

	it("起動できなければ失敗を返し、動いているプロセスに数えない", async ({ shell }) => {
		const result = await shell.execCommand({
			cmd: "true",
			workdir: "missing",
			run_in_background: true,
		});

		expect(result.isError).toBe(true);
		expect(result.text).toContain("exec_command failed: Failed to create background process");
		expect(shell.tools.background.count()).toBe(0);
	});

	it("終了したコマンドが残した子もグループごと止めてから通知する", async ({ shell }) => {
		await shell.startBackground({ cmd: "sleep 30 & echo $!" });

		const exit = await shell.nextExit();

		expect(isAlive(Number(exit.output_tail.trim()))).toBe(false);
	});

	it("stop_backgroundは通知せずに止め、動いていないIDは失敗にする", async ({ shell }) => {
		const started = await shell.startBackground({ cmd: "sleep 30" });

		await expect(shell.stopBackground(started.id)).resolves.toEqual({
			text: `Stopped background process ${started.id}`,
			images: [],
			isError: false,
		});
		await waitFor(() => expect(shell.stops).toBe(1));
		expect(shell.tools.background.count()).toBe(0);
		expect(shell.exits).toEqual([]);
		await expect(shell.stopBackground(started.id)).resolves.toEqual({
			text: `stop_background failed: No running background process ${started.id}`,
			images: [],
			isError: true,
		});
	});

	it("終了して後片付け中のIDはstop_backgroundで止められず、通知も消えない", async ({ shell }) => {
		const started = await shell.startBackground({
			cmd: "trap '' TERM; echo $$ > pid; sleep 30 & exit 0",
		});
		const [pid] = await shell.readPids("pid");
		// 親の sh が終われば、TERM を無視する子が残ったまま後片付けに入る。
		expect(await waitForExit(pid ?? 0)).toBe(true);

		await expect(shell.stopBackground(started.id)).resolves.toMatchObject({ isError: true });
		const exit = await shell.nextExit();

		expect(exit).toMatchObject({ id: started.id, reason: "exited", exit_code: 0 });
		expect(shell.stops).toBe(0);
	});

	it("stopAllとdisposeは通知せずに止める", async ({ shell }) => {
		await shell.startBackground({ cmd: "sleep 30" });
		await shell.tools.background.stopAll();
		await waitFor(() => expect(shell.stops).toBe(1));

		const disposed = shell.createTools();
		const started = await shell.startBackground({ cmd: "echo $$; exec sleep 30" }, disposed);
		await waitFor(async () =>
			expect(await readFile(started.output_path, "utf8")).toMatch(/^\d+\n$/u),
		);
		const pid = Number((await readFile(started.output_path, "utf8")).trim());
		await disposed.dispose();

		expect(await waitForExit(pid)).toBe(true);
		await waitFor(() => expect(shell.stops).toBe(2));
		expect(shell.exits).toEqual([]);
	});

	it.for<[string, Record<string, unknown>, string]>([
		[
			"ttyとの組み合わせ",
			{ cmd: "true", run_in_background: true, tty: false },
			"exec_command failed: run_in_background cannot be combined with tty, yield_time_ms, or max_output_tokens",
		],
		[
			"yield_time_msとの組み合わせ",
			{ cmd: "true", run_in_background: true, yield_time_ms: 250 },
			"exec_command failed: run_in_background cannot be combined with tty, yield_time_ms, or max_output_tokens",
		],
		[
			"max_output_tokensとの組み合わせ",
			{ cmd: "true", run_in_background: true, max_output_tokens: 10 },
			"exec_command failed: run_in_background cannot be combined with tty, yield_time_ms, or max_output_tokens",
		],
		[
			"run_in_backgroundのないtimeout_seconds",
			{ cmd: "true", timeout_seconds: 10 },
			"exec_command failed: timeout_seconds requires run_in_background",
		],
	])("%sはisErrorで返して起動しない", async ([, argumentsValue, text], { shell }) => {
		await expect(shell.execCommand(argumentsValue)).resolves.toEqual({
			text,
			images: [],
			isError: true,
		});
		expect(shell.tools.background.count()).toBe(0);
	});

	it("範囲外のtimeout_secondsは引数の検証で失敗する", async ({ shell }) => {
		const result = await shell.execCommand({
			cmd: "true",
			run_in_background: true,
			timeout_seconds: 7_201,
		});

		expect(result.isError).toBe(true);
		expect(result.text).toContain("failed to parse function arguments");
	});
});
