import type { AgentTool, AgentToolResult } from "../../agent/ports/outbound/agent-session-port";
import type { LoggerPort } from "../../observability/ports/logger-port";
import type { ToolExecution } from "../domain/tool";
import type { ToolDefinition, ToolProvider } from "../ports/tool-provider";
import { invokeTool, releaseToolProviders, toToolParameters } from "./tool-invocation";

export interface ToolSet {
	readonly definitions: readonly ToolDefinition[];
	bind(execution: Omit<ToolExecution, "signal">): readonly AgentTool[];
	release(ownerId: string): Promise<void>;
}

export function createToolSet(providers: readonly ToolProvider[], logger: LoggerPort): ToolSet {
	const definitions = providers.flatMap((provider) => provider.definitions);
	const names = new Set<string>();
	for (const definition of definitions) {
		if (names.has(definition.name)) throw new Error(`Duplicate tool name: ${definition.name}`);
		names.add(definition.name);
	}
	const parameters = new Map(
		definitions.map((definition) => [definition.name, toToolParameters(definition)]),
	);

	return Object.freeze({
		definitions,
		bind: (execution: Omit<ToolExecution, "signal">): readonly AgentTool[] =>
			definitions.map((definition) => ({
				name: definition.name,
				description: definition.description,
				parameters: parameters.get(definition.name) ?? toToolParameters(definition),
				execute: async (value: unknown, signal: AbortSignal): Promise<AgentToolResult> =>
					await invokeTool(definition, value, { ...execution, signal }, logger),
			})),
		release: async (ownerId: string): Promise<void> => {
			await releaseToolProviders(providers, ownerId, logger);
		},
	});
}
