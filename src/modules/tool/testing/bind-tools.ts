import type { AgentTool } from "../../agent/ports/outbound/agent-session-port";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import { invokeTool, toToolParameters } from "../application/tool-invocation";
import type { ToolExecution } from "../domain/tool";
import type { ToolProvider } from "../ports/tool-provider";

// プロバイダーのツールを、実行時と同じ検証・記録・エラー整形でエージェントのツールにする。
export function bindTools(
	providers: readonly ToolProvider[],
	execution: Omit<ToolExecution, "signal">,
): readonly AgentTool[] {
	const logger = createRecordingLogger();
	return providers
		.flatMap((provider) => provider.definitions)
		.map((definition) => ({
			name: definition.name,
			description: definition.description,
			parameters: toToolParameters(definition),
			execute: async (value: unknown, signal: AbortSignal) =>
				await invokeTool(definition, value, { ...execution, signal }, logger),
		}));
}
