import type { EventExecution, ScheduleJob } from "../../api/snapshot-types";
import { Card, CardList, CardTop } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { PhaseBadge } from "../../components/status-badge";
import { CodeBlock, TextBlock } from "../../components/text-block";
import { Clock, Remaining } from "../../components/time-text";
import { SCHEDULE_EVENT_TYPE } from "../../labels/event-label";
import { RUNNING_LABEL } from "../../labels/status-labels";

function nextFireTime(job: ScheduleJob): number {
	if (job.nextFireAt == null) {
		return Number.POSITIVE_INFINITY;
	}
	return Date.parse(job.nextFireAt);
}

// 次に発火するものから並べ、予定のないジョブは最後にする。
function sortByNextFire(jobs: readonly ScheduleJob[]): ScheduleJob[] {
	return jobs.toSorted((left, right) => nextFireTime(left) - nextFireTime(right));
}

type ScheduleJobRowProps = Readonly<{ job: ScheduleJob; running: boolean }>;

function ScheduleJobRow({ job, running }: ScheduleJobRowProps) {
	const timing = job.kind === "one_shot" ? "1回のみ" : job.cron;

	return (
		<details>
			<summary className="schedule-row">
				<span>
					<b>{job.id}</b> <span className="mono">{timing}</span>
					{job.check == null ? null : <span className="mono"> · checkあり</span>}
					{running ? <PhaseBadge status={RUNNING_LABEL} /> : null}
				</span>
				<span className="sublabel">
					{job.nextFireAt == null ? (
						"—"
					) : (
						<>
							<Remaining until={job.nextFireAt} />（<Clock at={job.nextFireAt} />）
						</>
					)}
				</span>
			</summary>

			<div className="details-body">
				<TextBlock>{job.prompt}</TextBlock>
				{job.check == null ? null : <CodeBlock text={job.check} />}
			</div>
		</details>
	);
}

type ScheduleCardProps = Readonly<{
	jobs: readonly ScheduleJob[];
	events: readonly EventExecution[];
}>;

export function ScheduleCard({ jobs, events }: ScheduleCardProps) {
	const sorted = sortByNextFire(jobs);
	const runningJobIds = new Set(
		events.filter((event) => event.eventType === SCHEDULE_EVENT_TYPE).map((event) => event.subject),
	);

	return (
		<Card>
			<CardTop title={`スケジュール（${String(jobs.length)}件）`} />
			{sorted.length === 0 ? <EmptyState message="登録されたジョブはありません" /> : null}
			<CardList>
				{sorted.map((job) => (
					<ScheduleJobRow key={job.id} job={job} running={runningJobIds.has(job.id)} />
				))}
			</CardList>
		</Card>
	);
}
