import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { waitFor } from "../../../../../../shared/testing/wait-for";
import {
	cachedClaudeProcessCount,
	closeClaudeProcesses,
	prepareClaudeProcess,
	runClaudeRequest,
} from "./claude-cli";
import { toolTurn } from "./prefetch-testing";
import { fakeClaude, STREAMING_FAKE, userFrame } from "./testing";

describe("ツール呼び出しの後の先読み", () => {
	it("先読みを待つ間に要求が中断されたら中断として失敗し、用意したプロセスは次の要求で使う", async () => {
		const { common, nextFrames, processCount, replayStarted, releaseReplay } =
			await toolTurn("hold");
		await replayStarted();
		// 再生は合図まで終わらない。終わりを待つ実装なら、ここで中断が返らずテストの時間切れになる。
		await expect(
			runClaudeRequest({ ...common, frames: nextFrames, signal: AbortSignal.timeout(50) }),
		).rejects.toThrow(/aborted|timed? ?out/iu);
		await releaseReplay();
		const next = await runClaudeRequest({ ...common, frames: nextFrames });
		expect(next.message.id).toBe("m_fake");
		expect(await processCount()).toBe(2);
	}, 5_000);

	it("先読みの途中でセッションを閉じたら、再生の終わりを待たずに用意したプロセスを閉じる", async () => {
		const { common, nextFrames, processCount, replayStarted } = await toolTurn("hold");
		await replayStarted();
		await closeClaudeProcesses(common.sessionId);
		expect(cachedClaudeProcessCount()).toBe(0);
		const next = await runClaudeRequest({ ...common, frames: nextFrames });
		expect(next.message.id).toBe("m_fake");
		expect(await processCount()).toBe(3);
	}, 5_000);

	it("要求の途中でセッションが閉じられたら、応答がツール呼び出しでも先読みしない", async () => {
		const { processCount } = await toolTurn(undefined, true);
		await delay(300);
		expect(await processCount()).toBe(1);
		expect(cachedClaudeProcessCount()).toBe(0);
	}, 10_000);

	it("履歴が先読みと違えば、用意したプロセスを捨てて新しいプロセスで受ける", async () => {
		const { common, nextFrames, processCount } = await toolTurn();
		const branched = await runClaudeRequest({
			...common,
			frames: [{ ...userFrame("other"), shouldQuery: false }, ...nextFrames.slice(1)],
		});
		expect(branched.message.id).toBe("m_fake");
		expect(await processCount()).toBe(3);
	}, 10_000);
});

describe("要求より先の用意", () => {
	it("最初の要求も、会話の続きの要求も、用意したプロセスで受ける", async () => {
		const { common, frameLog, processCount } = await preparation();

		prepareClaudeProcess({ ...common, frames: [] });
		prepareClaudeProcess({ ...common, frames: [] });
		await waitFor(async () => expect(await processCount()).toBe(1));
		const first = await runClaudeRequest({ ...common, frames: [userFrame("one")] });
		expect(first.message.id).toBe("m_fake");
		expect(await processCount()).toBe(1);

		// 温まったプロセスが期限で消えた後に、履歴を流したプロセスを用意する。
		await closeClaudeProcesses(common.sessionId);
		const history = [
			userFrame("one"),
			{
				type: "assistant",
				message: { role: "assistant", content: first.message.content },
			} as const,
		];
		prepareClaudeProcess({ ...common, frames: history });
		const second = await runClaudeRequest({
			...common,
			frames: [{ ...userFrame("one"), shouldQuery: false }, ...history.slice(1), userFrame("two")],
		});

		expect(second.message.id).toBe("m_fake");
		expect(await processCount()).toBe(2);
		expect((await frameLog()).map((line) => line.split(" ")[1])).toEqual([
			"user:text",
			"user:replay:text",
			"assistant:text",
			"user:text",
		]);
	}, 10_000);

	it("用意した後に条件が変わったら、捨てて新しいプロセスで受ける", async () => {
		const { common, processCount } = await preparation();
		prepareClaudeProcess({ ...common, frames: [] });
		await waitFor(async () => expect(await processCount()).toBe(1));

		await runClaudeRequest({
			...common,
			systemPrompt: "other",
			env: { ...common.env, EXPECTED_SYSTEM_PROMPT: "other" },
			frames: [userFrame("one")],
		});

		expect(await processCount()).toBe(2);
	}, 10_000);

	it("使わないままセッションを閉じたら、用意したプロセスを残さない", async () => {
		const { common, processCount } = await preparation();
		prepareClaudeProcess({ ...common, frames: [] });
		await waitFor(async () => expect(await processCount()).toBe(1));

		await closeClaudeProcesses(common.sessionId);

		expect(cachedClaudeProcessCount()).toBe(0);
	}, 10_000);
});

async function preparation() {
	const fake = await fakeClaude(STREAMING_FAKE);
	const processLog = join(fake.root, "processes.log");
	const frameLog = join(fake.root, "frames.log");
	const lines = async (path: string): Promise<readonly string[]> =>
		(await readFile(path, "utf8")).trim().split("\n");
	return {
		common: {
			model: "claude-sonnet-5-5",
			cwd: fake.root,
			systemPrompt: "system",
			manifest: [],
			extraBody: { tools: [] },
			env: {
				...fake.env,
				EXPECTED_CWD: fake.root,
				EXPECTED_SYSTEM_PROMPT: "system",
				PROCESS_LOG: processLog,
				FRAME_LOG: frameLog,
			},
			timeoutMs: 10_000,
			sessionId: "prepared-before-request",
		},
		frameLog: async () => await lines(frameLog),
		processCount: async () => (await lines(processLog)).length,
	};
}
