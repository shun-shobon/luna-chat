import { lazy, Suspense, useMemo, useState } from "react";

import type { UsageDay } from "../../../domain/token-usage";
import { useDailyUsage } from "../../api/use-daily-usage";
import { Panel } from "../../components/panel";
import { dailyTotals, periodTotal } from "./usage-aggregation";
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

	const modelOptions = selectionOptions(days, "model");
	const kindOptions = selectionOptions(days, "kind");

	const model = keepAvailableSelection(filter.model, modelOptions);
	const kind = keepAvailableSelection(filter.kind, kindOptions);

	// グラフは定義が変わると描き直すため、日別の合計は入力が変わったときだけ作り直す。
	const totals = useMemo(() => dailyTotals(days, { model, kind }), [days, model, kind]);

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
			<UsageTotals total={periodTotal(totals)} />
			<Suspense fallback={<p className="usage-status">グラフを読み込んでいます…</p>}>
				<UsageChart totals={totals} />
			</Suspense>
			<UsageTable totals={totals} />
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
