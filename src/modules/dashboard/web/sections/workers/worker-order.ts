import type { Worker } from "../../api/snapshot-types";

// 動作中のものを先に、同じ状態の中では更新が新しいものを先にする。
export function sortWorkers(workers: readonly Worker[]): Worker[] {
	return workers.toSorted((left, right) => {
		if (left.running !== right.running) {
			return left.running ? -1 : 1;
		}
		return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
	});
}
