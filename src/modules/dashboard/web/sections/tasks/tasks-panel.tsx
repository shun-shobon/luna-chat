import type { ConversationNames, TaskBoard } from "../../api/snapshot-types";
import { CardList } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { Panel } from "../../components/panel";
import { TaskCard } from "./task-card";
import { sortTasks } from "./task-order";

type TasksPanelProps = Readonly<{ board: TaskBoard; names: ConversationNames }>;

export function TasksPanel({ board, names }: TasksPanelProps) {
	const tasks = sortTasks(board.tasks);
	const count = `実行中 ${String(board.running)}件 · 直近${String(tasks.length)}件`;

	return (
		<Panel title="タスクボード" count={count} wide>
			<CardList>
				{tasks.length === 0 ? <EmptyState message="直近24時間のタスクはありません" /> : null}
				{tasks.map((task) => (
					<TaskCard key={task.id} task={task} names={names} />
				))}
			</CardList>
		</Panel>
	);
}
