import type { ProviderUsage, ProviderUsageStatus } from "../../api/snapshot-types";
import { Card, CardTop } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { Panel } from "../../components/panel";
import { Clock, Remaining } from "../../components/time-text";
import { USAGE_PROVIDER_LABELS, USAGE_UNAVAILABLE_LABELS } from "../../labels/status-labels";
import { describeWindow, quotaTone } from "./quota-window";
import type { NamedQuotaWindow } from "./quota-window";

function QuotaMeter({ limitName, window }: NamedQuotaWindow) {
	const label = describeWindow({ limitName, window });
	const percent = Math.round(window.usedPercent);

	return (
		<div className="quota">
			<div className="quota-text">
				<span>{label}</span>
				<b>{`${String(percent)}%`}</b>
			</div>
			<div className={`quota-track quota-${quotaTone(window.usedPercent)}`} aria-hidden="true">
				<div className="quota-fill" style={{ width: `${String(Math.min(100, percent))}%` }} />
			</div>
			{window.resetsAt == null ? null : (
				<div className="sublabel">
					{"リセット "}
					<Remaining until={window.resetsAt} />
					{"（"}
					<Clock at={window.resetsAt} />
					{"）"}
				</div>
			)}
		</div>
	);
}

function UsageBody({ usage }: Readonly<{ usage: ProviderUsage }>) {
	if (usage.status === "unavailable") {
		return <EmptyState message={USAGE_UNAVAILABLE_LABELS[usage.reason]} />;
	}

	const windows = usage.limits.flatMap((limit) =>
		limit.windows.map((window) => ({ limitName: limit.name, window })),
	);
	if (windows.length === 0) {
		return <EmptyState message="使用率の情報がありません" />;
	}

	return (
		<>
			{windows.map(({ limitName, window }) => (
				<QuotaMeter
					key={`${limitName ?? ""}:${String(window.windowMinutes)}`}
					limitName={limitName}
					window={window}
				/>
			))}
			<div className="sublabel">
				{"取得 "}
				<Clock at={usage.fetchedAt} />
			</div>
		</>
	);
}

function ProviderCard({ status }: Readonly<{ status: ProviderUsageStatus }>) {
	const { provider, usage, lastError } = status;
	const plan = usage?.status === "available" ? usage.planType : null;

	return (
		<Card>
			<CardTop title={USAGE_PROVIDER_LABELS[provider]}>
				{plan == null ? null : <span className="sublabel">{plan}</span>}
			</CardTop>
			{usage == null && lastError == null ? <EmptyState message="取得中…" /> : null}
			{usage == null ? null : <UsageBody usage={usage} />}
			{lastError == null ? null : (
				<p className="quota-error status-error">
					{usage == null ? "取得できません: " : "更新に失敗しました: "}
					{lastError.message}
				</p>
			)}
		</Card>
	);
}

export function QuotaPanel({ statuses }: Readonly<{ statuses: readonly ProviderUsageStatus[] }>) {
	return (
		<Panel title="使用枠" wide>
			<div className="quota-grid">
				{statuses.map((status) => (
					<ProviderCard key={status.provider} status={status} />
				))}
			</div>
		</Panel>
	);
}
