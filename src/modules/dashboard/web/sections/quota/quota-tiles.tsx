import type { ProviderUsageStatus } from "../../api/snapshot-types";
import { KpiTile } from "../../components/kpi-tile";
import { Clock } from "../../components/time-text";
import { USAGE_PROVIDER_LABELS, USAGE_UNAVAILABLE_LABELS } from "../../labels/status-labels";
import { describeWindow, tightestWindow } from "./quota-window";

// 概要では、提供元ごとに最も使用率の高い枠だけを見せる。
function QuotaTile({ status }: Readonly<{ status: ProviderUsageStatus }>) {
	const label = `使用枠 ${USAGE_PROVIDER_LABELS[status.provider]}`;
	const { usage, lastError } = status;

	if (usage == null) {
		return (
			<KpiTile label={label} value="—" sub={lastError == null ? "取得中" : "取得できません"} />
		);
	}
	if (usage.status === "unavailable") {
		return <KpiTile label={label} value="—" sub={USAGE_UNAVAILABLE_LABELS[usage.reason]} />;
	}

	const tightest = tightestWindow(usage);
	if (tightest === undefined) {
		return <KpiTile label={label} value="—" sub="使用率の情報がありません" />;
	}

	const { usedPercent, resetsAt } = tightest.window;
	return (
		<KpiTile
			label={label}
			value={`${String(Math.round(usedPercent))}%`}
			sub={
				<>
					{describeWindow(tightest)}
					{resetsAt == null ? null : (
						<>
							{" · リセット "}
							<Clock at={resetsAt} />
						</>
					)}
				</>
			}
		/>
	);
}

export function QuotaTiles({ statuses }: Readonly<{ statuses: readonly ProviderUsageStatus[] }>) {
	return (
		<div className="kpis">
			{statuses.map((status) => (
				<QuotaTile key={status.provider} status={status} />
			))}
		</div>
	);
}
