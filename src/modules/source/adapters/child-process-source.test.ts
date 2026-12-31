import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, test as base } from "vitest";

import { ChildProcessSource } from "./child-process-source";

const test = base.extend<{ cwd: string }>({
	cwd: async ({ task: _task }, use) => {
		const directory = await mkdtemp(join(tmpdir(), "luna-source-"));
		await use(directory);
		await rm(directory, { recursive: true, force: true });
	},
});

describe.concurrent("ChildProcessSource", () => {
	test("作業ディレクトリと環境を渡し、閉じた標準入力で実行して行を渡す", async ({
		cwd,
		expect,
	}) => {
		const run = start({ cwd, environment: { ...process.env, SOURCE_VALUE: "kept" } }, [
			"pwd",
			'echo "$SOURCE_VALUE"',
			"cat",
			"printf last",
		]);

		await expect(run.process.exited).resolves.toEqual({ failure: null, stderr: "" });
		expect(run.process.pid).toBeGreaterThan(0);
		expect(run.lines).toEqual([await realpath(cwd), "kept", "last"]);
	});

	test("プログラムが終わる前に、書かれた行を渡す", async ({ cwd, expect }) => {
		const run = start({ cwd }, ["echo ready", "sleep 30"]);

		await run.firstLine;
		expect(run.lines).toEqual(["ready"]);
		run.process.stop();

		await expect(run.process.exited).resolves.toMatchObject({ failure: "terminated by SIGTERM" });
	});

	test("0以外の終了コードを、標準エラー出力の末尾とともに返す", async ({ cwd, expect }) => {
		const run = start({ cwd }, ["printf '%03000d' 0 >&2", "echo failed >&2", "exit 3"]);

		const exit = await run.process.exited;

		expect(exit.failure).toBe("exited with code 3");
		expect(exit.stderr).toHaveLength(2_000);
		expect(exit.stderr.endsWith("0failed\n")).toBe(true);
	});

	test("止める時に、終わるまでに書かれた行を渡す", async ({ cwd, expect }) => {
		const run = start({ cwd }, [
			"trap 'echo bye; exit 0' TERM",
			"echo ready",
			"while :; do sleep 0.05; done",
		]);
		await run.firstLine;

		run.process.stop();

		await expect(run.process.exited).resolves.toMatchObject({ failure: null });
		expect(run.lines).toEqual(["ready", "bye"]);
	});

	test("SIGTERMを無視するプログラムは、猶予の後にプロセスグループごと止める", async ({
		cwd,
		expect,
	}) => {
		const run = start({ cwd, killGraceMs: 100 }, ["trap '' TERM", "echo ready", "sleep 30; :"]);
		await run.firstLine;

		run.process.stop();

		await expect(run.process.exited).resolves.toMatchObject({ failure: "terminated by SIGKILL" });
	});

	test("起動できなければ、例外にせず失敗として返す", async ({ cwd, expect }) => {
		const missing = start({ cwd: join(cwd, "missing") }, ["echo ready"]);
		expect(missing.process.pid).toBeNull();
		await expect(missing.process.exited).resolves.toMatchObject({
			failure: expect.stringContaining("could not start"),
		});

		const malformed = start({ cwd }, ["echo \0"]);
		await expect(malformed.process.exited).resolves.toMatchObject({
			failure: expect.stringContaining("could not start"),
		});
		malformed.process.stop();
	});
});

function start(
	input: Readonly<{ cwd: string; environment?: NodeJS.ProcessEnv; killGraceMs?: number }>,
	script: readonly string[],
) {
	const lines: string[] = [];
	const firstLine = Promise.withResolvers<void>();
	const source = new ChildProcessSource({
		cwd: input.cwd,
		environment: input.environment ?? process.env,
		killGraceMs: input.killGraceMs ?? 5_000,
	});
	return {
		firstLine: firstLine.promise,
		lines,
		process: source.start(script.join("\n"), {
			onLine: (line) => {
				lines.push(line);
				firstLine.resolve();
			},
			onOversizedLine: () => lines.push("<oversized>"),
		}),
	};
}
