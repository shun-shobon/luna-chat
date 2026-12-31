import type { TriggerView } from "../../api/snapshot-types";

const STATUS_RANK = {
	waiting: 0,
	done: 1,
	expired: 1,
} as const satisfies Record<TriggerView["status"], number>;

// 待機中のものを先に、同じ状態の中では最近発火したものを先にする。
export function sortTriggers(triggers: readonly TriggerView[]): TriggerView[] {
	return triggers.toSorted(
		(left, right) =>
			STATUS_RANK[left.status] - STATUS_RANK[right.status] || firedAt(right) - firedAt(left),
	);
}

function firedAt(trigger: TriggerView): number {
	return trigger.lastFiredAt == null ? 0 : Date.parse(trigger.lastFiredAt);
}
