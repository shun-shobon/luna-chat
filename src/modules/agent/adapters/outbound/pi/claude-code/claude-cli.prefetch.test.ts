import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import { cachedClaudeProcessCount, closeClaudeProcesses, runClaudeRequest } from "./claude-cli";
import type { NativeFrame } from "./native-types";
import { fakeClaude, STREAMING_FAKE, userFrame } from "./testing";

describe("ツール呼び出しの後の先読み", () => {
	// 時間切れを待つテスト以外は、負荷で起動が遅れても時間切れにならない長さにする。
	async function toolTurn(
		extraEnv: Record<string, string>,
		closeDuringToolCall = false,
		timeoutMs = 10_000,
	) {
		const fake = await fakeClaude(STREAMING_FAKE);
		const processLog = join(fake.root, "processes.log");
		const common = {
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
				...Object.fromEntries(
					Object.entries(extraEnv).map(([key, value]) => [key, value.replace("{root}", fake.root)]),
				),
			},
			timeoutMs,
			sessionId: "prepared-session",
		};
		const pending = runClaudeRequest({ ...common, frames: [userFrame("call-tool")] });
		if (closeDuringToolCall) await closeClaudeProcesses(common.sessionId);
		const toolCall = await pending;
		const nextFrames: NativeFrame[] = [
			{ ...userFrame("call-tool"), shouldQuery: false },
			{ type: "assistant", message: { role: "assistant", content: toolCall.message.content } },
			{
				type: "user",
				message: {
					role: "user",
					content: [{ type: "tool_result", tool_use_id: "tool_fake", content: "echoed" }],
				},
			},
		];
		return {
			common,
			nextFrames,
			processCount: async () => (await readFile(processLog, "utf8")).trim().split("\n").length,
		};
	}

	it.each([
		["拒んだ", "reject", undefined],
		["時間内に返さなかった", "hang", 1_500],
	])(
		"Claude Code が先読みの再生を%sら、次の要求は新しいプロセスで履歴を流して受ける",
		async (_label, mode, timeoutMs) => {
			const { common, nextFrames, processCount } = await toolTurn(
				{ FIRST_REPLAY: `${mode}:{root}/first-replay` },
				false,
				timeoutMs,
			);
			const next = await runClaudeRequest({ ...common, frames: nextFrames });
			expect(next.message.id).toBe("m_fake");
			expect(await processCount()).toBe(3);
			expect(cachedClaudeProcessCount()).toBe(1);
		},
		10_000,
	);

	it("先読みを待つ間に要求が中断されたら中断として失敗し、用意したプロセスは次の要求で使う", async () => {
		const { common, nextFrames, processCount } = await toolTurn({ SLOW_REPLAY: "600" });
		const started = Date.now();
		await expect(
			runClaudeRequest({ ...common, frames: nextFrames, signal: AbortSignal.timeout(50) }),
		).rejects.toThrow(/aborted|timed? ?out/iu);
		expect(Date.now() - started).toBeLessThan(400);
		const next = await runClaudeRequest({ ...common, frames: nextFrames });
		expect(next.message.id).toBe("m_fake");
		expect(await processCount()).toBe(2);
	}, 10_000);

	it("先読みの途中でセッションを閉じたら、再生の終わりを待たずに用意したプロセスを閉じる", async () => {
		const { common, nextFrames, processCount } = await toolTurn({ SLOW_REPLAY: "800" });
		await vi.waitFor(
			async () => {
				expect(await processCount()).toBe(2);
			},
			{ timeout: 5_000 },
		);
		const started = Date.now();
		await closeClaudeProcesses(common.sessionId);
		expect(Date.now() - started).toBeLessThan(400);
		expect(cachedClaudeProcessCount()).toBe(0);
		const next = await runClaudeRequest({ ...common, frames: nextFrames });
		expect(next.message.id).toBe("m_fake");
		expect(await processCount()).toBe(3);
	}, 10_000);

	it("要求の途中でセッションが閉じられたら、応答がツール呼び出しでも先読みしない", async () => {
		const { processCount } = await toolTurn({}, true);
		await delay(300);
		expect(await processCount()).toBe(1);
		expect(cachedClaudeProcessCount()).toBe(0);
	}, 10_000);

	it("履歴が先読みと違えば、用意したプロセスを捨てて新しいプロセスで受ける", async () => {
		const { common, nextFrames, processCount } = await toolTurn({});
		const branched = await runClaudeRequest({
			...common,
			frames: [{ ...userFrame("other"), shouldQuery: false }, ...nextFrames.slice(1)],
		});
		expect(branched.message.id).toBe("m_fake");
		expect(await processCount()).toBe(3);
	}, 10_000);
});
