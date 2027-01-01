import { useState } from "react";

import type { Snapshot } from "./api/snapshot-types";
import { useSnapshot } from "./api/use-snapshot";
import { ActivityPanel } from "./sections/activity/activity-panel";
import { AutomationPanel } from "./sections/automation/automation-panel";
import { ConversationsPanel } from "./sections/conversations/conversations-panel";
import { EventsPanel } from "./sections/events/events-panel";
import { DashboardHeader } from "./sections/header/dashboard-header";
import { Headline, PendingHeadline } from "./sections/header/headline";
import { KpiTiles } from "./sections/header/kpi-tiles";
import { HomeAssistantPanel } from "./sections/home-assistant/home-assistant-panel";
import { QuotaPanel } from "./sections/quota/quota-panel";
import { QuotaTiles } from "./sections/quota/quota-tiles";
import { SkillsPanel } from "./sections/skills/skills-panel";
import { SubagentsPanel } from "./sections/subagents/subagents-panel";
import { UsagePanel } from "./sections/usage/usage-panel";
import { WorkersPanel } from "./sections/workers/workers-panel";
import { WorkspacePanel } from "./sections/workspace/workspace-panel";
import type { TabId } from "./tabs/tab";
import { TabNav } from "./tabs/tab-nav";
import { openTab, useTab } from "./tabs/use-tab";

type TabContentProps = Readonly<{
	tab: TabId;
	snapshot: Snapshot;
	// 最近の出来事を絞り込む会話セッション。null なら絞り込まない。
	activitySession: string | null;
	onActivitySessionChange: (sessionKey: string | null) => void;
}>;

function TabContent(props: TabContentProps) {
	const { tab, snapshot, activitySession, onActivitySessionChange } = props;

	switch (tab) {
		case "overview":
			return (
				<>
					<KpiTiles snapshot={snapshot} />
					<QuotaTiles statuses={snapshot.agent.usage} />
					<div className="grid">
						<ConversationsPanel
							conversations={snapshot.conversations}
							names={snapshot.conversationNames}
							onShowActivity={(sessionKey) => {
								onActivitySessionChange(sessionKey);
								openTab("activity");
							}}
						/>
						<EventsPanel events={snapshot.events} />
						<SubagentsPanel
							subagents={snapshot.agent.subagents}
							names={snapshot.conversationNames}
						/>
					</div>
				</>
			);
		case "workers":
			return <WorkersPanel board={snapshot.workers} names={snapshot.conversationNames} />;
		case "automation":
			return (
				<AutomationPanel
					automation={snapshot.automation}
					events={snapshot.events}
					sources={snapshot.sources}
					triggers={snapshot.triggers}
				/>
			);
		case "skills":
			return <SkillsPanel library={snapshot.skills} />;
		case "usage":
			return (
				<div className="grid">
					<QuotaPanel statuses={snapshot.agent.usage} />
					<UsagePanel />
				</div>
			);
		case "activity":
			return (
				<ActivityPanel
					records={snapshot.activity}
					names={snapshot.conversationNames}
					sessionKey={activitySession}
					onSessionKeyChange={onActivitySessionChange}
				/>
			);
		case "environment":
			return (
				<div className="grid">
					{snapshot.homeAssistant == null ? null : (
						<HomeAssistantPanel homeAssistant={snapshot.homeAssistant} />
					)}
					<WorkspacePanel workspace={snapshot.workspace} />
				</div>
			);
		default: {
			const unexpected: never = tab;
			throw new Error(`Unexpected tab: ${String(unexpected)}.`);
		}
	}
}

export function DashboardPage() {
	const { data: snapshot, dataUpdatedAt, error } = useSnapshot();
	const tab = useTab();
	const [activitySession, setActivitySession] = useState<string | null>(null);

	const runningWorkers = snapshot?.workers.running ?? 0;

	return (
		<div className="page">
			<DashboardHeader snapshot={snapshot} updatedAt={dataUpdatedAt} error={error} />
			{snapshot === undefined ? (
				<PendingHeadline error={error} />
			) : (
				<Headline snapshot={snapshot} />
			)}
			<TabNav current={tab} counts={{ workers: runningWorkers }} />

			<main>
				{snapshot === undefined ? null : (
					<TabContent
						tab={tab}
						snapshot={snapshot}
						activitySession={activitySession}
						onActivitySessionChange={setActivitySession}
					/>
				)}
			</main>
		</div>
	);
}
