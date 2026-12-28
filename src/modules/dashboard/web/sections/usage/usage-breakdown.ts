import { sumTokenFields, TOKEN_FIELDS } from "../../../domain/token-usage";
import type { TokenField, UsageDay, UsageGroup } from "../../../domain/token-usage";
import { compareValues, selectionKey, valueLabel } from "./usage-filter";
import type { GroupField } from "./usage-filter";

// 使用量を何で分けて見せるか。グラフの色分け・期間合計・表の列がこれに従う。
export type BreakdownField = "token" | GroupField;

// 内訳の1項目。色はライトとダークの値を styles/usage.css で定める。
export type UsageSeries = Readonly<{ key: string; label: string; color: string }>;

export type UsageBreakdown = Readonly<{
	series: readonly UsageSeries[];
	// 1つの組の使用量を、項目のキーごとのトークン数に分ける。
	split: (group: UsageGroup) => ReadonlyArray<readonly [key: string, tokens: number]>;
}>;

const TOKEN_COLORS = {
	input: "var(--usage-input)",
	output: "var(--usage-output)",
	cacheRead: "var(--usage-cache-read)",
	cacheWrite: "var(--usage-cache-write)",
} as const satisfies Record<TokenField, string>;

const TOKEN_BREAKDOWN: UsageBreakdown = {
	series: TOKEN_FIELDS.map((field) => ({ key: field, label: field, color: TOKEN_COLORS[field] })),
	split: (group) => TOKEN_FIELDS.map((field) => [field, group[field]]),
};

// 隣り合っても見分けられることを確かめてある色の並び。これより多い値は「その他」にまとめる。
const VALUE_COLORS = [
	"var(--usage-series-1)",
	"var(--usage-series-2)",
	"var(--usage-series-3)",
	"var(--usage-series-4)",
	"var(--usage-series-5)",
	"var(--usage-series-6)",
	"var(--usage-series-7)",
	"var(--usage-series-8)",
] as const;

// 値のキーはJSONの文字列表現なので、引用符のないこのキーとは重ならない。
const OTHER_SERIES: UsageSeries = {
	key: "other",
	label: "その他",
	color: "var(--usage-series-other)",
};

function totalsByValue(
	days: readonly UsageDay[],
	field: GroupField,
): ReadonlyMap<string | null, number> {
	const totals = new Map<string | null, number>();

	for (const group of days.flatMap((day) => day.groups)) {
		const value = group[field];
		totals.set(value, (totals.get(value) ?? 0) + sumTokenFields(group));
	}

	return totals;
}

// 使用量の多い値を色の数だけ選ぶ。並びは名前の順にし、使用量の順位が入れ替わっても色が変わらないようにする。
function valueBreakdown(days: readonly UsageDay[], field: GroupField): UsageBreakdown {
	const ranked = [...totalsByValue(days, field)]
		.toSorted(([, left], [, right]) => right - left)
		.map(([value]) => value);
	const shown = ranked.slice(0, VALUE_COLORS.length).toSorted(compareValues);

	const series = shown.map((value, index): UsageSeries => ({
		key: selectionKey(value),
		label: valueLabel(value),
		color: VALUE_COLORS[index] ?? OTHER_SERIES.color,
	}));
	const shownKeys = new Set(series.map(({ key }) => key));

	return {
		series: ranked.length > shown.length ? [...series, OTHER_SERIES] : series,
		split: (group) => {
			const key = selectionKey(group[field]);
			return [[shownKeys.has(key) ? key : OTHER_SERIES.key, sumTokenFields(group)]];
		},
	};
}

// 絞り込みで項目の色が変わらないよう、days には絞り込む前の全期間を渡す。
export function createBreakdown(days: readonly UsageDay[], field: BreakdownField): UsageBreakdown {
	return field === "token" ? TOKEN_BREAKDOWN : valueBreakdown(days, field);
}
