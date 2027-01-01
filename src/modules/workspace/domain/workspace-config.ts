type ThinkingSetting = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

export type ModelSetting = Readonly<{ provider: string; model: string; thinking: ThinkingSetting }>;

// 依頼元のエージェントが名前で選ぶ作業エージェントのモデル。説明は選ぶ手がかりとしてモデルに見せる。
type WorkerChoiceSetting = Readonly<ModelSetting & { description: string }>;

export type WorkerSetting = Readonly<{
	default: string;
	choices: Readonly<Record<string, WorkerChoiceSetting>>;
}>;

export type WorkspaceConfig = {
	agent: {
		requestTimeoutMs: number;
		transcriptCleanupEnabled: boolean;
		transcriptCleanupIntervalMs: number;
		transcriptRetentionMs: number;
	};
	discord: {
		allowDm: boolean;
		allowedChannelIds: string[];
		debounceMs: number;
		initialHistoryLimit: number;
		sessionIdleMs: number;
		typingIdleMs: number;
	};
	heartbeat: {
		enabled: boolean;
		maxIntervalMs: number;
		minIntervalMs: number;
	};
	memory: {
		enabled: boolean;
		maintenanceCron: string;
	};
	models: {
		conversation: ModelSetting;
		event: ModelSetting;
		// 音声モードで声の返事を担う速いモデル（表）。
		voice: ModelSetting;
		worker: WorkerSetting;
		subagent: Readonly<{ explore: ModelSetting; general: ModelSetting }>;
	};
	voice?: VoiceSetting;
};

export type VoiceSetting = {
	// speech.cpp の OpenAI 互換 API。
	sttUrl: URL;
	silenceMs: number;
	turnWaitMs: number;
	unfinishedTurnWaitMs: number;
	interruptModel: Readonly<{ provider: string; model: string }>;
	// speech.cpp の OpenAI 互換 API。tags は、読み方の指示に文中のタグを読むモデル（Irodori-TTS v5）かどうか。
	tts: Readonly<{ url: URL; voice: string; speed: number; tags: boolean }>;
};

const DEFAULT_MODEL: ModelSetting = {
	provider: "openai-codex",
	model: "gpt-6.2-sol",
	thinking: "medium",
};

export const DEFAULT_WORKSPACE_CONFIG: WorkspaceConfig = {
	agent: {
		requestTimeoutMs: 300_000,
		transcriptCleanupEnabled: true,
		transcriptCleanupIntervalMs: 86_400_000,
		transcriptRetentionMs: 604_800_000,
	},
	discord: {
		allowDm: true,
		allowedChannelIds: [],
		debounceMs: 5_000,
		initialHistoryLimit: 20,
		sessionIdleMs: 3_300_000,
		typingIdleMs: 10_000,
	},
	heartbeat: {
		enabled: true,
		maxIntervalMs: 2_700_000,
		minIntervalMs: 900_000,
	},
	memory: {
		enabled: true,
		maintenanceCron: "0 4 * * *",
	},
	models: {
		conversation: DEFAULT_MODEL,
		event: DEFAULT_MODEL,
		voice: { provider: "claude-code", model: "claude-haiku-5-5", thinking: "off" },
		worker: {
			default: "standard",
			choices: {
				standard: {
					provider: "claude-code",
					model: "claude-opus-5-6",
					thinking: "medium",
					description: "Most background work: research, coding, and file or media production.",
				},
				light: {
					provider: "claude-code",
					model: "claude-sonnet-5-6",
					thinking: "medium",
					description:
						"Simple, well-defined work such as collecting information or routine file edits.",
				},
				heavy: {
					provider: "claude-code",
					model: "claude-fable-5-2",
					thinking: "high",
					description:
						"Hard work that needs deep reasoning, such as complex implementation, debugging, or design.",
				},
			},
		},
		subagent: {
			explore: { provider: "claude-code", model: "claude-sonnet-5-6", thinking: "low" },
			general: { provider: "claude-code", model: "claude-sonnet-5-6", thinking: "medium" },
		},
	},
};
