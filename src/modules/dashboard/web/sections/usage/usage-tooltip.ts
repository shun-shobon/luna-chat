import { formatTokenCount } from "../../format/tokens";
import type { UsageChartRow } from "./usage-aggregation";

// グラフのツールチップの文面。その日に使った項目と合計を整数で並べる。
export function describeDay(
	rows: readonly UsageChartRow[],
	labelOf: (key: string) => string,
): string {
	const first = rows[0];
	if (first === undefined) {
		return "";
	}

	const lines = rows
		.filter((row) => row.tokens > 0)
		.map((row) => `${labelOf(row.series)}: ${formatTokenCount(row.tokens)}`);
	const total = rows.reduce((sum, row) => sum + row.tokens, 0);

	return [first.date, ...lines, `合計: ${formatTokenCount(total)}`].join("\n");
}
