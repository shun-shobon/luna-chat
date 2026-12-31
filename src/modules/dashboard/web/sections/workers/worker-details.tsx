import type { ReactNode } from "react";

import type { ConversationNames, Worker, WorkerStop } from "../../api/snapshot-types";
import { MonoLine } from "../../components/card";
import { StatusBadge } from "../../components/status-badge";
import { TextBlock } from "../../components/text-block";
import { Clock } from "../../components/time-text";
import { WORKER_ENTRY_LABELS, WORKER_STOP_LABELS } from "../../labels/status-labels";
import type { StatusLabel } from "../../labels/status-labels";
import { partyLabel } from "./party-label";
import { workerTimeline } from "./worker-timeline";
import type { TimelineEntry } from "./worker-timeline";

type EntryRowProps = Readonly<{
	// 書いた側。作業エージェントとほかのセッションのどちらの発言かを色で見分けられるようにする。
	from: "other" | "worker";
	status: StatusLabel;
	meta: ReactNode;
	children?: ReactNode;
}>;

function EntryRow({ from, status, meta, children }: EntryRowProps) {
	return (
		<li className={`timeline-entry from-${from}`}>
			<div className="card-top">
				<StatusBadge status={status} />
				<span className="mono">{meta}</span>
			</div>
			{children}
		</li>
	);
}

function StopBody({ stop, names }: Readonly<{ stop: WorkerStop; names: ConversationNames }>) {
	return (
		<>
			{stop.by == null ? null : <MonoLine>{`止めた相手: ${partyLabel(stop.by, names)}`}</MonoLine>}
			{stop.detail == null ? null : <TextBlock>{stop.detail}</TextBlock>}
			{stop.lastText == null ? null : <TextBlock>{stop.lastText}</TextBlock>}
		</>
	);
}

type TimelineRowProps = Readonly<{ entry: TimelineEntry; names: ConversationNames }>;

function TimelineRow({ entry, names }: TimelineRowProps) {
	switch (entry.type) {
		case "instructions":
			return (
				<EntryRow
					from="other"
					status={WORKER_ENTRY_LABELS.instructions}
					meta={<Clock at={entry.at} />}
				>
					<TextBlock>{entry.text}</TextBlock>
				</EntryRow>
			);
		case "received":
			return (
				<EntryRow
					from="other"
					status={WORKER_ENTRY_LABELS.received}
					meta={
						<>
							<Clock at={entry.at} />
							{` · ${partyLabel(entry.message.from.label, names)} から`}
							{entry.message.deliveredAt == null ? " · 未配送" : null}
						</>
					}
				>
					<TextBlock>{entry.message.text}</TextBlock>
				</EntryRow>
			);
		case "sent":
			return (
				<EntryRow
					from="worker"
					status={WORKER_ENTRY_LABELS.sent}
					meta={
						<>
							<Clock at={entry.at} />
							{` · ${partyLabel(entry.message.to.label, names)} へ`}
						</>
					}
				>
					<TextBlock>{entry.message.text}</TextBlock>
				</EntryRow>
			);
		case "stop":
			return (
				<EntryRow
					from="worker"
					status={WORKER_STOP_LABELS[entry.stop.reason]}
					meta={<Clock at={entry.at} />}
				>
					<StopBody stop={entry.stop} names={names} />
				</EntryRow>
			);
		default: {
			const unexpected: never = entry;
			throw new Error(`Unexpected timeline entry: ${JSON.stringify(unexpected)}.`);
		}
	}
}

function entryKey(entry: TimelineEntry): string {
	return entry.type === "received" || entry.type === "sent"
		? `message:${entry.message.id}`
		: entry.type;
}

type WorkerDetailsProps = Readonly<{ worker: Worker; names: ConversationNames }>;

// 作業エージェントを開いたときに見せる全文。依頼から停止までを、上から古い順に読めるようにする。
export function WorkerDetails({ worker, names }: WorkerDetailsProps) {
	return (
		<div className="details-body">
			<ol className="timeline">
				{workerTimeline(worker).map((entry) => (
					<TimelineRow key={entryKey(entry)} entry={entry} names={names} />
				))}
			</ol>

			<MonoLine>{worker.id}</MonoLine>
		</div>
	);
}
