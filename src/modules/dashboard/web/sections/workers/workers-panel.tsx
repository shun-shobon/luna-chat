import type { ConversationNames, WorkerBoard } from "../../api/snapshot-types";
import { CardList } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { Panel } from "../../components/panel";
import { WorkerCard } from "./worker-card";
import { sortWorkers } from "./worker-order";

type WorkersPanelProps = Readonly<{ board: WorkerBoard; names: ConversationNames }>;

export function WorkersPanel({ board, names }: WorkersPanelProps) {
	const workers = sortWorkers(board.workers);
	const count = `動作中 ${String(board.running)}件 · 直近${String(workers.length)}件`;

	return (
		<Panel title="作業エージェント" count={count} wide>
			<CardList>
				{workers.length === 0 ? (
					<EmptyState message="直近24時間に動いた作業エージェントはありません" />
				) : null}
				{workers.map((worker) => (
					<WorkerCard key={worker.id} worker={worker} names={names} />
				))}
			</CardList>
		</Panel>
	);
}
