import type {
	AgentStatus,
	Conversation,
	EventExecution,
	HomeAssistant,
	ProviderUsage,
	ProviderUsageStatus,
	Task,
	TaskReport,
} from "../api/snapshot-types";

// バッジの色の種類。styles/badge.css の .tone-* と対応する。
type Tone = "ok" | "busy" | "wait" | "bad" | "idle" | "accent";

export type StatusLabel = Readonly<{ label: string; tone: Tone }>;

export const AGENT_AUTH_LABELS = {
	ready: { label: "ChatGPT 認証済み", tone: "ok" },
	auth_required: { label: "ChatGPT 再ログインが必要", tone: "bad" },
	missing: { label: "ChatGPT 未ログイン", tone: "bad" },
} as const satisfies Record<AgentStatus["auth"], StatusLabel>;

export const CONVERSATION_PHASE_LABELS = {
	collecting: { label: "入力の待ち合わせ", tone: "wait" },
	opening: { label: "セッション準備中", tone: "busy" },
	running: { label: "考え中", tone: "busy" },
	retry_wait: { label: "再試行待ち", tone: "bad" },
	idle: { label: "待機中", tone: "idle" },
	closing: { label: "終了処理中", tone: "wait" },
} as const satisfies Record<Conversation["phase"], StatusLabel>;

export const SAVING_MEMORY_LABEL: StatusLabel = { label: "記憶を保存中", tone: "busy" };

export const EVENT_PHASE_LABELS = {
	opening: { label: "セッション準備中", tone: "busy" },
	running: { label: "考え中", tone: "busy" },
	retry_wait: { label: "再試行待ち", tone: "bad" },
} as const satisfies Record<EventExecution["phase"], StatusLabel>;

export const TASK_STATUS_LABELS = {
	running: { label: "作業中", tone: "busy" },
	waiting_input: { label: "返答待ち", tone: "wait" },
	queued: { label: "順番待ち", tone: "idle" },
	failed: { label: "失敗", tone: "bad" },
	completed: { label: "完了", tone: "ok" },
	cancelled: { label: "取消", tone: "idle" },
} as const satisfies Record<Task["status"], StatusLabel>;

export const REQUEST_KIND_LABELS = {
	instructions: { label: "指示", tone: "accent" },
	message: { label: "追加指示", tone: "accent" },
} as const satisfies Record<string, StatusLabel>;

export const REPORT_KIND_LABELS = {
	progress: { label: "進捗", tone: "idle" },
	milestone: { label: "節目", tone: "busy" },
	question: { label: "質問", tone: "wait" },
	result: { label: "結果", tone: "ok" },
	failure: { label: "失敗", tone: "bad" },
} as const satisfies Record<TaskReport["kind"], StatusLabel>;

export const RUNNING_LABEL: StatusLabel = { label: "実行中", tone: "busy" };

export const HOME_ASSISTANT_PHASE_LABELS = {
	connected: { label: "接続済み", tone: "ok" },
	connecting: { label: "接続中", tone: "wait" },
	waiting_retry: { label: "再接続待ち", tone: "bad" },
} as const satisfies Record<HomeAssistant["connection"]["phase"], StatusLabel>;

export const WATCH_CONFIG_LABELS = {
	missing: { label: "home-assistant.toml なし", tone: "idle" },
	valid: { label: "有効", tone: "ok" },
	invalid: { label: "不正", tone: "bad" },
} as const satisfies Record<HomeAssistant["watchConfig"]["status"], StatusLabel>;

export const USAGE_PROVIDER_LABELS = {
	"claude-code": "Claude Code",
	"openai-codex": "Codex（ChatGPT）",
	antigravity: "Antigravity",
} as const satisfies Record<ProviderUsageStatus["provider"], string>;

export const USAGE_UNAVAILABLE_LABELS = {
	not_installed: "CLIが入っていません",
	logged_out: "ログインしていません",
	no_plan_limits: "使用枠のないアカウントです",
} as const satisfies Record<Extract<ProviderUsage, { status: "unavailable" }>["reason"], string>;
