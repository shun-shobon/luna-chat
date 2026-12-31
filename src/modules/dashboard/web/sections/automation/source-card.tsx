import type { SourceBoard, SourceView } from "../../api/snapshot-types";
import { Card, CardList, CardTop, Fact, Facts } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { StatusBadge } from "../../components/status-badge";
import { CodeBlock } from "../../components/text-block";
import { Clock, Remaining } from "../../components/time-text";
import { SOURCE_INVALID_LABEL, SOURCE_STATUS_LABELS } from "../../labels/status-labels";
import type { StatusLabel } from "../../labels/status-labels";

function failingLabel(source: SourceView): StatusLabel | null {
	if (source.consecutiveFailures === 0) return null;
	return { label: `${String(source.consecutiveFailures)}回続けて失敗`, tone: "bad" };
}

function SourceRow({ source }: Readonly<{ source: SourceView }>) {
	const failing = failingLabel(source);

	return (
		<details>
			<summary className="schedule-row">
				<span>
					<b>{source.id}</b>{" "}
					<span className="mono">
						{source.intervalSeconds == null ? "常駐" : `${String(source.intervalSeconds)}秒ごと`}
					</span>{" "}
					<StatusBadge status={SOURCE_STATUS_LABELS[source.status]} />
					{failing == null ? null : <StatusBadge status={failing} />}
				</span>
				<span className="sublabel">
					{source.lastEvent == null ? "出来事なし" : <Clock at={source.lastEvent.at} />}
				</span>
			</summary>

			<div className="details-body">
				<Facts>
					<Fact label="イベント">{source.eventTypes.join("、")}</Fact>
					{source.lastEvent == null ? null : (
						<Fact label="最後の出来事">{`${source.lastEvent.type}（${source.lastEvent.subject}）`}</Fact>
					)}
					{source.nextRunAt == null ? null : (
						<Fact label="次の実行まで">
							<Remaining until={source.nextRunAt} />
						</Fact>
					)}
					{source.lastFailure == null ? null : (
						<Fact label="最後の失敗">
							<Clock at={source.lastFailure.at} /> {source.lastFailure.reason}
						</Fact>
					)}
					{source.lastInvalidLine == null ? null : (
						<Fact label="最後の不正な行">
							<Clock at={source.lastInvalidLine.at} /> {source.lastInvalidLine.reason}
						</Fact>
					)}
				</Facts>
				<CodeBlock text={source.command} />
			</div>
		</details>
	);
}

export function SourceCard({ board }: Readonly<{ board: SourceBoard }>) {
	return (
		<Card>
			<CardTop title={`外部のsource（${String(board.sources.length)}件）`}>
				{board.error == null ? null : <StatusBadge status={SOURCE_INVALID_LABEL} />}
			</CardTop>
			{board.error == null ? null : <CodeBlock text={board.error} />}
			{board.sources.length === 0 ? <EmptyState message="登録されたsourceはありません" /> : null}
			<CardList>
				{board.sources.map((source) => (
					<SourceRow key={source.id} source={source} />
				))}
			</CardList>
		</Card>
	);
}
