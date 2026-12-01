import type { Task } from "../../api/snapshot-types";

// 手が動いているもの、返答を待っているもの、順番待ち、終わったものの順に見せる。
const STATUS_RANK = {
	running: 0,
	waiting_input: 1,
	queued: 2,
	failed: 3,
	completed: 3,
	cancelled: 3,
} as const satisfies Record<Task["status"], number>;

const FINISHED_RANK = 3;

export function isOpenTask(task: Task): boolean {
	return STATUS_RANK[task.status] < FINISHED_RANK;
}

// 状態の順に並べ、同じ状態の中では更新が新しいものを先にする。
export function sortTasks(tasks: readonly Task[]): Task[] {
	return tasks.toSorted((left, right) => {
		const byStatus = STATUS_RANK[left.status] - STATUS_RANK[right.status];
		if (byStatus !== 0) {
			return byStatus;
		}
		return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
	});
}
