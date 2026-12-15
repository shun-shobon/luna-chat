import { z } from "zod";

import { jsonObjectSchema } from "../../../shared/json";
import type { JsonObject } from "../../../shared/json";
import type { AgentTool, AgentToolResult } from "../../agent/ports/outbound/agent-session-port";
import type { LoggerPort } from "../../observability/ports/logger-port";
import type { ToolExecution } from "../domain/tool";
import type { ToolDefinition, ToolProvider } from "../ports/tool-provider";

export interface ToolSet {
	readonly definitions: readonly ToolDefinition[];
	bind(execution: Omit<ToolExecution, "signal">): readonly AgentTool[];
	release(ownerId: string): Promise<void>;
}

// 作業エージェントの選択肢のように設定の読み直しで変わる定義があるため、定義は束ねるたびに集め直す。
export function createToolSet(providers: readonly ToolProvider[], logger: LoggerPort): ToolSet {
	const parameters = new WeakMap<ToolDefinition, JsonObject>();
	const parametersOf = (definition: ToolDefinition): JsonObject => {
		const cached = parameters.get(definition);
		if (cached !== undefined) return cached;
		const created = toParameters(definition);
		parameters.set(definition, created);
		return created;
	};
	const collect = (): readonly ToolDefinition[] => {
		const definitions = providers.flatMap((provider) => provider.definitions);
		const names = new Set<string>();
		for (const definition of definitions) {
			if (names.has(definition.name)) throw new Error(`Duplicate tool name: ${definition.name}`);
			names.add(definition.name);
		}
		return definitions;
	};
	collect().forEach(parametersOf);

	return Object.freeze({
		get definitions() {
			return collect();
		},
		bind: (execution: Omit<ToolExecution, "signal">): readonly AgentTool[] =>
			collect().map((definition) => ({
				name: definition.name,
				description: definition.description,
				parameters: parametersOf(definition),
				execute: async (value: unknown, signal: AbortSignal): Promise<AgentToolResult> =>
					await invoke(definition, value, { ...execution, signal }, logger),
			})),
		release: async (ownerId: string): Promise<void> => {
			const settled = await Promise.allSettled(
				providers.map(async (provider) => await provider.release(ownerId)),
			);
			settled.forEach((result, providerIndex) => {
				if (result.status === "fulfilled") return;
				logger.warn("tool.provider_release_failed", {
					error: result.reason,
					ownerId,
					providerIndex,
				});
			});
		},
	});
}

async function invoke(
	definition: ToolDefinition,
	value: unknown,
	execution: ToolExecution,
	logger: LoggerPort,
): Promise<AgentToolResult> {
	try {
		const invocation = await definition.invoke(value, execution);
		logger.info(
			"tool.succeeded",
			{ ownerId: execution.ownerId, target: invocation.target, toolName: definition.name },
			{ input: value, result: invocation.value },
		);
		return { text: JSON.stringify(invocation.value), images: [], isError: false };
	} catch (error: unknown) {
		const message = error instanceof z.ZodError ? z.prettifyError(error) : errorMessage(error);
		logger.warn(
			"tool.failed",
			{ error: message, ownerId: execution.ownerId, toolName: definition.name },
			{ input: value },
		);
		return { text: message, images: [], isError: true };
	}
}

function toParameters(definition: ToolDefinition): JsonObject {
	const schema: Record<string, unknown> = { ...z.toJSONSchema(definition.inputSchema) };
	delete schema["$schema"];
	// z.toJSONSchema の型は unknown を含むため、一度だけ検証して型付きのJSONオブジェクトにする。
	return jsonObjectSchema.parse(schema);
}

function errorMessage(value: unknown): string {
	return value instanceof Error ? value.message : String(value);
}
