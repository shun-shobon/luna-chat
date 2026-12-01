import type { Snapshot } from "../../api/snapshot-types";
import { eventLabel } from "../../labels/event-label";
import { AGENT_AUTH_LABELS } from "../../labels/status-labels";
import { isConversationActive, isSavingMemory } from "../conversations/conversation-state";

function countLabel(count: number, text: (count: string) => string): string[] {
	return count > 0 ? [text(String(count))] : [];
}

function conversationParts(snapshot: Snapshot): string[] {
	const active = snapshot.conversations.filter(isConversationActive);
	const savingMemory = active.filter(isSavingMemory);
	const replying = active.length - savingMemory.length;
	const collecting = snapshot.conversations.filter(
		(conversation) => conversation.phase === "collecting",
	);

	return [
		...countLabel(replying, (count) => `${count}件の会話に応答中`),
		...countLabel(savingMemory.length, (count) => `${count}件の会話の記憶を保存中`),
		...countLabel(collecting.length, (count) => `${count}件の会話で入力を待ち合わせ中`),
	];
}

function eventParts(snapshot: Snapshot): string[] {
	if (snapshot.events.length === 0) {
		return [];
	}

	const labels = snapshot.events.map(eventLabel).join("・");
	return [`${labels}を実行中`];
}

function taskParts(snapshot: Snapshot): string[] {
	const tasks = snapshot.tasks.tasks;
	const countByStatus = (status: string) => tasks.filter((task) => task.status === status).length;

	return [
		...countLabel(countByStatus("running"), (count) => `タスク${count}件を作業中`),
		...countLabel(countByStatus("waiting_input"), (count) => `タスク${count}件で返答待ち`),
		...countLabel(countByStatus("queued"), (count) => `タスク${count}件が順番待ち`),
	];
}

// ページ上部に出す「いま何をしているか」の1文。
export function describeCurrentActivity(snapshot: Snapshot): string {
	const parts: string[] = [];

	if (snapshot.agent.auth !== "ready") {
		const auth = AGENT_AUTH_LABELS[snapshot.agent.auth].label;
		parts.push(`${auth}のため、新しい思考を始められません`);
	}

	parts.push(...conversationParts(snapshot), ...eventParts(snapshot), ...taskParts(snapshot));

	if (parts.length === 0) {
		return "いま: 静かに待機しています。";
	}

	return `いま: ${parts.join("、")}。`;
}
