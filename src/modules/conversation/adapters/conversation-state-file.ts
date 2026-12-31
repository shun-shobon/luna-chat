import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { z } from "zod";

import { writeFileAtomic } from "../../../shared/atomic-file";
import { hasErrorCode } from "../../../shared/error-code";
import { jsonValueSchema } from "../../../shared/json";
import type { ConversationStatePort, StoppedConversations } from "../ports/conversation-state-port";

const stateFileSchema = z.strictObject({
	stoppedAt: z.iso.datetime(),
	conversations: z.array(
		z.strictObject({
			session: z.strictObject({ key: z.string(), source: z.string(), context: jsonValueSchema }),
			sessionId: z.string().nullable(),
			modelSettings: z
				.strictObject({
					provider: z.string(),
					model: z.string(),
					thinking: z.enum(["off", "minimal", "low", "medium", "high", "xhigh"]),
				})
				.nullable(),
			knownIds: z.array(z.string()),
		}),
	),
});

export class ConversationStateFile implements ConversationStatePort {
	constructor(private readonly path: string) {}

	async take(): Promise<StoppedConversations | undefined> {
		let source: string;
		try {
			source = await readFile(this.path, "utf8");
		} catch (error: unknown) {
			if (hasErrorCode(error, "ENOENT")) return undefined;
			throw error;
		}
		// 再開した会話がプロセスを落としても、次の起動で同じ会話を再開しないよう、先に消す。
		await rm(this.path);
		return stateFileSchema.parse(JSON.parse(source));
	}

	async save(stopped: StoppedConversations): Promise<void> {
		await mkdir(dirname(this.path), { recursive: true });
		await writeFileAtomic(this.path, `${JSON.stringify(stopped)}\n`, { mode: 0o600 });
	}
}
