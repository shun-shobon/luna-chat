import { expect, it } from "vitest";

import type { TriggerView } from "../../api/snapshot-types";
import { sortTriggers } from "./trigger-order";

it("待機中を先に、同じ状態の中では最近発火したものを先に並べる", () => {
	const sorted = sortTriggers([
		trigger("done", "done", "2026-12-31T03:00:00.000Z"),
		trigger("never", "waiting", null),
		trigger("recent", "waiting", "2026-12-31T02:00:00.000Z"),
		trigger("old", "waiting", "2026-12-30T00:00:00.000Z"),
	]);

	expect(sorted.map(({ id }) => id)).toEqual(["recent", "old", "never", "done"]);
});

function trigger(
	id: string,
	status: TriggerView["status"],
	lastFiredAt: string | null,
): TriggerView {
	return {
		id,
		status,
		lastFiredAt,
		on: "discord.message.created.v1",
		memo: "memo",
		expiresAt: null,
		problem: null,
		fires: 0,
		definition: {},
	};
}
