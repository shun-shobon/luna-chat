import { barY, colorLegend, colorLegendItems, defineChart } from "@tanstack/charts";
import { Chart } from "@tanstack/charts/react";
import { scaleBand } from "@tanstack/charts/scales/band";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { tooltip } from "@tanstack/charts/tooltip";
import { useMemo } from "react";

import { formatTokensCompact } from "../../format/tokens";
import { toChartRows } from "./usage-aggregation";
import type { UsageChartRow, UsageSummary } from "./usage-aggregation";
import type { UsageSeries } from "./usage-breakdown";
import { describeDay } from "./usage-tooltip";

const CHART_HEIGHT_PX = 260;

// 横軸は「11/30」のように月日だけを見せる。
function formatMonthDay(date: string): string {
	const [, month, day] = date.split("-");
	return `${String(Number(month))}/${String(Number(day))}`;
}

function createUsageChart(rows: readonly UsageChartRow[], series: readonly UsageSeries[]) {
	const labels = new Map(series.map(({ key, label }) => [key, label]));
	const labelOf = (key: string): string => {
		const label = labels.get(key);
		if (label === undefined) {
			throw new Error(`Unknown usage series: ${key}.`);
		}
		return label;
	};

	return defineChart({
		marks: [
			// 同じ日付の行は暗黙に積み上がる。
			barY(rows, {
				x: "date",
				y: "tokens",
				color: "series",
			}),
		],
		scales: {
			x: {
				scale: () => scaleBand().padding(0.2),
				axis: { ticks: { format: formatMonthDay } },
			},
			y: {
				scale: scaleLinear,
				nice: true,
				grid: true,
				axis: { ticks: { format: formatTokensCompact } },
			},
		},
		color: {
			domain: series.map(({ key }) => key),
			range: series.map(({ color }) => color),
			legend: colorLegend<string>({
				items: colorLegendItems({ justify: "start", gap: 16, label: { format: labelOf } }),
			}),
		},
		focus: "group-x",
		tooltip: {
			use: tooltip,
			sort: "color-domain",
			formatGroup: (points) =>
				describeDay(
					points.map((point) => point.datum),
					labelOf,
				),
		},
	});
}

export function UsageChart({ summary }: Readonly<{ summary: UsageSummary }>) {
	const definition = useMemo(() => {
		const series = summary.totals.map((total) => total.series);
		return createUsageChart(toChartRows(summary.days), series);
	}, [summary]);

	return (
		<Chart
			className="usage-chart"
			definition={definition}
			height={CHART_HEIGHT_PX}
			ariaLabel="日別トークン使用量の積み上げ棒グラフ"
		/>
	);
}
