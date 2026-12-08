import { z } from "zod";

import { jsonObjectSchema } from "../../../shared/json";
import type { JsonObject } from "../../../shared/json";
import type { AgentToolResult } from "../../agent/ports/outbound/agent-session-port";
import type { LoggerPort } from "../../observability/ports/logger-port";
import type { ToolExecution } from "../domain/tool";
import type { ToolDefinition, ToolProvider } from "../ports/tool-provider";

export async function invokeTool(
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
		return failTool(definition.name, value, execution.ownerId, message, logger);
	}
}

export function failTool(
	toolName: string,
	value: unknown,
	ownerId: string,
	message: string,
	logger: LoggerPort,
): AgentToolResult {
	logger.warn("tool.failed", { error: message, ownerId, toolName }, { input: value });
	return { text: message, images: [], isError: true };
}

export async function releaseToolProviders(
	providers: readonly ToolProvider[],
	ownerId: string,
	logger: LoggerPort,
): Promise<void> {
	const settled = await Promise.allSettled(
		providers.map(async (provider) => await provider.release(ownerId)),
	);
	settled.forEach((result, providerIndex) => {
		if (result.status === "fulfilled") return;
		logger.warn("tool.provider_release_failed", { error: result.reason, ownerId, providerIndex });
	});
}

export function toToolParameters(definition: ToolDefinition): JsonObject {
	const schema: Record<string, unknown> = { ...z.toJSONSchema(definition.inputSchema) };
	delete schema["$schema"];
	// z.toJSONSchema の型は unknown を含むため、一度だけ検証して型付きのJSONオブジェクトにする。
	return jsonObjectSchema.parse(schema);
}

function errorMessage(value: unknown): string {
	return value instanceof Error ? value.message : String(value);
}
