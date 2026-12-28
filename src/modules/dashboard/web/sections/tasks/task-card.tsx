import type { ConversationNames, Task } from "../../api/snapshot-types";
import { Fact, Facts } from "../../components/card";
import { PhaseBadge, StatusBadge } from "../../components/status-badge";
import { Elapsed } from "../../components/time-text";
import { truncate } from "../../format/text";
import { REPORT_KIND_LABELS, TASK_STATUS_LABELS } from "../../labels/status-labels";
import { TaskDetails } from "./task-details";
import { taskOriginLabel } from "./task-origin";

const LATEST_REPORT_PREVIEW_LENGTH = 200;

function LatestReport({ task }: Readonly<{ task: Task }>) {
	const latest = task.reports.at(-1);
	if (latest === undefined) {
		return null;
	}

	return (
		<Facts>
			<StatusBadge status={REPORT_KIND_LABELS[latest.kind]} />
			<span>{truncate(latest.summary, LATEST_REPORT_PREVIEW_LENGTH)}</span>
		</Facts>
	);
}

type TaskCardProps = Readonly<{ task: Task; names: ConversationNames }>;

// 一覧では要点だけを見せ、開くとやり取りの全文を見せる。
export function TaskCard({ task, names }: TaskCardProps) {
	const undeliveredMessages = task.messages.filter((message) => message.deliveredAt == null);

	return (
		<details className="card">
			<summary>
				<div className="card-top">
					<PhaseBadge status={TASK_STATUS_LABELS[task.status]} />
					<span className="card-title">{task.title}</span>
				</div>

				<Facts>
					<Fact label="依頼元">{taskOriginLabel(task.origin, names)}</Fact>
					<Fact label="ワーカー">{task.worker.name}</Fact>
					<Fact label="試行">{String(task.attempts)}</Fact>
					<Fact label="更新">
						<Elapsed since={task.updatedAt} suffix="前" />
					</Fact>
					{undeliveredMessages.length > 0 ? (
						<Fact label="未配送の追加指示">{`${String(undeliveredMessages.length)}件`}</Fact>
					) : null}
					{task.private ? <span>非公開</span> : null}
				</Facts>

				<LatestReport task={task} />
			</summary>

			<TaskDetails task={task} />
		</details>
	);
}
