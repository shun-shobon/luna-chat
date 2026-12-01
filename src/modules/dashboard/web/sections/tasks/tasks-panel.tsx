import type { TaskBoard } from "../../api/snapshot-types";
import { CardList } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { Panel } from "../../components/panel";
import { TaskCard } from "./task-card";
import { sortTasks } from "./task-order";

export function TasksPanel({ board }: Readonly<{ board: TaskBoard }>) {
	const tasks = sortTasks(board.tasks);
	const slots = `${String(board.running)} / ${String(board.maxConcurrent)}`;

	return (
		<Panel title="タスクボード" count={`実行枠 ${slots} · 直近${String(tasks.length)}件`} wide>
			<CardList>
				{tasks.length === 0 ? <EmptyState message="直近24時間のタスクはありません" /> : null}
				{tasks.map((task) => (
					<TaskCard key={task.id} task={task} />
				))}
			</CardList>
		</Panel>
	);
}
