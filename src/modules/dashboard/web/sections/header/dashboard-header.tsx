import type { AgentStatus, Snapshot } from "../../api/snapshot-types";
import { StatusBadge } from "../../components/status-badge";
import { Elapsed } from "../../components/time-text";
import { formatClock } from "../../format/clock";
import { formatDuration } from "../../format/duration";
import { AGENT_AUTH_LABELS } from "../../labels/status-labels";
import type { StatusLabel } from "../../labels/status-labels";
import { useNow, useToday } from "../../time/use-now";

const LOADING_LABEL: StatusLabel = { label: "読み込み中", tone: "idle" };

function AgentBadge({ agent }: Readonly<{ agent: AgentStatus | undefined }>) {
	const today = useToday();

	if (agent === undefined) {
		return <StatusBadge status={LOADING_LABEL} />;
	}

	const failure = agent.lastFailure;
	const title =
		failure == null
			? undefined
			: `直近の障害: ${formatClock(failure.at, today)} ${failure.message}`;

	return <StatusBadge status={AGENT_AUTH_LABELS[agent.auth]} title={title} />;
}

type UpdateStatusProps = Readonly<{
	// 最後に取得に成功した時刻（ミリ秒）。まだ成功していなければ0。
	updatedAt: number;
	error: Error | null;
}>;

// 取得に失敗している間は、表示中の状態がどれだけ古いかを見せる。
function UpdateStatus({ updatedAt, error }: UpdateStatusProps) {
	const nowMs = useNow();

	if (updatedAt === 0) {
		return null;
	}

	const age = formatDuration(nowMs - updatedAt);

	if (error != null) {
		return <span className="status-error">{`更新失敗（${error.message}）・${age}前の状態`}</span>;
	}

	return <span>{`更新 ${age}前`}</span>;
}

type DashboardHeaderProps = Readonly<{
	snapshot: Snapshot | undefined;
	updatedAt: number;
	error: Error | null;
}>;

export function DashboardHeader({ snapshot, updatedAt, error }: DashboardHeaderProps) {
	return (
		<header className="page-header">
			<h1>🌙 Luna</h1>
			<AgentBadge agent={snapshot?.agent} />
			<div className="page-meta">
				{snapshot === undefined ? null : (
					<span>
						起動から <Elapsed since={snapshot.startedAt} />
					</span>
				)}
				<UpdateStatus updatedAt={updatedAt} error={error} />
			</div>
		</header>
	);
}
