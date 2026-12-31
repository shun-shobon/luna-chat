import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import type { SystemMessage } from "@earendil-works/pi-ai";

import { toLlmMessages } from "./luna-input-message";

// 会話が今持っている区画と比べ、変わった区画だけを差し替える system メッセージを作る。null は区画の削除を表す。
export function createSectionUpdate(
	messages: readonly AgentMessage[],
	current: Readonly<Record<string, string>>,
	timestamp: number,
): SystemMessage | undefined {
	const previous = getCurrentSystemMessage(toLlmMessages(messages))?.sections ?? {};
	const sections = Object.fromEntries([
		...Object.entries(current).filter(([name, text]) => previous[name] !== text),
		...Object.keys(previous)
			.filter((name) => current[name] === undefined)
			.map((name) => [name, null] as const),
	]);
	if (Object.keys(sections).length === 0) return undefined;
	return { role: "system", content: "", sections, timestamp };
}
