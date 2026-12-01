import type { ReactNode } from "react";

import type { AgentStatus, Snapshot } from "../../api/snapshot-types";
import { Clock, Remaining } from "../../components/time-text";
import { truncate } from "../../format/text";
import { eventLabel } from "../../labels/event-label";
import { useNow } from "../../time/use-now";
import { isConversationActive } from "../conversations/conversation-state";
import { isOpenTask } from "../tasks/task-order";

const HOUR_MS = 3_600_000;

const EVENT_SUMMARY_LENGTH = 40;

type KpiTileProps = Readonly<{
	label: string;
	value: ReactNode;
	sub?: ReactNode;
}>;

function KpiTile({ label, value, sub }: KpiTileProps) {
	return (
		<div className="kpi">
			<div className="kpi-label">{label}</div>
			<div className="kpi-value">{value}</div>
			<div className="kpi-sub">{sub}</div>
		</div>
	);
}

// 「取得 12:34:56」のように、何の時刻かを添えて見せる。
function LabeledClock({ label, at }: Readonly<{ label: string; at: string }>) {
	return (
		<>
			{label} <Clock at={at} />
		</>
	);
}

function HeartbeatTile({
	heartbeat,
}: Readonly<{ heartbeat: Snapshot["automation"]["heartbeat"] }>) {
	if (heartbeat.nextFireAt == null) {
		const value = heartbeat.enabled ? "実行中" : "無効";
		return <KpiTile label="次のハートビート" value={value} />;
	}

	return (
		<KpiTile
			label="次のハートビート"
			value={<Remaining until={heartbeat.nextFireAt} />}
			sub={<Clock at={heartbeat.nextFireAt} />}
		/>
	);
}

function ErrorsTile({ activity }: Readonly<{ activity: Snapshot["activity"] }>) {
	const nowMs = useNow();
	const since = nowMs - HOUR_MS;

	const errors = activity.filter((record) => {
		return record.level === "error" && Date.parse(record.timestamp) >= since;
	});

	return <KpiTile label="エラー（1時間）" value={String(errors.length)} />;
}

// ChatGPTの使用枠は、最初の枠の主な期間だけを見せる。
function UsageLimitTile({ usage }: Readonly<{ usage: AgentStatus["usage"] }>) {
	if (usage == null) {
		return <KpiTile label="使用枠" value="不明" sub="未取得" />;
	}

	const primary = usage.limits[0]?.primary;
	if (primary == null) {
		return (
			<KpiTile
				label="使用枠"
				value="不明"
				sub={<LabeledClock label="取得" at={usage.fetchedAt} />}
			/>
		);
	}

	const value = `${String(Math.round(primary.usedPercent))}%`;
	const resets =
		primary.resetsAt == null ? null : <LabeledClock label="リセット" at={primary.resetsAt} />;
	return <KpiTile label="使用枠" value={value} sub={resets} />;
}

function describeRunningEvents(events: Snapshot["events"]): string {
	if (events.length === 0) {
		return "なし";
	}

	return truncate(events.map(eventLabel).join("・"), EVENT_SUMMARY_LENGTH);
}

export function KpiTiles({ snapshot }: Readonly<{ snapshot: Snapshot }>) {
	const { conversations, events, tasks } = snapshot;

	const activeConversations = conversations.filter(isConversationActive).length;
	const openTasks = tasks.tasks.filter(isOpenTask).length;
	const taskSlots = `${String(tasks.running)} / ${String(tasks.maxConcurrent)}`;

	return (
		<div className="kpis">
			<KpiTile
				label="会話セッション"
				value={String(conversations.length)}
				sub={`応答中 ${String(activeConversations)}`}
			/>
			<KpiTile
				label="イベント実行中"
				value={String(events.length)}
				sub={describeRunningEvents(events)}
			/>
			<KpiTile label="タスク実行枠" value={taskSlots} sub={`未完了 ${String(openTasks)}件`} />
			<HeartbeatTile heartbeat={snapshot.automation.heartbeat} />
			<ErrorsTile activity={snapshot.activity} />
			<UsageLimitTile usage={snapshot.agent.usage} />
		</div>
	);
}
