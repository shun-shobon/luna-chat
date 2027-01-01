import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message, UserMessage } from "@earendil-works/pi-ai";
import { estimateTokens, findCutPoint } from "@earendil-works/pi-coding-agent";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import { toLlmMessage } from "./luna-input-message";
import { createHandoffMessage } from "./pi-handoff-message";

const RESERVE_RATIO = 0.1;

export type CompactionState = Readonly<{
	// 添字ではなく参照で持つ。run ごとに pi が配列を作り直すため。
	firstKeptMessage: AgentMessage;
	handoffMessage: UserMessage;
}>;

export function findLastReply(messages: readonly AgentMessage[]): AssistantMessage | undefined {
	return messages.findLast(isReply);
}

function isReply(message: AgentMessage): message is AssistantMessage {
	return (
		message.role === "assistant" &&
		message.stopReason !== "error" &&
		message.stopReason !== "aborted"
	);
}

// usage の入力は input・cacheRead・cacheWrite に分かれており、和が送った量になる。
export function countConversationTokens({ usage }: AssistantMessage): number {
	return usage.input + usage.cacheRead + usage.cacheWrite + usage.output;
}

export function exceedsCompactionThreshold(
	tokens: number,
	contextWindow: number,
	minReserveTokens: number,
): boolean {
	return tokens > contextWindow - Math.max(contextWindow * RESERVE_RATIO, minReserveTokens);
}

// estimateTokens は4文字を1トークンと数え、日本語では実際の半分以下になる。実測との比を求め、見積もりに掛けて使う。
export function measureTokenScale(messages: readonly Message[], tokens: number): number {
	return tokens / sumEstimatedTokens(messages);
}

function sumEstimatedTokens(messages: readonly Message[]): number {
	return messages.reduce((sum, message) => sum + estimateTokens(message), 0);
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

// モデルがまだ読んでいない入力とツールの結果が始まる位置。要約と引き継ぎは読み終えた過去として渡すため、ここより後は含めない。
export function findUnreadIndex(messages: readonly AgentMessage[]): number {
	const replyIndex = messages.findLastIndex(isReply);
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

// 上限に収まるまで会話を古い方から除く。前回の引き継ぎは、除くとそれより前の経緯がすべて失われるため残す。
export function dropOldestToFit(
	input: Readonly<{
		messages: readonly Message[];
		handoffMessage: UserMessage | undefined;
		maxTokens: number;
		tokenScale: number;
	}>,
): readonly Message[] {
	const { messages, handoffMessage, maxTokens, tokenScale } = input;
	let excess = sumEstimatedTokens(messages) * tokenScale - maxTokens;
	if (excess <= 0) {
		return messages;
	}
	const isPinned = (message: Message) => message.role === "system" || message === handoffMessage;
	const firstKeptIndex = messages.findIndex((message) => {
		if (isPinned(message)) {
			return false;
		}
		// 対になる呼び出しのないツールの結果は、プロバイダが受け付けない。
		if (excess <= 0 && message.role !== "toolResult") {
			return true;
		}
		excess -= estimateTokens(message) * tokenScale;
		return false;
	});
	const keptFrom = firstKeptIndex < 0 ? messages.length : firstKeptIndex;
	return [
		...messages.slice(0, keptFrom).filter(isPinned),
		{
			role: "user",
			content: [
				{ type: "text", text: "[Older messages were left out here because they no longer fit.]" },
			],
			timestamp: 0,
		},
		...messages.slice(keptFrom),
	];
}

export function createCompactionState(
	input: Readonly<{
		messages: readonly AgentMessage[];
		firstKeptMessage: AgentMessage;
		summary: string;
		transcriptPath: string;
		timestamp: number;
	}>,
): CompactionState {
	const { messages, firstKeptMessage, summary, transcriptPath, timestamp } = input;
	return {
		firstKeptMessage,
		handoffMessage: createHandoffMessage({
			summary,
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
