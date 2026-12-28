import { formatTokenCount } from "../../format/tokens";
import { sumSegments } from "./usage-aggregation";
import type { SeriesTokens } from "./usage-aggregation";

export function UsageTotals({ totals }: Readonly<{ totals: readonly SeriesTokens[] }>) {
	return (
		<dl className="usage-totals">
			{totals.map(({ series, tokens }) => (
				<div key={series.key}>
					<dt>{series.label}</dt>
					<dd>{formatTokenCount(tokens)}</dd>
				</div>
			))}
			<div>
				<dt>合計</dt>
				<dd>{formatTokenCount(sumSegments(totals))}</dd>
			</div>
		</dl>
	);
}
