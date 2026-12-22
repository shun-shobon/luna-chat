import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { cachedClaudeProcessCount, closeClaudeProcesses, runClaudeRequest } from "./claude-cli";
import { toolTurn } from "./prefetch-testing";
import { userFrame } from "./testing";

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
