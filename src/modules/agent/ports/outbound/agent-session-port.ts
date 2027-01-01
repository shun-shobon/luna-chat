import type { JsonObject } from "../../../../shared/json";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

export type ModelSelection = Readonly<{
	provider: string;
	model: string;
	thinking: ThinkingLevel;
}>;

export type AgentModel = Readonly<{
	provider: string;
	model: string;
	displayName: string;
	supportedThinkingLevels: readonly ThinkingLevel[];
}>;

export type AgentImage = Readonly<{ data: string; mimeType: string }>;

export type AgentInputMessage = Readonly<{ kind: string; text: string }>;

export type AgentToolResult = Readonly<{
	text: string;
	images: readonly AgentImage[];
	isError: boolean;
}>;

export interface AgentTool {
	readonly name: string;
	readonly description: string;
	readonly parameters: JsonObject;
	execute(argumentsValue: unknown, signal: AbortSignal): Promise<AgentToolResult>;
}

export type HarnessToolName =
	| "exec_command"
	| "write_stdin"
	| "stop_background"
	| "read"
	| "edit"
	| "write"
	| "view_image"
	| "web_run"
	| "image_gen"
	| "load_skill"
	| "subagent";

export type AgentSessionKind = "conversation" | "event" | "worker" | "subagent";

export const SUBAGENT_KINDS = ["explore", "general"] as const;

export type SubagentKind = (typeof SUBAGENT_KINDS)[number];

export type SubagentOrigin = Readonly<{ parentSessionId: string; title: string }>;

export type AgentSessionSpec = Readonly<{
	kind: AgentSessionKind;
	label: string;
	cwd: string;
	systemPrompt: string;
	promptSections: () => Readonly<Record<string, string>>;
	model: ModelSelection;
	tools: readonly AgentTool[];
	harnessTools: readonly HarnessToolName[];
	subagentOrigin: SubagentOrigin | undefined;
	createSubagentSpec:
		| ((kind: SubagentKind, origin: SubagentOrigin) => AgentSessionSpec)
		| undefined;
	fastMode: () => boolean;
}>;

export type AgentRunFailureReason =
	| "usage_limit"
	| "auth_required"
	| "transient_exhausted"
	| "fatal";

export type AgentRunResult =
	| Readonly<{ status: "completed"; finalText: string | null }>
	| Readonly<{
			status: "failed";
			reason: AgentRunFailureReason;
			message: string;
	  }>
	| Readonly<{ status: "aborted" }>;

export type AgentSessionPhase = "idle" | "running" | "retry_wait" | "compacting" | "closed";

export type AgentSessionStatus = Readonly<{
	id: string;
	kind: AgentSessionKind;
	label: string;
	model: ModelSelection;
	phase: AgentSessionPhase;
	phaseSince: string;
	retries: number;
}>;

export type AgentSessionActivity =
	| Readonly<{ kind: "tool_call"; toolName: string }>
	| Readonly<{ kind: "background_exit" }>;

export interface AgentSession {
	readonly id: string;
	run(messages: readonly AgentInputMessage[]): Promise<AgentRunResult>;
	steer(message: AgentInputMessage): void;
	abort(): Promise<void>;
	observe(listener: (activity: AgentSessionActivity) => void): void;
	hasBackground(): boolean;
	waitForBackground(): Promise<boolean>;
	stopBackground(): Promise<void>;
	setModel(model: ModelSelection): void;
	prepare(): void;
	close(): Promise<void>;
	status(): AgentSessionStatus;
}

type AgentAuthState = "ready" | "auth_required" | "missing";

export type UsageWindow = Readonly<{
	usedPercent: number;
	windowMinutes: number;
	resetsAt: string | null;
}>;

export type UsageProvider = "openai-codex" | "claude-code" | "antigravity";

export type ProviderUsage =
	| Readonly<{
			status: "available";
			fetchedAt: string;
			planType: string | null;
			limits: readonly Readonly<{
				name: string | null;
				windows: readonly UsageWindow[];
			}>[];
	  }>
	| Readonly<{
			status: "unavailable";
			reason: "not_installed" | "logged_out" | "no_plan_limits";
	  }>;

export type ProviderUsageStatus = Readonly<{
	provider: UsageProvider;
	usage: ProviderUsage | null;
	lastError: Readonly<{ at: string; message: string }> | null;
}>;

export type SubagentStatus = Readonly<{
	id: string;
	agent: SubagentKind;
	title: string;
	parentLabel: string;
	model: ModelSelection;
	startedAt: string;
	toolCalls: Readonly<Record<string, number>>;
	lastTool: string | null;
}>;

export type AgentRuntimeStatus = Readonly<{
	auth: AgentAuthState;
	usage: readonly ProviderUsageStatus[];
	lastFailure: Readonly<{ at: string; message: string }> | null;
	sessions: readonly AgentSessionStatus[];
	subagents: readonly SubagentStatus[];
}>;

export interface AgentRuntimePort {
	open(spec: AgentSessionSpec): AgentSession;
	restore(spec: AgentSessionSpec, sessionId: string): Promise<AgentSession | undefined>;
	listModels(): readonly AgentModel[];
	status(): AgentRuntimeStatus;
}
