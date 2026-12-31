import type { ConversationNames, Worker } from "../../api/snapshot-types";
import { Fact, Facts } from "../../components/card";
import { PhaseBadge } from "../../components/status-badge";
import { Elapsed } from "../../components/time-text";
import { truncate } from "../../format/text";
import { WORKER_RUNNING_LABEL, WORKER_STOP_LABELS } from "../../labels/status-labels";
import type { StatusLabel } from "../../labels/status-labels";
import { partyLabel } from "./party-label";
import { WorkerDetails } from "./worker-details";

const LAST_MESSAGE_PREVIEW_LENGTH = 200;

function statusOf(worker: Worker): StatusLabel {
	// 停止した記録がないまま止まっていることはないが、型の上では起こりうる。
	if (worker.running || worker.lastStop == null) {
		return WORKER_RUNNING_LABEL;
	}

	return WORKER_STOP_LABELS[worker.lastStop.reason];
}

function LastMessage({ worker, names }: WorkerCardProps) {
	const last = worker.messages.at(-1);
	if (last === undefined) {
		return null;
	}

	return (
		<Facts>
			<b>{`${partyLabel(last.from.label, names)}:`}</b>
			<span>{truncate(last.text, LAST_MESSAGE_PREVIEW_LENGTH)}</span>
		</Facts>
	);
}

type WorkerCardProps = Readonly<{ worker: Worker; names: ConversationNames }>;

// 一覧では要点だけを見せ、開くとやり取りの全文を見せる。
export function WorkerCard({ worker, names }: WorkerCardProps) {
	const undelivered = worker.messages.filter((message) => message.deliveredAt == null);

	return (
		<details className="card">
			<summary>
				<div className="card-top">
					<PhaseBadge status={statusOf(worker)} />
					<span className="card-title">{worker.title}</span>
				</div>

				<Facts>
					<Fact label="開始した相手">{partyLabel(worker.startedBy.label, names)}</Fact>
					<Fact label="種類">{worker.worker.name}</Fact>
					<Fact label="更新">
						<Elapsed since={worker.updatedAt} suffix="前" />
					</Fact>
					{undelivered.length > 0 ? (
						<Fact label="未配送のメッセージ">{`${String(undelivered.length)}件`}</Fact>
					) : null}
				</Facts>

				<LastMessage worker={worker} names={names} />
			</summary>

			<WorkerDetails worker={worker} names={names} />
		</details>
	);
}
