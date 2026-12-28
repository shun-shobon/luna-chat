import { lazy, Suspense, useMemo, useState } from "react";

import type { UsageDay } from "../../../domain/token-usage";
import { useDailyUsage } from "../../api/use-daily-usage";
import { EmptyState } from "../../components/empty-state";
import { Panel } from "../../components/panel";
import { summarizeUsage } from "./usage-aggregation";
import { createBreakdown } from "./usage-breakdown";
import type { BreakdownField } from "./usage-breakdown";
import { UsageBreakdownSwitch } from "./usage-breakdown-switch";
import { keepAvailableSelection, NO_FILTER, selectionOptions } from "./usage-filter";
import type { UsageFilter } from "./usage-filter";
import { UsageFilters } from "./usage-filters";
import { UsageTable } from "./usage-table";
import { UsageTotals } from "./usage-totals";

// グラフのライブラリは大きいため別のファイルに分け、状態のパネルを先に表示する。
const UsageChart = lazy(async () => {
	const module = await import("./usage-chart");
	return { default: module.UsageChart };
});

function UsageStatus({ hasData, error }: Readonly<{ hasData: boolean; error: Error | null }>) {
	if (error != null && hasData) {
		return (
			<p className="usage-status status-error">更新に失敗しました。前回の集計を表示しています。</p>
		);
	}

	if (error != null) {
		return <p className="usage-status status-error">使用量を取得できません。</p>;
	}

	if (!hasData) {
		return <p className="usage-status">集計中…</p>;
	}

	return null;
}

function UsageContent({ days }: Readonly<{ days: readonly UsageDay[] }>) {
	const [filter, setFilter] = useState<UsageFilter>(NO_FILTER);
	const [field, setField] = useState<BreakdownField>("token");

	const modelOptions = selectionOptions(days, "model");
	const kindOptions = selectionOptions(days, "kind");

	const model = keepAvailableSelection(filter.model, modelOptions);
	const kind = keepAvailableSelection(filter.kind, kindOptions);

	// グラフは定義が変わると描き直すため、集計は入力が変わったときだけ作り直す。
	const summary = useMemo(
		() => summarizeUsage(days, { model, kind }, createBreakdown(days, field)),
		[days, model, kind, field],
	);

	return (
		<>
			<UsageFilters
				modelOptions={modelOptions}
				kindOptions={kindOptions}
				model={model}
				kind={kind}
				onModelChange={(selection) => {
					setFilter({ model: selection, kind });
				}}
				onKindChange={(selection) => {
					setFilter({ model, kind: selection });
				}}
			/>
			<UsageBreakdownSwitch field={field} onChange={setField} />
			{summary.totals.length === 0 ? (
				<EmptyState message="条件に合う使用量はありません" />
			) : (
				<>
					<UsageTotals totals={summary.totals} />
					<Suspense fallback={<p className="usage-status">グラフを読み込んでいます…</p>}>
						<UsageChart summary={summary} />
					</Suspense>
					<UsageTable summary={summary} />
				</>
			)}
		</>
	);
}

export function UsagePanel() {
	const usage = useDailyUsage();

	return (
		<Panel title="日別トークン使用量" wide>
			<p className="usage-note">
				直近30日間。日付はセッションを開始した日です。縦軸は万・億などの単位で表示します。
			</p>
			<UsageStatus hasData={usage.data !== undefined} error={usage.error} />
			{usage.data === undefined ? null : <UsageContent days={usage.data} />}
		</Panel>
	);
}
