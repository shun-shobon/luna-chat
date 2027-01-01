import { readFile } from "node:fs/promises";

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { z } from "zod";

import { findLastReply } from "./pi-compaction";
import type { TranscriptImageStore } from "./pi-transcript-images";

export type RestoredConversation = Readonly<{
	// 先頭の system は開き直す時の新しいものに置き換えるため含めない。
	messages: readonly AgentMessage[];
	compaction:
		| Readonly<{
				firstKeptMessage: AgentMessage;
				// 圧縮した時点で最後だった応答。
				lastReply: AssistantMessage | undefined;
				summary: string;
				at: number;
		  }>
		| undefined;
}>;

const timestamp = z.number();
const textBlock = z.looseObject({ type: z.literal("text"), text: z.string() });
const imageBlock = z.looseObject({
	type: z.literal("image"),
	data: z.string(),
	mimeType: z.string(),
});
const assistantBlock = z.discriminatedUnion("type", [
	textBlock,
	z.looseObject({ type: z.literal("thinking"), thinking: z.string() }),
	z.looseObject({
		type: z.literal("toolCall"),
		id: z.string(),
		name: z.string(),
		arguments: z.record(z.string(), z.unknown()),
	}),
]);
const usage = z.looseObject({
	input: z.number(),
	output: z.number(),
	cacheRead: z.number(),
	cacheWrite: z.number(),
	totalTokens: z.number(),
	cost: z.looseObject({
		input: z.number(),
		output: z.number(),
		cacheRead: z.number(),
		cacheWrite: z.number(),
		total: z.number(),
	}),
});

// 記録の message は pi の型をJSONにしたもの。送り直しに要る項目を確かめ、プロバイダ固有の項目（claude-code の再生用の diagnostics など）はそのまま残す。
const messageSchema = z.discriminatedUnion("role", [
	z.looseObject({
		role: z.literal("system"),
		content: z.union([z.string(), z.array(textBlock)]),
		timestamp,
	}),
	z.looseObject({
		role: z.literal("user"),
		content: z.union([z.string(), z.array(z.discriminatedUnion("type", [textBlock, imageBlock]))]),
		timestamp,
	}),
	z.looseObject({
		role: z.literal("assistant"),
		content: z.array(assistantBlock),
		api: z.string(),
		provider: z.string(),
		model: z.string(),
		usage,
		stopReason: z.enum(["pending", "stop", "length", "toolUse", "error", "aborted", "deferred"]),
		timestamp,
	}),
	z.looseObject({
		role: z.literal("toolResult"),
		toolCallId: z.string(),
		toolName: z.string(),
		content: z.array(z.discriminatedUnion("type", [textBlock, imageBlock])),
		isError: z.boolean(),
		timestamp,
	}),
	z.strictObject({
		role: z.literal("luna_input"),
		kind: z.string(),
		text: z.string(),
		timestamp,
	}),
]);

function isAgentMessage(value: unknown): value is AgentMessage {
	return messageSchema.safeParse(value).success;
}

const recordSchema = z.discriminatedUnion("type", [
	z.looseObject({ type: z.literal("session_open") }),
	z.looseObject({ type: z.literal("session_restore") }),
	z.looseObject({ type: z.literal("model_change") }),
	z.looseObject({ type: z.literal("message"), message: z.unknown() }),
	z.looseObject({
		type: z.literal("compaction"),
		at: z.iso.datetime({ offset: true }),
		firstKeptIndex: z.number().int().min(0),
		summary: z.string().min(1),
	}),
]);

type TranscriptRecord = z.infer<typeof recordSchema>;

export async function readRestoredConversation(
	filePath: string,
	images: TranscriptImageStore,
): Promise<RestoredConversation> {
	const raw = await readFile(filePath, "utf8");
	const records = raw
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line, index) => {
			const parsed = recordSchema.safeParse(JSON.parse(line));
			if (!parsed.success) {
				throw new Error(`Invalid transcript record at line ${String(index + 1)}: ${filePath}`);
			}
			return parsed.data;
		});

	const attached: TranscriptRecord[] = [];
	for (const record of records) {
		attached.push(
			record.type === "message"
				? { ...record, message: await images.attach(record.message) }
				: record,
		);
	}
	return restoreConversation(attached, filePath);
}

// 開いていた時の agent.state.messages と同じ並びを組み立てる。圧縮の firstKeptIndex がその並びの位置を指すため。
function restoreConversation(
	records: readonly TranscriptRecord[],
	filePath: string,
): RestoredConversation {
	const messages: AgentMessage[] = [];
	let compaction: RestoredConversation["compaction"];
	let replacingLeadingSystem = false;
	for (const record of records) {
		if (record.type === "session_restore") {
			dropInterruptedTail(messages);
			replacingLeadingSystem = true;
			continue;
		}
		if (record.type === "compaction") {
			const firstKeptMessage = messages[record.firstKeptIndex];
			if (firstKeptMessage === undefined) {
				throw new Error(`Compaction cut point is outside the transcript: ${filePath}`);
			}
			compaction = {
				firstKeptMessage,
				lastReply: findLastReply(messages),
				summary: record.summary,
				at: Date.parse(record.at),
			};
			continue;
		}
		if (record.type !== "message") {
			continue;
		}
		const message = record.message;
		if (!isAgentMessage(message)) {
			throw new Error(`Invalid transcript message: ${filePath}`);
		}
		if (replacingLeadingSystem && message.role === "system") {
			messages[0] = message;
			replacingLeadingSystem = false;
			continue;
		}
		// 開いている間も、エラーで終わった応答は再試行の前に外すか、そのまま実行を失敗させてセッションを閉じる。
		if (message.role === "assistant" && message.stopReason === "error") {
			continue;
		}
		messages.push(message);
	}
	dropInterruptedTail(messages);
	const [leading, ...rest] = messages;
	if (leading?.role !== "system") {
		throw new Error(`Transcript does not start with a system message: ${filePath}`);
	}
	if (compaction !== undefined && !rest.includes(compaction.firstKeptMessage)) {
		throw new Error(`Compaction cut point was dropped with an interrupted reply: ${filePath}`);
	}
	return { messages: rest, compaction };
}

// 中断した応答と、結果の返っていないツール呼び出しはプロバイダが受け付けないため、その応答から後ろを外す。
function dropInterruptedTail(messages: AgentMessage[]): void {
	const index = messages.findLastIndex((message) => message.role === "assistant");
	const last = messages[index];
	if (last?.role !== "assistant") {
		return;
	}
	const answered = new Set(
		messages
			.slice(index + 1)
			.flatMap((message) => (message.role === "toolResult" ? [message.toolCallId] : [])),
	);
	if (last.stopReason === "aborted" || unansweredToolCall(last, answered)) {
		messages.splice(index);
	}
}

function unansweredToolCall(message: AssistantMessage, answered: ReadonlySet<string>): boolean {
	return message.content.some((block) => block.type === "toolCall" && !answered.has(block.id));
}
