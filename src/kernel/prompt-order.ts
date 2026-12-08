// 開発者指示の断片の並び。プラグインの読み込み順に左右されず、同じ構成なら同じシステムプロンプトになるよう、
// 数値を1か所の表にして一目で並びを読めるようにする。同じ数値の断片は名前の順に並ぶ。
export const PROMPT_ORDER = {
	lunaCore: 100,
	lunaConversationGuide: 110,
	sessionEnd: 120,
	event: 120,
	taskWorker: 100,
	discordCapability: 200,
	taskBoard: 300,
	assist: 400,
	voice: 500,
	homeAssistantTool: 600,
	homeAssistantWatch: 610,
	minecraftWorker: 700,
} as const satisfies Readonly<Record<string, number>>;
