import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import { findCutPoint } from "@earendil-works/pi-coding-agent";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import { toLlmMessage } from "./luna-input-message";
import { createHandoffMessage } from "./pi-handoff-message";

export type CompactionState = Readonly<{
	// 添字ではなく参照で持つ。run ごとに pi が配列を作り直すため。
	firstKeptMessage: AgentMessage;
	handoffMessage: UserMessage;
}>;

export type PromptUsage = Readonly<{ index: number; tokens: number }>;

// 入力として送ったトークン数。usage は input・cacheRead・cacheWrite に分かれており、和が送った量になる。
export function findLastPromptUsage(messages: readonly AgentMessage[]): PromptUsage | undefined {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message !== undefined && isUsableAssistant(message)) {
			const { input, cacheRead, cacheWrite } = message.usage;
			return { index, tokens: input + cacheRead + cacheWrite };
		}
	}
	return undefined;
}

function isUsableAssistant(message: AgentMessage): message is AssistantMessage {
	return (
		message.role === "assistant" &&
		message.stopReason !== "error" &&
		message.stopReason !== "aborted"
	);
}

// 前回の切り口より後で切れる位置がなければ undefined を返す。
export function selectCutIndex(
	messages: readonly AgentMessage[],
	previous: CompactionState | undefined,
	keepRecentTokens: number,
): number | undefined {
	const startIndex = previous === undefined ? 0 : messages.indexOf(previous.firstKeptMessage);
	if (startIndex < 0) {
		return undefined;
	}
	const entries = messages.map((message, index) => toSessionEntry(message, index));
	const { firstKeptEntryIndex } = findCutPoint(
		entries,
		startIndex,
		messages.length,
		keepRecentTokens,
	);
	const cutIndex = Math.min(firstKeptEntryIndex, findUnreadIndex(messages));
	const omitsConversation = messages
		.slice(startIndex, cutIndex)
		.some((message) => message.role !== "system");
	return omitsConversation ? cutIndex : undefined;
}

// モデルがまだ読んでいない入力とツールの結果が始まる位置。引き継ぎは読み終えた過去として渡すため、ここより後では切らない。
function findUnreadIndex(messages: readonly AgentMessage[]): number {
	const replyIndex = messages.findLastIndex(isUsableAssistant);
	const reply = messages[replyIndex];
	const calledTools =
		reply?.role === "assistant" && reply.content.some((block) => block.type === "toolCall");
	return calledTools ? replyIndex : replyIndex + 1;
}

// findCutPoint は SessionEntry を受け取るが、見るのは type と message だけ。
function toSessionEntry(message: AgentMessage, index: number): SessionEntry {
	return {
		type: "message",
		id: String(index),
		parentId: index === 0 ? null : String(index - 1),
		timestamp: new Date(message.timestamp).toISOString(),
		message: toLlmMessage(message) ?? message,
	};
}

export function createCompactionState(
	input: Readonly<{
		messages: readonly AgentMessage[];
		firstKeptMessage: AgentMessage;
		transcriptPath: string;
		timestamp: number;
	}>,
): CompactionState {
	const { messages, firstKeptMessage, transcriptPath, timestamp } = input;
	return {
		firstKeptMessage,
		handoffMessage: createHandoffMessage({
			transcriptPath,
			omitted: messages.slice(0, messages.indexOf(firstKeptMessage)),
			timestamp,
		}),
	};
}

// 記録の messages は書き換えず、送る分だけ「切り口より前の system → 引き継ぎ → 切り口以降」に置き換える。
// 切り口より前の system も残すのは、ツールの追加・削除の宣言が後続の system に載ることがあるため。
export function applyCompaction(
	messages: readonly AgentMessage[],
	state: CompactionState,
): AgentMessage[] | undefined {
	const cutIndex = messages.indexOf(state.firstKeptMessage);
	if (cutIndex < 0) {
		return undefined;
	}
	return [
		...messages.slice(0, cutIndex).filter((message) => message.role === "system"),
		state.handoffMessage,
		...messages.slice(cutIndex),
	];
}
