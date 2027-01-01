import type { ToolProvider } from "../ports/tool-provider";

// プロバイダーのツールのうち、名前を挙げたものだけを渡す。
export function pickTools(provider: ToolProvider, names: readonly string[]): ToolProvider {
	return Object.freeze({
		// 設定の読み直しで変わる定義があるため、求められるたびに選び直す。
		get definitions() {
			return names.map((name) => {
				const definition = provider.definitions.find((candidate) => candidate.name === name);
				if (definition === undefined) throw new Error(`Unknown tool name: ${name}`);
				return definition;
			});
		},
		release: async (ownerId: string) => await provider.release(ownerId),
	});
}
