import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, onTestFinished } from "vitest";
import { ZodError } from "zod";

import type { StoppedConversations } from "../ports/conversation-state-port";
import { ConversationStateFile } from "./conversation-state-file";

it("保存した会話を1度だけ取り出し、壊れた内容は拒否して残さない", async () => {
	const directory = await mkdtemp(join(tmpdir(), "luna-conversations-"));
	onTestFinished(async () => await rm(directory, { recursive: true, force: true }));
	const path = join(directory, "state", "conversations.json");
	const file = new ConversationStateFile(path);
	const stopped: StoppedConversations = {
		stoppedAt: "2026-12-31T00:00:00.000Z",
		conversations: [
			{
				session: { key: "discord:dm:1:2", source: "discord", context: { kind: "dm" } },
				sessionId: "session-1",
				modelSettings: { provider: "openai-codex", model: "gpt-6-sol", thinking: "high" },
				knownIds: ["1000"],
			},
		],
	};

	await expect(file.take()).resolves.toBeUndefined();
	await file.save(stopped);
	await expect(file.take()).resolves.toEqual(stopped);
	await expect(file.take()).resolves.toBeUndefined();

	await writeFile(path, JSON.stringify({ ...stopped, conversations: [{}] }));
	await expect(file.take()).rejects.toThrow(ZodError);
	await expect(file.take()).resolves.toBeUndefined();
});
