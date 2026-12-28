import { formatTokenCount } from "../../format/tokens";
import { sumSegments } from "./usage-aggregation";
import type { UsageSummary } from "./usage-aggregation";

export function UsageTable({ summary }: Readonly<{ summary: UsageSummary }>) {
	return (
		<details className="usage-table">
			<summary>日別の内訳</summary>
			<div className="usage-table-scroll">
				<table>
					<thead>
						<tr>
							<th>保存日</th>
							{summary.totals.map(({ series }) => (
								<th key={series.key}>{series.label}</th>
							))}
							<th>合計</th>
						</tr>
					</thead>
					<tbody>
						{summary.days.map((day) => (
							<tr key={day.date}>
								<td>{day.date}</td>
								{day.segments.map(({ series, tokens }) => (
									<td key={series.key}>{formatTokenCount(tokens)}</td>
								))}
								<td>{formatTokenCount(sumSegments(day.segments))}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</details>
	);
}
