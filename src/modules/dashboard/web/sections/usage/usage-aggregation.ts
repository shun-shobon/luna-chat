import type { UsageDay } from "../../../domain/token-usage";
import type { UsageBreakdown, UsageSeries } from "./usage-breakdown";
import { matchesFilter } from "./usage-filter";
import type { UsageFilter } from "./usage-filter";

export type SeriesTokens = Readonly<{ series: UsageSeries; tokens: number }>;

// 1日分の使用量。segments はどの日も同じ項目を同じ順に持ち、使用量のない項目は0にする。
export type DailyUsage = Readonly<{ date: string; segments: readonly SeriesTokens[] }>;

export type UsageSummary = Readonly<{
	days: readonly DailyUsage[];
	// 期間の合計。使用量のない項目は含まない。
	totals: readonly SeriesTokens[];
}>;

// 積み上げ棒グラフの1区画。
export type UsageChartRow = Readonly<{ date: string; series: string; tokens: number }>;

export function sumSegments(segments: readonly SeriesTokens[]): number {
	return segments.reduce((sum, segment) => sum + segment.tokens, 0);
}

function summarizeDay(day: UsageDay, filter: UsageFilter, breakdown: UsageBreakdown): DailyUsage {
	const tokensByKey = new Map<string, number>();

	for (const group of day.groups.filter((candidate) => matchesFilter(candidate, filter))) {
		for (const [key, tokens] of breakdown.split(group)) {
			tokensByKey.set(key, (tokensByKey.get(key) ?? 0) + tokens);
		}
	}

	return {
		date: day.date,
		segments: breakdown.series.map((series) => ({
			series,
			tokens: tokensByKey.get(series.key) ?? 0,
		})),
	};
}

// 絞り込みに合う組だけを日ごとに足し、内訳の項目に分ける。
export function summarizeUsage(
	days: readonly UsageDay[],
	filter: UsageFilter,
	breakdown: UsageBreakdown,
): UsageSummary {
	const summarized = days.map((day) => summarizeDay(day, filter, breakdown));

	const totals = breakdown.series
		.map((series, index): SeriesTokens => ({
			series,
			tokens: summarized.reduce((sum, day) => sum + (day.segments[index]?.tokens ?? 0), 0),
		}))
		.filter(({ tokens }) => tokens > 0);

	// 絞り込みで使用量がなくなった項目を、凡例と表の列に残さない。
	const usedKeys = new Set(totals.map(({ series }) => series.key));

	return {
		days: summarized.map(({ date, segments }) => ({
			date,
			segments: segments.filter(({ series }) => usedKeys.has(series.key)),
		})),
		totals,
	};
}

export function toChartRows(days: readonly DailyUsage[]): UsageChartRow[] {
	return days.flatMap(({ date, segments }) =>
		segments.map(({ series, tokens }) => ({ date, series: series.key, tokens })),
	);
}
