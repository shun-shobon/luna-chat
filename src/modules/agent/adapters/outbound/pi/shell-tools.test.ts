import { mkdir, readdir, rmdir } from "node:fs/promises";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { describe, expect } from "vitest";

import {
	HEADER_PATTERN,
	isAlive,
	outputOf,
	sessionIdOf,
	it,
	waitForExit,
} from "./shell-tools-testing";

describe.concurrent("exec_command", () => {
	it("すぐ終わるコマンドは終了コード0と出力を返す", async ({ shell }) => {
		const result = await shell.execCommand({ cmd: "echo hello", login: false });

		expect(result.isError).toBe(false);
		expect(result.images).toEqual([]);
		expect(result.text).toMatch(HEADER_PATTERN);
		expect(result.text).toMatch(
			/\nProcess exited with code 0\nOriginal token count: 2\nOutput:\nhello\n$/u,
		);
		expect(result.text).not.toContain("session ID");
	});

	it("非0終了はエラー扱いにせず終了コードと標準エラーを返す", async ({ shell }) => {
		const result = await shell.execCommand({ cmd: "echo oops >&2; exit 3", login: false });

		expect(result.isError).toBe(false);
		expect(result.text).toContain("Process exited with code 3");
		expect(outputOf(result)).toBe("oops\n");
	});

	it("workdirを省くとcwd、相対パスならcwd基準で解決する", async ({ shell }) => {
		await mkdir(path.join(shell.workspace, "sub"));

		const fromCwd = await shell.execCommand({ cmd: "pwd -P", login: false });
		const fromSub = await shell.execCommand({ cmd: "pwd -P", workdir: "sub", login: false });

		expect(outputOf(fromCwd)).toBe(`${shell.workspace}\n`);
		expect(outputOf(fromSub)).toBe(`${path.join(shell.workspace, "sub")}\n`);
	});

	it("cdした先を次のコマンドへ引き継ぎ、移った時だけ結果に示す", async ({ shell }) => {
		const sub = path.join(shell.workspace, "sub's dir");
		await mkdir(sub);

		const moved = await shell.execCommand({ cmd: `cd "sub's dir"; exit 0`, login: false });
		const next = await shell.execCommand({ cmd: "pwd -P", login: false });
		const relative = await shell.execCommand({ cmd: "pwd -P", workdir: "..", login: false });
		const after = await shell.execCommand({ cmd: "pwd -P" });
		const background = await shell.startBackground({ cmd: "pwd -P" });

		expect(moved.text).toContain(`\nWorking directory is now ${sub}\n`);
		expect(next.text).not.toContain("Working directory");
		expect(outputOf(next)).toBe(`${sub}\n`);
		expect(outputOf(relative)).toBe(`${shell.workspace}\n`);
		expect(outputOf(after)).toContain(`${sub}\n`);
		await expect(shell.nextExit()).resolves.toMatchObject({
			id: background.id,
			output_tail: `${sub}\n`,
		});
		await expect(readdir(path.join(shell.workspace, "scratch"))).resolves.toEqual([
			"background",
			"cwd",
		]);
	});

	it.for([
		["失敗したコマンド", { cmd: "cd sub && false" }],
		["workdirを指定したコマンド", { cmd: "cd sub", workdir: "." }],
		["サブシェルの中", { cmd: "(cd sub)" }],
	] as const)("%sのcdは引き継がない", async ([, args], { shell }) => {
		await mkdir(path.join(shell.workspace, "sub"));

		const result = await shell.execCommand({ login: false, ...args });
		const next = await shell.execCommand({ cmd: "pwd -P", login: false });

		expect(result.text).not.toContain("Working directory");
		expect(outputOf(next)).toBe(`${shell.workspace}\n`);
	});

	it("続きをwrite_stdinで受け取ったコマンドのcdも引き継ぐ", async ({ shell }) => {
		await mkdir(path.join(shell.workspace, "sub"));

		const running = await shell.execCommand({
			cmd: "cd sub; read -r line",
			tty: true,
			yield_time_ms: 0,
			login: false,
		});
		const sessionId = sessionIdOf(running);
		await shell.writeStdin({ session_id: sessionId, chars: "\n", yield_time_ms: 10_000 });
		const next = await shell.execCommand({ cmd: "pwd -P", login: false });

		expect(outputOf(next)).toBe(`${path.join(shell.workspace, "sub")}\n`);
	});

	it("並行して動いた、移動しないコマンドはcdを打ち消さない", async ({ shell }) => {
		await mkdir(path.join(shell.workspace, "sub"));

		await Promise.all([
			shell.execCommand({ cmd: "while [ ! -e scratch/cwd ]; do sleep 0.01; done", login: false }),
			shell.execCommand({ cmd: "cd sub", login: false }),
		]);
		const next = await shell.execCommand({ cmd: "pwd -P", login: false });

		expect(outputOf(next)).toBe(`${path.join(shell.workspace, "sub")}\n`);
	});

	it("開き直したセッションは、前に移った作業ディレクトリから続ける", async ({ shell }) => {
		await mkdir(path.join(shell.workspace, "sub"));
		await shell.execCommand({ cmd: "cd sub", login: false });

		const reopened = shell.createTools();
		try {
			const result = await shell.execCommand({ cmd: "pwd -P", login: false }, undefined, reopened);
			expect(outputOf(result)).toBe(`${path.join(shell.workspace, "sub")}\n`);
		} finally {
			await reopened.dispose();
		}
	});

	it("作業ディレクトリが消えていたら実行せずに知らせ、次からワークスペースで実行する", async ({
		shell,
	}) => {
		const sub = path.join(shell.workspace, "sub");
		await mkdir(sub);
		await shell.execCommand({ cmd: "cd sub", login: false });
		await rmdir(sub);

		const failed = await shell.execCommand({ cmd: "echo ran", login: false });
		const next = await shell.execCommand({ cmd: "pwd -P", login: false });

		expect(failed.isError).toBe(true);
		expect(failed.text).toContain(`Working directory ${sub} no longer exists`);
		expect(outputOf(next)).toBe(`${shell.workspace}\n`);
	});

	it("存在しないworkdirはエラー結果を返す", async ({ shell }) => {
		const result = await shell.execCommand({ cmd: "true", workdir: "missing", login: false });

		expect(result.isError).toBe(true);
		expect(result.text).toContain("exec_command failed: Failed to create unified exec process");
	});

	it("既定でログインシェルとして起動し、login=falseで外せる", async ({ shell }) => {
		const script = "shopt -q login_shell && echo login || echo nologin";

		const login = await shell.execCommand({ cmd: script });
		const noLogin = await shell.execCommand({ cmd: script, login: false });

		expect(outputOf(login)).toContain("login\n");
		expect(outputOf(login)).not.toContain("nologin");
		expect(outputOf(noLogin)).toBe("nologin\n");
	});

	it("Codexと同じ非対話向けの環境変数を上書きし、渡された環境変数は引き継ぐ", async ({ shell }) => {
		const tools = shell.createTools({ env: { PATH: process.env["PATH"], FOO: "bar" } });
		try {
			const result = await shell.execCommand(
				{ cmd: "echo $FOO $TERM $PAGER $NO_COLOR", login: false },
				undefined,
				tools,
			);
			expect(outputOf(result)).toBe("bar dumb cat 1\n");
		} finally {
			await tools.dispose();
		}
	});

	it("tty省略時は標準入力が閉じている", async ({ shell }) => {
		const result = await shell.execCommand({ cmd: "cat; echo done", login: false });

		expect(result.text).toContain("Process exited with code 0");
		expect(outputOf(result)).toBe("done\n");
	});

	it("yield_time_msを過ぎてもプロセスが続くならsession IDを返して生かしておく", async ({
		shell,
	}) => {
		const startedAt = Date.now();
		const result = await shell.execCommand({
			cmd: "echo start; sleep 1; echo end",
			yield_time_ms: 0,
			login: false,
		});

		expect(Date.now() - startedAt).toBeLessThan(900);
		expect(result.isError).toBe(false);
		expect(result.text).not.toContain("Process exited");

		const polled = await shell.writeStdin({ session_id: sessionIdOf(result) });

		expect(polled.isError).toBe(false);
		expect(polled.text).toContain("Process exited with code 0");
		expect(polled.text).not.toContain("session ID");
		// 負荷が高いと start も待ちの後に届くため、2回に分かれた出力をつないで確かめる。
		expect(outputOf(result) + outputOf(polled)).toBe("start\nend\n");
	});

	it("不正な引数はisErrorで返しプロセスを起動しない", async ({ shell }) => {
		for (const argumentsValue of [
			{},
			{ cmd: 1 },
			{ cmd: "true", yield_time_ms: -1 },
			{ cmd: "true", tty: "yes" },
			"echo hi",
		]) {
			const result = await shell.execCommand(argumentsValue);
			expect(result.isError).toBe(true);
			expect(result.text).toMatch(/^failed to parse function arguments: /u);
		}
	});

	it("収集上限を超えた出力は先頭と末尾を残し、省略したバイト数を示す", async ({ shell }) => {
		const result = await shell.execCommand({
			cmd: "printf 'HEAD\\n'; head -c 2097152 /dev/zero | tr '\\0' 'x'; printf '\\nTAIL\\n'",
			login: false,
		});
		const totalBytes = 5 + 2_097_152 + 6;
		const output = outputOf(result);

		expect(result.text).toContain(`Original token count: ${String(Math.ceil(totalBytes / 4))}`);
		expect(
			output.startsWith(
				`Warning: truncated output (original token count: ${String(Math.ceil(totalBytes / 4))})\n... ${String(totalBytes - 1024 * 1024)} bytes omitted ...\n\nHEAD\n`,
			),
		).toBe(true);
		expect(output).toMatch(/x…\d+ tokens truncated…x/u);
		expect(output.endsWith("x\nTAIL\n")).toBe(true);
	});

	it("max_output_tokensを超える出力は中央を切り詰める", async ({ shell }) => {
		const result = await shell.execCommand({
			cmd: "head -c 100000 /dev/zero | tr '\\0' 'a'",
			max_output_tokens: 100,
			login: false,
		});

		expect(outputOf(result)).toBe(
			`Warning: truncated output (original token count: 25000)\nTotal output lines: 1\n\n${"a".repeat(200)}…24900 tokens truncated…${"a".repeat(200)}`,
		);
	});

	it("AbortSignalで待機を打ち切り、Codexと同じくプロセスは生かしたままsession IDを返す", async ({
		shell,
	}) => {
		const controller = new AbortController();
		const running = shell.execCommand(
			{ cmd: "echo $$ > pid; exec sleep 30", login: false },
			controller.signal,
		);
		const [pid] = await shell.readPids("pid");
		const startedAt = Date.now();
		controller.abort();
		const result = await running;

		expect(Date.now() - startedAt).toBeLessThan(500);
		const sessionId = sessionIdOf(result);
		expect(isAlive(pid ?? 0)).toBe(true);

		const pollController = new AbortController();
		const polling = shell.writeStdin({ session_id: sessionId }, pollController.signal);
		await delay(100);
		pollController.abort();
		const polled = await polling;
		expect(polled.text).toContain(`Process running with session ID ${String(sessionId)}`);

		await shell.tools.dispose();
		expect(await waitForExit(pid ?? 0)).toBe(true);
	}, 10_000);
});

describe.concurrent("write_stdin", () => {
	it("tty=trueなら標準入力へ書き込み、増えた出力を返す", async ({ shell }) => {
		const started = await shell.execCommand({
			cmd: 'for _ in 1 2; do IFS= read -r line; echo "got:$line"; done',
			tty: true,
			yield_time_ms: 250,
			login: false,
		});
		const sessionId = sessionIdOf(started);

		const first = await shell.writeStdin({ session_id: sessionId, chars: "alpha\n" });
		const second = await shell.writeStdin({
			session_id: sessionId,
			chars: "beta\n",
			yield_time_ms: 4_000,
		});

		expect(first.text).toContain(`Process running with session ID ${String(sessionId)}`);
		expect(second.text).toContain("Process exited with code 0");
		// 負荷が高いと got:alpha も待ちの後に届くため、2回に分かれた出力をつないで確かめる。
		expect(outputOf(first) + outputOf(second)).toBe("got:alpha\ngot:beta\n");
	});

	it("Ctrl-Cはプロセスグループへ SIGINT を送る", async ({ shell }) => {
		const started = await shell.execCommand({
			cmd: "trap 'echo INT-TRAP; exit 42' INT; echo $$ > pid; while true; do sleep 0.1; done",
			yield_time_ms: 250,
			login: false,
		});
		// PID のファイルがあれば trap は済んでいる。
		await shell.readPids("pid");

		const interrupted = await shell.writeStdin({
			session_id: sessionIdOf(started),
			chars: "\u0003",
			yield_time_ms: 4_000,
		});

		expect(interrupted.text).toContain("Process exited with code 42");
		expect(outputOf(interrupted)).toBe("INT-TRAP\n");
	});

	it("標準入力を読まないプロセスへの大きな書き込みでもyield_time_msで戻る", async ({ shell }) => {
		const started = await shell.execCommand({
			cmd: "sleep 30",
			tty: true,
			yield_time_ms: 250,
			login: false,
		});
		const sessionId = sessionIdOf(started);

		const startedAt = Date.now();
		const result = await shell.writeStdin({
			session_id: sessionId,
			chars: "x".repeat(1024 * 1024),
			yield_time_ms: 300,
		});

		expect(Date.now() - startedAt).toBeLessThan(1_000);
		expect(result.text).toContain(`Process running with session ID ${String(sessionId)}`);
	});

	it("tty=falseのセッションへの書き込みはCodexと同じエラーを返す", async ({ shell }) => {
		const started = await shell.execCommand({ cmd: "sleep 30", yield_time_ms: 250, login: false });

		const result = await shell.writeStdin({ session_id: sessionIdOf(started), chars: "x" });

		expect(result).toEqual({
			text: "write_stdin failed: stdin is closed for this session; rerun exec_command with tty=true to keep stdin open",
			images: [],
			isError: true,
		});
	});

	it("終了を返した後のsession IDは不明なIDとして扱う", async ({ shell }) => {
		const started = await shell.execCommand({
			cmd: "read -r line; echo $line",
			tty: true,
			yield_time_ms: 250,
			login: false,
		});
		const sessionId = sessionIdOf(started);

		const finished = await shell.writeStdin({
			session_id: sessionId,
			chars: "bye\n",
			yield_time_ms: 1_000,
		});
		const after = await shell.writeStdin({ session_id: sessionId, chars: "" });

		expect(finished.text).toContain("Process exited with code 0");
		expect(outputOf(finished)).toBe("bye\n");
		expect(after).toEqual({
			text: `write_stdin failed: Unknown process id ${String(sessionId)}`,
			images: [],
			isError: true,
		});
	});

	it("不正な引数はisErrorで返す", async ({ shell }) => {
		for (const argumentsValue of [
			{},
			{ session_id: "1" },
			{ session_id: 1.5 },
			{ session_id: 1, chars: 1 },
		]) {
			const result = await shell.writeStdin(argumentsValue);
			expect(result.isError).toBe(true);
			expect(result.text).toMatch(/^failed to parse function arguments: /u);
		}
	});
});

describe.concurrent("ツール定義", () => {
	it("Codexと同じ名前と必須引数に、バックグラウンド実行の停止を加えて公開する", ({ shell }) => {
		expect(
			shell.tools.tools.map((candidate) => [candidate.name, candidate.parameters["required"]]),
		).toEqual([
			["exec_command", ["cmd"]],
			["write_stdin", ["session_id"]],
			["stop_background", ["id"]],
		]);
	});
});
