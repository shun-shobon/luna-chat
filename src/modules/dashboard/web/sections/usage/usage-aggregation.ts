import type { UsageDay } from "../../../domain/token-usage";
import type { UsageBreakdown, UsageSeries } from "./usage-breakdown";
import { matchesFilter } from "./usage-filter";
import type { UsageFilter } from "./usage-filter";

export type SeriesTokens = Readonly<{ series: UsageSeries; tokens: number }>;

export type DailyUsage = Readonly<{ date: string; segments: readonly SeriesTokens[] }>;

export type UsageSummary = Readonly<{
	days: readonly DailyUsage[];
	totals: readonly SeriesTokens[];
}>;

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
