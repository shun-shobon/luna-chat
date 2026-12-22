import { describe, expect, it } from "vitest";

import { cachedClaudeProcessCount, runClaudeRequest } from "./claude-cli";
import { toolTurn } from "./prefetch-testing";

describe("ツール呼び出しの後の先読みの失敗", () => {
	it.each([
		["拒んだ", "reject", undefined],
		["時間内に返さなかった", "hang", 1_500],
	] as const)(
		"Claude Code が先読みの再生を%sら、次の要求は新しいプロセスで履歴を流して受ける",
		async (_label, mode, timeoutMs) => {
			const { common, nextFrames, processCount } = await toolTurn(mode, false, timeoutMs);
			const next = await runClaudeRequest({ ...common, frames: nextFrames });
			expect(next.message.id).toBe("m_fake");
			expect(await processCount()).toBe(3);
			expect(cachedClaudeProcessCount()).toBe(1);
		},
		10_000,
	);
});
