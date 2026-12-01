import { barY, colorLegend, defineChart } from "@tanstack/charts";
import type { ChartPoint } from "@tanstack/charts";
import { Chart } from "@tanstack/charts/react";
import { scaleBand } from "@tanstack/charts/scales/band";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { tooltip } from "@tanstack/charts/tooltip";
import { useMemo } from "react";

import { TOKEN_FIELDS } from "../../../domain/token-usage";
import type { TokenField } from "../../../domain/token-usage";
import { formatTokenCount, formatTokensCompact } from "../../format/tokens";
import { toChartRows } from "./usage-aggregation";
import type { DailyTotal, UsageChartRow } from "./usage-aggregation";

const CHART_HEIGHT_PX = 260;

// 項目ごとの色。ライトとダークの値は styles/usage.css で定める。
const FIELD_COLORS = {
	input: "var(--usage-input)",
	output: "var(--usage-output)",
	cacheRead: "var(--usage-cache-read)",
	cacheWrite: "var(--usage-cache-write)",
} as const satisfies Record<TokenField, string>;

// 横軸は「11/30」のように月日だけを見せる。
function formatMonthDay(date: string): string {
	const [, month, day] = date.split("-");
	return `${String(Number(month))}/${String(Number(day))}`;
}

// ツールチップは、その日の4項目と合計を整数で並べる。
function describeDay(points: readonly ChartPoint<UsageChartRow>[]): string {
	const first = points[0];
	if (first === undefined) {
		return "";
	}

	const lines = points.map(
		(point) => `${point.datum.field}: ${formatTokenCount(point.datum.tokens)}`,
	);
	const total = points.reduce((sum, point) => sum + point.datum.tokens, 0);

	return [first.datum.date, ...lines, `合計: ${formatTokenCount(total)}`].join("\n");
}

function createUsageChart(rows: readonly UsageChartRow[]) {
	return defineChart({
		marks: [
			// 同じ日付の行は暗黙に積み上がる。
			barY(rows, {
				x: "date",
				y: "tokens",
				color: "field",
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
			domain: TOKEN_FIELDS,
			range: TOKEN_FIELDS.map((field) => FIELD_COLORS[field]),
			legend: colorLegend(),
		},
		focus: "group-x",
		tooltip: {
			use: tooltip,
			sort: "color-domain",
			formatGroup: describeDay,
		},
	});
}

export function UsageChart({ totals }: Readonly<{ totals: readonly DailyTotal[] }>) {
	const definition = useMemo(() => createUsageChart(toChartRows(totals)), [totals]);

	return (
		<Chart
			className="usage-chart"
			definition={definition}
			height={CHART_HEIGHT_PX}
			ariaLabel="日別トークン使用量の積み上げ棒グラフ"
		/>
	);
}
