import type { Task, TaskMessage, TaskReport } from "../../api/snapshot-types";
import { MonoLine } from "../../components/card";
import { StatusBadge } from "../../components/status-badge";
import { SubLabel, TextBlock } from "../../components/text-block";
import { Clock } from "../../components/time-text";
import { REPORT_KIND_LABELS } from "../../labels/status-labels";

function ReportBlock({ report }: Readonly<{ report: TaskReport }>) {
	return (
		<div className="block report">
			<div className="card-top">
				<StatusBadge status={REPORT_KIND_LABELS[report.kind]} />
				<span className="mono">
					{`#${String(report.seq)} `}
					<Clock at={report.reportedAt} />
					{report.deliveredAt == null ? " · 未配送" : null}
				</span>
			</div>
			<div>{report.summary}</div>
			{report.artifacts.length > 0 ? <MonoLine>{report.artifacts.join("\n")}</MonoLine> : null}
		</div>
	);
}

function MessageBlock({ message }: Readonly<{ message: TaskMessage }>) {
	return (
		<TextBlock>
			<MonoLine>
				<Clock at={message.receivedAt} />
				{message.deliveredAt == null ? " · 未配送" : null}
			</MonoLine>
			{message.text}
		</TextBlock>
	);
}

// タスクを開いたときに見せる全文。報告は新しいものから並べる。
export function TaskDetails({ task }: Readonly<{ task: Task }>) {
	const reportsNewestFirst = task.reports.toReversed();

	return (
		<div className="details-body">
			<SubLabel>指示</SubLabel>
			<TextBlock>{task.instructions}</TextBlock>

			{task.outcome == null ? null : (
				<>
					<SubLabel>結末</SubLabel>
					<TextBlock>{task.outcome}</TextBlock>
				</>
			)}

			{task.reports.length === 0 ? null : (
				<>
					<SubLabel>{`報告（${String(task.reports.length)}件）`}</SubLabel>
					{reportsNewestFirst.map((report) => (
						<ReportBlock key={report.seq} report={report} />
					))}
				</>
			)}

			{task.messages.length === 0 ? null : (
				<>
					<SubLabel>{`追加指示（${String(task.messages.length)}件）`}</SubLabel>
					{task.messages.map((message) => (
						<MessageBlock key={message.id} message={message} />
					))}
				</>
			)}

			<MonoLine>{task.id}</MonoLine>
		</div>
	);
}
