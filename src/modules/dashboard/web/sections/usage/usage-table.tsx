import { sumTokenFields, TOKEN_FIELDS } from "../../../domain/token-usage";
import { formatTokenCount } from "../../format/tokens";
import type { DailyTotal } from "./usage-aggregation";

export function UsageTable({ totals }: Readonly<{ totals: readonly DailyTotal[] }>) {
	return (
		<details className="usage-table">
			<summary>日別の内訳</summary>
			<table>
				<thead>
					<tr>
						<th>保存日</th>
						{TOKEN_FIELDS.map((field) => (
							<th key={field}>{field}</th>
						))}
						<th>合計</th>
					</tr>
				</thead>
				<tbody>
					{totals.map((day) => (
						<tr key={day.date}>
							<td>{day.date}</td>
							{TOKEN_FIELDS.map((field) => (
								<td key={field}>{formatTokenCount(day.counts[field])}</td>
							))}
							<td>{formatTokenCount(sumTokenFields(day.counts))}</td>
						</tr>
					))}
				</tbody>
			</table>
		</details>
	);
}
