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

// モデルへ渡す入力。kind で種類を区別したまま記録し、LLMには <luna_input kind="..."> で包んだuser文として渡す。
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

// アダプターが自前で用意する汎用ツール。どれを渡すかは実行の種類ごとに決める。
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

// サブエージェントのセッションを、始めたセッションと結び付けて記録に残すための情報。
export type SubagentOrigin = Readonly<{ parentSessionId: string; title: string }>;

export type AgentSessionSpec = Readonly<{
	kind: AgentSessionKind;
	label: string;
	cwd: string;
	systemPrompt: string;
	// システムプロンプトの続きを名前付きの区画で返す。リクエストの前に呼び直し、変わった区画だけを会話の途中で差し替える。
	promptSections: () => Readonly<Record<string, string>>;
	model: ModelSelection;
	tools: readonly AgentTool[];
	harnessTools: readonly HarnessToolName[];
	// サブエージェントのセッションだけが持つ。
	subagentOrigin: SubagentOrigin | undefined;
	// harnessTools に subagent を含むセッションだけが持つ。始めるたびに呼び、その時点の設定で組み立てる。
	createSubagentSpec:
		| ((kind: SubagentKind, origin: SubagentOrigin) => AgentSessionSpec)
		| undefined;
	// リクエストごとに呼び、真なら高速モード（ChatGPTのFast、service_tier priority）で送る。使用枠の消費が増える。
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

// セッションの中で起きた、モデルの発言以外の動き。
export type AgentSessionActivity =
	| Readonly<{ kind: "tool_call"; toolName: string }>
	// シェルのバックグラウンド実行かサブエージェントが終わった。
	| Readonly<{ kind: "background_exit" }>;

export interface AgentSession {
	readonly id: string;
	// アイドルになるまで実行する。実行中に呼ぶと例外になる。
	run(messages: readonly AgentInputMessage[]): Promise<AgentRunResult>;
	// 実行中なら次のLLMリクエストの前に入る。アイドルなら次の run の入力の後に入る。
	steer(message: AgentInputMessage): void;
	abort(): Promise<void>;
	// 閉じるまで、動きが起きるたびに呼ぶ。
	observe(listener: (activity: AgentSessionActivity) => void): void;
	// 動いているバックグラウンド実行か、まだ run に入れていない完了通知があるか。
	hasBackground(): boolean;
	// 完了通知が届けば true、通知なしにすべて止まった（または何もない）なら false で解決する。
	// 届いた通知は次の run の入力の前に入るため、run([]) で続けられる。
	waitForBackground(): Promise<boolean>;
	// 残っているバックグラウンド実行を完了通知を出さずに止め、まだ run に入れていない完了通知も捨てる。
	stopBackground(): Promise<void>;
	setModel(model: ModelSelection): void;
	// 次の run を速く始めるための用意をする。モデルへは送らない。失敗しても次の run が用意なしで始まるだけなので知らせない。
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
				// null はプラン全体の枠。特定のモデルや機能だけの枠は、その名前を持つ。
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
	// 最後に取得できた結果。まだ一度も取得できていなければ null。
	usage: ProviderUsage | null;
	// 直近の取得が失敗していれば、その内容。
	lastError: Readonly<{ at: string; message: string }> | null;
}>;

export type SubagentStatus = Readonly<{
	id: string;
	agent: SubagentKind;
	title: string;
	parentLabel: string;
	model: ModelSelection;
	startedAt: string;
	// ツール名ごとの呼び出し回数。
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
	// 閉じたセッションを記録から同じIDで開き直す。記録がなければ undefined、開いたままか記録が読めなければ例外。
	restore(spec: AgentSessionSpec, sessionId: string): Promise<AgentSession | undefined>;
	listModels(): readonly AgentModel[];
	status(): AgentRuntimeStatus;
}
