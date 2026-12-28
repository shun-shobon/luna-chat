import type { ReactNode } from "react";

import type { Task, TaskReport } from "../../api/snapshot-types";
import { MonoLine } from "../../components/card";
import { StatusBadge } from "../../components/status-badge";
import { TextBlock } from "../../components/text-block";
import { Clock } from "../../components/time-text";
import {
	REPORT_KIND_LABELS,
	REQUEST_KIND_LABELS,
	TASK_STATUS_LABELS,
} from "../../labels/status-labels";
import type { StatusLabel } from "../../labels/status-labels";
import { cancelReason, taskTimeline } from "./task-timeline";
import type { TimelineEntry } from "./task-timeline";

type EntryRowProps = Readonly<{
	// 書いた側。依頼元とワーカーのどちらの発言かを色で見分けられるようにする。
	from: "requester" | "worker";
	status: StatusLabel;
	meta?: ReactNode;
	children: ReactNode;
}>;

function EntryRow({ from, status, meta, children }: EntryRowProps) {
	return (
		<li className={`timeline-entry from-${from}`}>
			<div className="card-top">
				<StatusBadge status={status} />
				{meta === undefined ? null : <span className="mono">{meta}</span>}
			</div>
			{children}
		</li>
	);
}

type EntryTimeProps = Readonly<{ at: string; undelivered: boolean }>;

function EntryTime({ at, undelivered }: EntryTimeProps) {
	return (
		<>
			<Clock at={at} />
			{undelivered ? " · 未配送" : null}
		</>
	);
}

function ReportBody({ report }: Readonly<{ report: TaskReport }>) {
	return (
		<TextBlock>
			{report.summary}
			{report.artifacts.length > 0 ? <MonoLine>{report.artifacts.join("\n")}</MonoLine> : null}
		</TextBlock>
	);
}

// 進捗は依頼元へ通知しない報告なので、未配送とはみなさない。
function isUndeliveredReport(report: TaskReport): boolean {
	return report.kind !== "progress" && report.deliveredAt == null;
}

function TimelineRow({ entry }: Readonly<{ entry: TimelineEntry }>) {
	switch (entry.type) {
		case "instructions":
			return (
				<EntryRow
					from="requester"
					status={REQUEST_KIND_LABELS.instructions}
					meta={<EntryTime at={entry.at} undelivered={false} />}
				>
					<TextBlock>{entry.text}</TextBlock>
				</EntryRow>
			);
		case "message":
			return (
				<EntryRow
					from="requester"
					status={REQUEST_KIND_LABELS.message}
					meta={<EntryTime at={entry.at} undelivered={entry.message.deliveredAt == null} />}
				>
					<TextBlock>{entry.message.text}</TextBlock>
				</EntryRow>
			);
		case "report":
			return (
				<EntryRow
					from="worker"
					status={REPORT_KIND_LABELS[entry.report.kind]}
					meta={<EntryTime at={entry.at} undelivered={isUndeliveredReport(entry.report)} />}
				>
					<ReportBody report={entry.report} />
				</EntryRow>
			);
		default: {
			const unexpected: never = entry;
			throw new Error(`Unexpected timeline entry: ${JSON.stringify(unexpected)}.`);
		}
	}
}

function entryKey(entry: TimelineEntry): string {
	switch (entry.type) {
		case "instructions":
			return "instructions";
		case "message":
			return `message:${entry.message.id}`;
		case "report":
			return `report:${String(entry.report.seq)}`;
		default: {
			const unexpected: never = entry;
			throw new Error(`Unexpected timeline entry: ${JSON.stringify(unexpected)}.`);
		}
	}
}

// タスクを開いたときに見せる全文。指示から結果までを、上から古い順に読めるようにする。
export function TaskDetails({ task }: Readonly<{ task: Task }>) {
	const reason = cancelReason(task);

	return (
		<div className="details-body">
			<ol className="timeline">
				{taskTimeline(task).map((entry) => (
					<TimelineRow key={entryKey(entry)} entry={entry} />
				))}
				{/* 取消の時刻は記録していないので添えない。取消の後に報告や追加指示は続かないため、最後に置ける。 */}
				{reason == null ? null : (
					<EntryRow from="requester" status={TASK_STATUS_LABELS.cancelled}>
						<TextBlock>{reason}</TextBlock>
					</EntryRow>
				)}
			</ol>

			<MonoLine>{task.id}</MonoLine>
		</div>
	);
}
