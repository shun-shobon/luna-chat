import type { Worker } from "../../api/snapshot-types";

export function sortWorkers(workers: readonly Worker[]): Worker[] {
	return workers.toSorted((left, right) => {
		if (left.running !== right.running) {
			return left.running ? -1 : 1;
		}
		return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
	});
}
