import type { AnyPiAgentTool } from "./pi-agent-session";

// 呼び出しの引数に含まれる文字列をすべて知らせてから実行する。
export function observeToolInput(
	tool: AnyPiAgentTool,
	record: (texts: readonly string[]) => void,
): AnyPiAgentTool {
	return {
		...tool,
		execute: async (toolCallId, params, signal, onUpdate) => {
			record(collectStrings(params));
			return await tool.execute(toolCallId, params, signal, onUpdate);
		},
	};
}

function collectStrings(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.flatMap(collectStrings);
	if (typeof value === "object" && value != null)
		return Object.values(value).flatMap(collectStrings);
	return [];
}
