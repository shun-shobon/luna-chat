import type { ConversationNames } from "../../api/snapshot-types";
import { eventTypeLabel } from "../../labels/event-label";
import { sessionLabel } from "../../labels/session-label";

const WORKER_PREFIX = "worker:";

// メッセージの送り主・宛先を表す文字列（会話セッションのキー、イベント種別、worker:<ID>）に名前を付ける。
export function partyLabel(label: string, names: ConversationNames): string {
	if (label.startsWith(WORKER_PREFIX)) {
		return `作業エージェント ${label.slice(WORKER_PREFIX.length, WORKER_PREFIX.length + 8)}`;
	}

	const session = sessionLabel(label, null, names);
	return session === label ? eventTypeLabel(label, null) : session;
}
