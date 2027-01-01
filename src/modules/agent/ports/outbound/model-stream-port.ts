import type { JsonObject } from "../../../../shared/json";
import type { ModelSelection } from "./agent-session-port";

type ModelStreamTool = Readonly<{
	name: string;
	description: string;
	parameters: JsonObject;
}>;

export type ModelStreamSpec = Readonly<{
	model: ModelSelection;
	systemPrompt: string;
	tools: readonly ModelStreamTool[];
}>;

export type ModelStreamEvent =
	| Readonly<{ type: "text"; delta: string }>
	| Readonly<{ type: "tool_call"; name: string; arguments: unknown }>;

export interface ModelStream {
	stream(prompt: string, signal: AbortSignal): AsyncIterable<ModelStreamEvent>;
	close(): Promise<void>;
}

export interface ModelStreamPort {
	open(spec: ModelStreamSpec): ModelStream;
}
