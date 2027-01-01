import type {
	AgentStatus,
	Conversation,
	EventExecution,
	HomeAssistant,
	ProviderUsage,
	ProviderUsageStatus,
	SourceView,
	TriggerView,
	WorkerStop,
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
	compacting: { label: "文脈を圧縮中", tone: "busy" },
	idle: { label: "待機中", tone: "idle" },
	closing: { label: "終了処理中", tone: "wait" },
} as const satisfies Record<Conversation["phase"], StatusLabel>;

export const SAVING_MEMORY_LABEL: StatusLabel = { label: "記憶を保存中", tone: "busy" };

export const EVENT_PHASE_LABELS = {
	opening: { label: "セッション準備中", tone: "busy" },
	running: { label: "考え中", tone: "busy" },
	retry_wait: { label: "再試行待ち", tone: "bad" },
	compacting: { label: "文脈を圧縮中", tone: "busy" },
} as const satisfies Record<EventExecution["phase"], StatusLabel>;

export const WORKER_RUNNING_LABEL: StatusLabel = { label: "動作中", tone: "busy" };

export const WORKER_STOP_LABELS = {
	finished: { label: "停止中", tone: "idle" },
	run_failed: { label: "失敗で停止", tone: "bad" },
	interrupted: { label: "中断で停止", tone: "bad" },
	stopped: { label: "止められた", tone: "idle" },
} as const satisfies Record<WorkerStop["reason"], StatusLabel>;

export const WORKER_ENTRY_LABELS = {
	instructions: { label: "依頼", tone: "accent" },
	received: { label: "受信", tone: "accent" },
	sent: { label: "送信", tone: "ok" },
} as const satisfies Record<string, StatusLabel>;

export const RUNNING_LABEL: StatusLabel = { label: "実行中", tone: "busy" };

export const HOME_ASSISTANT_PHASE_LABELS = {
	connected: { label: "接続済み", tone: "ok" },
	connecting: { label: "接続中", tone: "wait" },
	waiting_retry: { label: "再接続待ち", tone: "bad" },
} as const satisfies Record<HomeAssistant["connection"]["phase"], StatusLabel>;

export const TRIGGER_STATUS_LABELS = {
	waiting: { label: "待機中", tone: "ok" },
	done: { label: "終わった", tone: "idle" },
	expired: { label: "期限切れ", tone: "idle" },
} as const satisfies Record<TriggerView["status"], StatusLabel>;

export const TRIGGER_INVALID_LABEL: StatusLabel = { label: "triggers.toml が不正", tone: "bad" };

export const TRIGGER_UNAVAILABLE_LABEL: StatusLabel = { label: "発火できない", tone: "bad" };

export const SOURCE_STATUS_LABELS = {
	running: { label: "実行中", tone: "ok" },
	waiting: { label: "次の実行待ち", tone: "idle" },
} as const satisfies Record<SourceView["status"], StatusLabel>;

export const SOURCE_INVALID_LABEL: StatusLabel = { label: "sources.toml が不正", tone: "bad" };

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
