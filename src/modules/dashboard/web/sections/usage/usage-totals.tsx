import { sumTokenFields, TOKEN_FIELDS } from "../../../domain/token-usage";
import type { TokenCounts } from "../../../domain/token-usage";
import { formatTokenCount } from "../../format/tokens";

export function UsageTotals({ total }: Readonly<{ total: TokenCounts }>) {
	return (
		<dl className="usage-totals">
			{TOKEN_FIELDS.map((field) => (
				<div key={field}>
					<dt>{field}</dt>
					<dd>{formatTokenCount(total[field])}</dd>
				</div>
			))}
			<div>
				<dt>合計</dt>
				<dd>{formatTokenCount(sumTokenFields(total))}</dd>
			</div>
		</dl>
	);
}
