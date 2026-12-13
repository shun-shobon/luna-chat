import type {
	AgentTool as PiAgentTool,
	AgentToolResult as PiAgentToolResult,
} from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";

import type { JsonObject } from "../../../../../shared/json";
import type { AgentTool, AgentToolResult } from "../../../ports/outbound/agent-session-port";

export function toPiAgentTool(tool: AgentTool): PiAgentTool {
	return {
		name: tool.name,
		label: tool.name,
		description: tool.description,
		parameters: tool.parameters,
		prepareArguments: (args: unknown) => decodeStringifiedArguments(args, tool.parameters),
		async execute(_toolCallId, params: unknown, signal) {
			// pi は実行中の run の signal を必ず渡すが、型の上では省略可能になっている。
			const result = await tool.execute(params, signal ?? new AbortController().signal);
			return toPiToolResult(result);
		},
	};
}

// モデルはオブジェクトや配列の引数をJSON文字列にして送ることがあり、pi の検証で弾かれる。
// 文字列を受け付けない引数だけを戻すので、本文などの文字列の引数はJSONの形でもそのまま渡る。
function decodeStringifiedArguments(args: unknown, parameters: JsonObject): unknown {
	const properties = parameters["properties"];
	if (!isRecord(args) || !isRecord(properties)) return args;
	let decoded: Record<string, unknown> | undefined;
	for (const [key, value] of Object.entries(args)) {
		const schema = properties[key];
		if (typeof value !== "string" || schema === undefined || acceptsString(schema)) continue;
		const parsed = parseContainer(value);
		if (parsed === undefined) continue;
		decoded ??= { ...args };
		decoded[key] = parsed;
	}
	return decoded ?? args;
}

function acceptsString(schema: unknown): boolean {
	if (!isRecord(schema)) return schema !== false;
	const type = schema["type"];
	if (typeof type === "string") return type === "string";
	if (Array.isArray(type)) return type.includes("string");
	const branches = [schema["anyOf"], schema["oneOf"]].filter(Array.isArray).flat();
	if (branches.length > 0) return branches.some(acceptsString);
	if ("const" in schema) return typeof schema["const"] === "string";
	const values = schema["enum"];
	if (Array.isArray(values)) return values.some((value) => typeof value === "string");
	return true;
}

function parseContainer(text: string): object | undefined {
	try {
		const parsed: unknown = JSON.parse(text);
		return typeof parsed === "object" && parsed != null ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value != null && !Array.isArray(value);
}

// pi の約束では失敗を content だけで表してはならず、isError を立てる（例外はそのまま pi が error の結果にする）。
function toPiToolResult(result: AgentToolResult): PiAgentToolResult<undefined> {
	const content: (TextContent | ImageContent)[] = [];
	if (result.text !== "" || result.images.length === 0) {
		content.push({ type: "text", text: result.text });
	}
	for (const image of result.images) {
		content.push({ type: "image", data: image.data, mimeType: image.mimeType });
	}
	return result.isError
		? { content, details: undefined, isError: true }
		: { content, details: undefined };
}
