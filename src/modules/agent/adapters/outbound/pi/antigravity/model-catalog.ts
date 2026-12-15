import type { Model, ModelThinkingLevel } from "@earendil-works/pi-ai";

export const PROVIDER_ID = "antigravity";
export const API_ID = "antigravity-cloud-code";
export const BASE_URL = "process://antigravity";

type AntigravityModel = Model<typeof API_ID>;

// agy の推論強度は、モデルの ID の末尾（CLI のスラッグ）と生成要求の thinkingLevel の組で表す。
// agy 1.5.17 が送る値を実機で確かめた（xhigh だけ数値の 100 になる）。
const THINKING_LEVELS = {
	low: { suffix: "low", wire: "LOW" },
	medium: { suffix: "medium", wire: "MEDIUM" },
	high: { suffix: "high", wire: "HIGH" },
	xhigh: { suffix: "xhigh", wire: 100 },
} as const satisfies Partial<Record<ModelThinkingLevel, { suffix: string; wire: string | number }>>;

type SupportedThinkingLevel = keyof typeof THINKING_LEVELS;
type AntigravityThinking = (typeof THINKING_LEVELS)[SupportedThinkingLevel];

function isSupportedThinkingLevel(level: string): level is SupportedThinkingLevel {
	return Object.hasOwn(THINKING_LEVELS, level);
}

const THINKING_LEVEL_MAP = {
	off: null,
	minimal: null,
	low: THINKING_LEVELS.low.suffix,
	medium: THINKING_LEVELS.medium.suffix,
	high: THINKING_LEVELS.high.suffix,
	xhigh: THINKING_LEVELS.xhigh.suffix,
	max: null,
};

// 料金はサブスクリプションと Antigravity の枠で払うため0にする。
const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export const ANTIGRAVITY_MODELS: readonly AntigravityModel[] = [
	{
		id: "gemini-4-neon",
		name: "Gemini 4 Neon",
		api: API_ID,
		provider: PROVIDER_ID,
		baseUrl: BASE_URL,
		reasoning: true,
		input: ["text", "image"],
		cost: NO_COST,
		// 文脈長は公式の値。最大出力は agy 1.5.17 の fetchAvailableModels が Neon に報告する値。
		contextWindow: 524_288,
		maxTokens: 262_144,
		thinkingLevelMap: THINKING_LEVEL_MAP,
	},
	{
		id: "gemini-4-hydrogen",
		name: "Gemini 4 Hydrogen",
		api: API_ID,
		provider: PROVIDER_ID,
		baseUrl: BASE_URL,
		reasoning: true,
		input: ["text", "image"],
		cost: NO_COST,
		// agy 1.5.17 の fetchAvailableModels と ACP の usage_update が報告する値。
		contextWindow: 1_048_576,
		maxTokens: 262_144,
		thinkingLevelMap: THINKING_LEVEL_MAP,
	},
];

// agy の ACP で選ぶモデル（configOptions の model）と推論強度（thought_level）、生成要求に載る CLI のスラッグ。
export type AntigravitySelection = Readonly<{
	configModel: string;
	configThought: string;
	slug: string;
	thinkingLevel: AntigravityThinking["wire"];
}>;

export function antigravitySelection(
	modelId: string,
	reasoning: string | undefined,
): AntigravitySelection {
	if (!ANTIGRAVITY_MODELS.some((model) => model.id === modelId)) {
		throw new Error(`Unknown Antigravity model: ${modelId}`);
	}
	if (reasoning === undefined || !isSupportedThinkingLevel(reasoning)) {
		throw new Error(
			`Antigravity ${modelId} needs a thinking level of low, medium, high, or xhigh (got ${reasoning ?? "none"})`,
		);
	}
	const thinking = THINKING_LEVELS[reasoning];
	return {
		configModel: modelId,
		configThought: thinking.suffix,
		slug: `${modelId}-${thinking.suffix}`,
		thinkingLevel: thinking.wire,
	};
}
