import { describe, expect, it } from "vitest";

import type { UsageDay, UsageGroup } from "../../../domain/token-usage";
import {
	ALL_SELECTION,
	keepAvailableSelection,
	matchesFilter,
	NO_FILTER,
	optionKeyOf,
	selectionOptions,
} from "./usage-filter";

const DAYS: readonly UsageDay[] = [
	{ date: "2026-11-30", groups: [group({ model: "p/b", kind: "worker" })] },
	{
		date: "2026-12-01",
		groups: [group({ model: null, kind: "conversation" }), group({ model: "p/a", kind: "worker" })],
	},
];

describe("selectionOptions", () => {
	it("「すべて」の後に期間内の値を並べ、不明は最後にする", () => {
		const options = selectionOptions(DAYS, "model");

		expect(options.map((option) => option.label)).toEqual(["すべて", "p/a", "p/b", "不明"]);
	});

	it("値の選択肢のキーは「すべて」や「不明」と重ならない", () => {
		const keys = selectionOptions(
			[{ date: "2026-12-01", groups: [group({ model: "all" })] }],
			"model",
		);

		expect(keys.map((option) => option.key)).toEqual(["all", '"all"']);
		expect(optionKeyOf({ type: "value", value: null })).toBe("null");
	});
});

describe("matchesFilter", () => {
	it("選んだ値の組だけを通し、不明も1つの値として選べる", () => {
		const unknownModel = group({ model: null, kind: "worker" });
		const knownModel = group({ model: "p/a", kind: "worker" });
		const filter = { model: { type: "value", value: null }, kind: ALL_SELECTION } as const;

		expect(matchesFilter(unknownModel, filter)).toBe(true);
		expect(matchesFilter(knownModel, filter)).toBe(false);
		expect(matchesFilter(knownModel, NO_FILTER)).toBe(true);
	});
});

describe("keepAvailableSelection", () => {
	it("選択肢から消えた値は「すべて」に戻す", () => {
		const options = selectionOptions(DAYS, "kind");

		expect(keepAvailableSelection({ type: "value", value: "event" }, options)).toBe(ALL_SELECTION);
	});

	it("選択肢にある値はそのまま使う", () => {
		const options = selectionOptions(DAYS, "kind");
		const selection = { type: "value", value: "worker" } as const;

		expect(keepAvailableSelection(selection, options)).toBe(selection);
	});
});

function group(input: Partial<UsageGroup>): UsageGroup {
	return {
		model: "p/a",
		kind: "worker",
		input: 1,
		output: 1,
		cacheRead: 1,
		cacheWrite: 1,
		...input,
	};
}
