import type { UsageDay, UsageGroup } from "../../../domain/token-usage";

export type GroupField = "model" | "kind";

export type FieldSelection =
	| Readonly<{ type: "all" }>
	| Readonly<{ type: "value"; value: string | null }>;

export type UsageFilter = Readonly<Record<GroupField, FieldSelection>>;

export type SelectionOption = Readonly<{
	key: string;
	label: string;
	selection: FieldSelection;
}>;

export const ALL_SELECTION: FieldSelection = { type: "all" };

const ALL_OPTION: SelectionOption = { key: "all", label: "すべて", selection: ALL_SELECTION };

export const NO_FILTER: UsageFilter = { model: ALL_SELECTION, kind: ALL_SELECTION };

export function selectionKey(value: string | null): string {
	// "all" と重ならないよう、値はJSONの文字列表現で区別する（null は "null"、文字列は引用符付き）。
	return JSON.stringify(value);
}

export function valueLabel(value: string | null): string {
	return value ?? "不明";
}

export function compareValues(left: string | null, right: string | null): number {
	if (left == null) {
		return right == null ? 0 : 1;
	}
	if (right == null) {
		return -1;
	}
	return left.localeCompare(right);
}

export function selectionOptions(days: readonly UsageDay[], field: GroupField): SelectionOption[] {
	const values = new Set(days.flatMap((day) => day.groups.map((group) => group[field])));
	const sorted = [...values].toSorted(compareValues);

	const valueOptions = sorted.map((value): SelectionOption => ({
		key: selectionKey(value),
		label: valueLabel(value),
		selection: { type: "value", value },
	}));

	return [ALL_OPTION, ...valueOptions];
}

export function optionKeyOf(selection: FieldSelection): string {
	return selection.type === "all" ? ALL_OPTION.key : selectionKey(selection.value);
}

function matchesSelection(value: string | null, selection: FieldSelection): boolean {
	return selection.type === "all" || selection.value === value;
}

export function matchesFilter(group: UsageGroup, filter: UsageFilter): boolean {
	return matchesSelection(group.model, filter.model) && matchesSelection(group.kind, filter.kind);
}

export function keepAvailableSelection(
	selection: FieldSelection,
	options: readonly SelectionOption[],
): FieldSelection {
	const key = optionKeyOf(selection);
	const available = options.some((option) => option.key === key);

	return available ? selection : ALL_SELECTION;
}
