import { useState } from "react";

import { useSnapshot } from "./api/use-snapshot";
import { ActivityPanel } from "./sections/activity/activity-panel";
import { AutomationPanel } from "./sections/automation/automation-panel";
import { ConversationsPanel } from "./sections/conversations/conversations-panel";
import { EventsPanel } from "./sections/events/events-panel";
import { DashboardHeader } from "./sections/header/dashboard-header";
import { Headline, PendingHeadline } from "./sections/header/headline";
import { KpiTiles } from "./sections/header/kpi-tiles";
import { HomeAssistantPanel } from "./sections/home-assistant/home-assistant-panel";
import { MinecraftPanel } from "./sections/minecraft/minecraft-panel";
import { TasksPanel } from "./sections/tasks/tasks-panel";
import { UsagePanel } from "./sections/usage/usage-panel";
import { WorkspacePanel } from "./sections/workspace/workspace-panel";

export function DashboardPage() {
	const { data: snapshot, dataUpdatedAt, error } = useSnapshot();
	// 会話セッションのカードで選んだセッションに、最近の出来事を絞り込む。
	const [activitySession, setActivitySession] = useState<string | null>(null);

	const header = <DashboardHeader snapshot={snapshot} updatedAt={dataUpdatedAt} error={error} />;

	// 最初のスナップショットが届くまでは、状態のパネルを出さずに使用量だけを見せる。
	if (snapshot === undefined) {
		return (
			<div className="page">
				{header}
				<PendingHeadline error={error} />
				<main className="grid">
					<UsagePanel />
				</main>
			</div>
		);
	}

	return (
		<div className="page">
			{header}
			<Headline snapshot={snapshot} />
			<KpiTiles snapshot={snapshot} />

			<main className="grid">
				<ConversationsPanel
					conversations={snapshot.conversations}
					onShowActivity={setActivitySession}
				/>
				<EventsPanel events={snapshot.events} />
				<TasksPanel board={snapshot.tasks} />
				<AutomationPanel automation={snapshot.automation} events={snapshot.events} />
				{snapshot.homeAssistant == null ? null : (
					<HomeAssistantPanel homeAssistant={snapshot.homeAssistant} />
				)}
				{snapshot.minecraft == null ? null : <MinecraftPanel minecraft={snapshot.minecraft} />}
				<WorkspacePanel workspace={snapshot.workspace} />
				<UsagePanel />
				<ActivityPanel
					records={snapshot.activity}
					sessionKey={activitySession}
					onSessionKeyChange={setActivitySession}
				/>
			</main>
		</div>
	);
}
