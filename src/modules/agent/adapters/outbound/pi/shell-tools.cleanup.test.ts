import { describe, expect } from "vitest";

import type { AgentToolResult } from "../../../ports/outbound/agent-session-port";
import {
	TERMINATE_GRACE_MS,
	isAlive,
	parsePids,
	sessionIdOf,
	it,
	waitForExit,
} from "./shell-tools-testing";

describe.concurrent("プロセスの後始末", () => {
	it("disposeでプロセスグループ全体にSIGTERMを送る", async ({ shell }) => {
		await shell.execCommand({
			cmd: "sleep 30 & echo $$ $! > pids; wait",
			login: false,
			yield_time_ms: 250,
		});
		const pids = await shell.readPids("pids");
		expect(pids).toHaveLength(2);
		expect(pids.every((pid) => isAlive(pid))).toBe(true);

		await shell.tools.dispose();

		for (const pid of pids) {
			expect(await waitForExit(pid)).toBe(true);
		}
		const after = await shell.execCommand({ cmd: "true", login: false });
		expect(after.isError).toBe(true);
	});

	it("SIGTERMを無視するグループは猶予の後にSIGKILLで止める", async ({ shell }) => {
		await shell.execCommand({
			cmd: "trap '' TERM; echo $$ > pid; while true; do sleep 0.1; done",
			yield_time_ms: 250,
			login: false,
		});
		// PID のファイルがあれば trap は済んでいる。
		const [pid] = await shell.readPids("pid");
		expect(isAlive(pid ?? 0)).toBe(true);

		const startedAt = Date.now();
		await shell.tools.dispose();

		expect(Date.now() - startedAt).toBeGreaterThanOrEqual(TERMINATE_GRACE_MS * 0.9);
		expect(await waitForExit(pid ?? 0)).toBe(true);
	}, 10_000);

	it("終了済みのコマンドが残したバックグラウンドの子もグループごと止める", async ({ shell }) => {
		const result = await shell.execCommand({ cmd: "sleep 30 & echo $!", login: false });
		const [pid] = parsePids(result);

		expect(result.text).toContain("Process exited with code 0");
		expect(await waitForExit(pid ?? 0)).toBe(true);
	});

	it("同時セッション数が上限に達したら最も長く使われていないセッションを止める", async ({
		shell,
	}) => {
		const tools = shell.createTools({ maxSessions: 2 });
		try {
			// 次を起動する前に PID を読む。上限で止められた後では、まだ書いていない PID を読めない。
			const start = async (name: string): Promise<[AgentToolResult, number]> => {
				const result = await shell.execCommand(
					{ cmd: `echo $$ > ${name}; exec sleep 30`, yield_time_ms: 250, login: false },
					undefined,
					tools,
				);
				const [pid] = await shell.readPids(name);
				return [result, pid ?? 0];
			};
			const [first, firstPid] = await start("first");
			const [, secondPid] = await start("second");
			const [, thirdPid] = await start("third");

			expect(await waitForExit(firstPid)).toBe(true);
			expect(await shell.writeStdin({ session_id: sessionIdOf(first) }, undefined, tools)).toEqual({
				text: `write_stdin failed: Unknown process id ${String(sessionIdOf(first))}`,
				images: [],
				isError: true,
			});
			for (const pid of [secondPid, thirdPid]) {
				expect(isAlive(pid)).toBe(true);
			}
		} finally {
			await tools.dispose();
		}
	});
});
