import type { JsonValue } from "../../../shared/json";

export type ToolOrigin =
	| Readonly<{
			kind: "conversation";
			session: Readonly<{ key: string; source: string; context: JsonValue }>;
	  }>
	| Readonly<{ kind: "event"; eventId: string; eventType: string; eventSource: string }>
	| Readonly<{ kind: "worker"; workerId: string }>;

export type ToolExecution = Readonly<{
	ownerId: string;
	origin: ToolOrigin;
	signal: AbortSignal;
}>;

export type ToolInvocation = Readonly<{ target: JsonValue; value: unknown }>;
