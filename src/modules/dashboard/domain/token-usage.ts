import { z } from "zod";

// トークン数の4項目。合計・表・グラフはこの順に並べる。
export const TOKEN_FIELDS = ["input", "output", "cacheRead", "cacheWrite"] as const;

export type TokenField = (typeof TOKEN_FIELDS)[number];

// z.number() は Infinity と NaN を受け付けないため、負数だけを別に除く。
const tokenCountSchema = z.number().nonnegative();

export const tokenCountsSchema = z.object({
	input: tokenCountSchema,
	output: tokenCountSchema,
	cacheRead: tokenCountSchema,
	cacheWrite: tokenCountSchema,
});

export type TokenCounts = z.infer<typeof tokenCountsSchema>;

// モデルとセッション種類の組ごとの使用量。どちらも記録から特定できなければ null にする。
const usageGroupSchema = tokenCountsSchema.extend({
	model: z.string().nullable(),
	kind: z.string().nullable(),
});

export type UsageGroup = z.infer<typeof usageGroupSchema>;

const usageDaySchema = z.object({
	date: z.iso.date(),
	groups: z.array(usageGroupSchema).readonly(),
});

export type UsageDay = z.infer<typeof usageDaySchema>;

// GET /api/usage の応答。
export const dailyUsageSchema = z.array(usageDaySchema).readonly();

export const ZERO_TOKENS: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function addTokenCounts(left: TokenCounts, right: TokenCounts): TokenCounts {
	return {
		input: left.input + right.input,
		output: left.output + right.output,
		cacheRead: left.cacheRead + right.cacheRead,
		cacheWrite: left.cacheWrite + right.cacheWrite,
	};
}

export function sumTokenFields(counts: TokenCounts): number {
	return counts.input + counts.output + counts.cacheRead + counts.cacheWrite;
}

// モデルと種類が同じ組を1つにまとめながら使用量を足し合わせる。
export class UsageGroupTally {
	readonly #groups = new Map<string, UsageGroup>();

	add(group: UsageGroup): void {
		const key = JSON.stringify([group.model, group.kind]);
		const previous = this.#groups.get(key);

		if (previous === undefined) {
			this.#groups.set(key, group);
			return;
		}

		this.#groups.set(key, {
			model: group.model,
			kind: group.kind,
			...addTokenCounts(previous, group),
		});
	}

	addAll(groups: Iterable<UsageGroup>): void {
		for (const group of groups) {
			this.add(group);
		}
	}

	groups(): UsageGroup[] {
		return [...this.#groups.values()];
	}

	clone(): UsageGroupTally {
		const copy = new UsageGroupTally();
		copy.addAll(this.#groups.values());
		return copy;
	}
}
