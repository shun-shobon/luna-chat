import type {
	Automation,
	EventExecution,
	SourceBoard,
	TriggerBoard,
} from "../../api/snapshot-types";
import { Card, CardGrid, CardTop, Fact, Facts } from "../../components/card";
import { NextFire } from "../../components/next-fire";
import { Panel } from "../../components/panel";
import { PhaseBadge } from "../../components/status-badge";
import { HEARTBEAT_EVENT_TYPE, MEMORY_MAINTENANCE_EVENT_TYPE } from "../../labels/event-label";
import { RUNNING_LABEL } from "../../labels/status-labels";
import { ScheduleCard } from "./schedule-card";
import { SourceCard } from "./source-card";
import { TriggerCard } from "./trigger-card";

function RunningBadge({ running }: Readonly<{ running: boolean }>) {
	return running ? <PhaseBadge status={RUNNING_LABEL} /> : null;
}

function HeartbeatFacts({ heartbeat }: Readonly<{ heartbeat: Automation["heartbeat"] }>) {
	if (!heartbeat.enabled) {
		return <span>無効</span>;
	}

	// 実行中は次回を持たない。完了後に次の発火時刻を抽選する。
	if (heartbeat.nextFireAt == null) {
		return <span>実行中（完了後に次回を抽選）</span>;
	}

	return <NextFire at={heartbeat.nextFireAt} />;
}

function MemoryMaintenanceFacts({
	maintenance,
}: Readonly<{ maintenance: Automation["memoryMaintenance"] }>) {
	if (!maintenance.enabled) {
		return <span>無効</span>;
	}

	return (
		<>
			<Fact label="cron">{maintenance.cron}</Fact>
			{maintenance.nextFireAt == null ? null : <NextFire at={maintenance.nextFireAt} />}
		</>
	);
}

type AutomationPanelProps = Readonly<{
	automation: Automation;
	events: readonly EventExecution[];
	sources: SourceBoard;
	triggers: TriggerBoard;
}>;

export function AutomationPanel({ automation, events, sources, triggers }: AutomationPanelProps) {
	const isRunning = (eventType: string) => events.some((event) => event.eventType === eventType);

	return (
		<Panel title="オートメーション" wide>
			<CardGrid>
				<Card>
					<CardTop title="ハートビート">
						<RunningBadge running={isRunning(HEARTBEAT_EVENT_TYPE)} />
					</CardTop>
					<Facts>
						<HeartbeatFacts heartbeat={automation.heartbeat} />
					</Facts>
				</Card>

				<Card>
					<CardTop title="日次整理">
						<RunningBadge running={isRunning(MEMORY_MAINTENANCE_EVENT_TYPE)} />
					</CardTop>
					<Facts>
						<MemoryMaintenanceFacts maintenance={automation.memoryMaintenance} />
					</Facts>
				</Card>

				<ScheduleCard jobs={automation.schedule} events={events} />

				<TriggerCard board={triggers} />

				<SourceCard board={sources} />
			</CardGrid>
		</Panel>
	);
}
