import { addTokenCounts, TOKEN_FIELDS, ZERO_TOKENS } from "../../../domain/token-usage";
import type { TokenCounts, TokenField, UsageDay } from "../../../domain/token-usage";
import { matchesFilter } from "./usage-filter";
import type { UsageFilter } from "./usage-filter";

export type DailyTotal = Readonly<{ date: string; counts: TokenCounts }>;

// 積み上げ棒グラフの1区画。日付ごとに4項目を1行ずつ持つ。
export type UsageChartRow = Readonly<{ date: string; field: TokenField; tokens: number }>;

// 絞り込みに合う組だけを日ごとに足し合わせる。
export function dailyTotals(days: readonly UsageDay[], filter: UsageFilter): DailyTotal[] {
	return days.map((day) => {
		const matched = day.groups.filter((group) => matchesFilter(group, filter));
		const counts = matched.reduce<TokenCounts>(addTokenCounts, ZERO_TOKENS);

		return { date: day.date, counts };
	});
}

export function periodTotal(totals: readonly DailyTotal[]): TokenCounts {
	return totals.reduce<TokenCounts>((sum, day) => addTokenCounts(sum, day.counts), ZERO_TOKENS);
}

export function toChartRows(totals: readonly DailyTotal[]): UsageChartRow[] {
	return totals.flatMap((day) => {
		return TOKEN_FIELDS.map((field) => ({ date: day.date, field, tokens: day.counts[field] }));
	});
}
