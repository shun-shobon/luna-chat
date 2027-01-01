import { z } from "zod";

import { tokenCountsSchema, usageGroupSchema, UsageGroupTally } from "../domain/token-usage";
import type { UsageGroup } from "../domain/token-usage";

const modelSelectionSchema = z.object({
	provider: z.string(),
	model: z.string().min(1),
});

// セッション記録の行のうち、使用量の集計に使う種類だけを読む。それ以外の行は検証に失敗させて飛ばす。
const transcriptEntrySchema = z.discriminatedUnion("type", [
	z.object({
		// 止まった作業エージェントの続きは、同じファイルに session_restore を追記して再開する。
		type: z.enum(["session_open", "session_restore"]),
		kind: z.string().min(1),
		model: modelSelectionSchema,
	}),
	z.object({
		type: z.literal("model_change"),
		model: modelSelectionSchema,
	}),
	z.object({
		type: z.literal("message"),
		message: z.object({
			role: z.literal("assistant"),
			provider: z.string().optional(),
			model: z.string().min(1).optional(),
			// PI形式の usage だけを数え、プロバイダーの生レスポンスにある使用量は見ない。
			usage: tokenCountsSchema,
		}),
	}),
	z.object({
		// 会話を要約させたリクエスト。応答は会話に入らず、message の行には残らない。
		type: z.literal("compaction"),
		model: modelSelectionSchema,
		usage: tokenCountsSchema,
	}),
]);

// 途中まで読んだ集計を保存し、続きから読むための状態。
export const transcriptUsageStateSchema = z.strictObject({
	kind: z.string().nullable(),
	currentModel: z.string().nullable(),
	groups: z.array(usageGroupSchema),
});

type TranscriptUsageState = z.infer<typeof transcriptUsageStateSchema>;

type ModelName = Readonly<{ provider?: string | undefined; model?: string | undefined }>;

function formatModelName(selection: ModelName): string | null {
	if (selection.model === undefined) {
		return null;
	}

	if (selection.provider === undefined) {
		return selection.model;
	}

	return `${selection.provider}/${selection.model}`;
}

function parseJsonLine(line: string): unknown {
	try {
		return JSON.parse(line);
	} catch {
		// 書きかけや壊れた行は集計から除き、残りの行は読み続ける。
		return undefined;
	}
}

// 1つのセッション記録ファイルを先頭から読んだ結果。追記分を足すときは clone してから読む。
export class TranscriptUsage {
	#kind: string | null = null;
	#currentModel: string | null = null;
	readonly #tally = new UsageGroupTally();

	static fromState(state: TranscriptUsageState): TranscriptUsage {
		const usage = new TranscriptUsage();
		usage.#kind = state.kind;
		usage.#currentModel = state.currentModel;
		usage.#tally.addAll(state.groups);
		return usage;
	}

	toState(): TranscriptUsageState {
		return { kind: this.#kind, currentModel: this.#currentModel, groups: this.groups() };
	}

	readLine(line: string): void {
		const entry = transcriptEntrySchema.safeParse(parseJsonLine(line));
		if (!entry.success) {
			return;
		}

		switch (entry.data.type) {
			case "session_open":
			case "session_restore": {
				this.#kind = entry.data.kind;
				this.#currentModel = formatModelName(entry.data.model);
				return;
			}
			case "model_change": {
				this.#currentModel = formatModelName(entry.data.model);
				return;
			}
			case "message": {
				const { message } = entry.data;
				// 応答にモデル名があればそれを、なければ直前に選ばれていたモデルを使う。
				const model = formatModelName(message) ?? this.#currentModel;
				this.#tally.add({ model, kind: this.#kind, ...message.usage });
				return;
			}
			case "compaction": {
				const { model, usage } = entry.data;
				this.#tally.add({ model: formatModelName(model), kind: this.#kind, ...usage });
				return;
			}
			default: {
				const unexpected: never = entry.data;
				throw new Error(`Unexpected transcript entry: ${JSON.stringify(unexpected)}.`);
			}
		}
	}

	groups(): UsageGroup[] {
		return this.#tally.groups();
	}

	clone(): TranscriptUsage {
		return TranscriptUsage.fromState(this.toState());
	}
}
