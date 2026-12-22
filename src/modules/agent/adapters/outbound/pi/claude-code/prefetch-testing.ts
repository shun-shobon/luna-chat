import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { waitFor } from "../../../../../../shared/testing/wait-for";
import { closeClaudeProcesses, runClaudeRequest } from "./claude-cli";
import type { NativeFrame } from "./native-types";
import { fakeClaude, STREAMING_FAKE, userFrame } from "./testing";

// 時間切れを待つテスト以外は、負荷で起動が遅れても時間切れにならない長さにする。
export async function toolTurn(
	firstReplay?: "reject" | "hang" | "hold",
	closeDuringToolCall = false,
	timeoutMs = 10_000,
) {
	const fake = await fakeClaude(STREAMING_FAKE);
	const processLog = join(fake.root, "processes.log");
	const replayMarker = join(fake.root, "first-replay");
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
			...(firstReplay === undefined ? {} : { FIRST_REPLAY: `${firstReplay}:${replayMarker}` }),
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
		replayStarted: async () => {
			await waitFor(async () => {
				await access(replayMarker);
			});
		},
		releaseReplay: async () => {
			await writeFile(`${replayMarker}.release`, "");
		},
		processCount: async () => (await readFile(processLog, "utf8")).trim().split("\n").length,
	};
}
