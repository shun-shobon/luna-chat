import type { AgentRuntimeStatus } from "../../agent/ports/outbound/agent-session-port";
import type { AutomationStatus } from "../../automation/ports/automation-status";
import type { ConversationStatus } from "../../conversation/domain/conversation-status";
import type { DiscordConversationName } from "../../discord/domain/conversation-name";
import type { EventExecutionStatus } from "../../event/ports/event-execution-port";
import type { HomeAssistantStatus } from "../../home-assistant/domain/home-assistant-status";
import type { RecentLogRecord } from "../../observability/ports/logger-port";
import type { SkillLibraryStatus } from "../../skill/domain/skill";
import type { SourceSnapshot } from "../../source/domain/source";
import type { TriggerSnapshot } from "../../trigger/domain/trigger";
import type { WorkerBoardStatus } from "../../worker/domain/worker";
import type { WorkspaceStatus } from "../../workspace/domain/workspace-status";

export interface DashboardSourcePort {
	activity(): readonly RecentLogRecord[];
	agent(): AgentRuntimeStatus;
	automation(): AutomationStatus;
	// Discordの会話でない場合と、名前をまだ取得できていない場合は null を返す。
	conversationName(sessionKey: string): DiscordConversationName | null;
	conversations(): readonly ConversationStatus[];
	eventSources(): SourceSnapshot;
	events(): readonly EventExecutionStatus[];
	homeAssistant(): HomeAssistantStatus | null;
	skills(): SkillLibraryStatus;
	triggers(): TriggerSnapshot;
	workers(): WorkerBoardStatus;
	workspace(): WorkspaceStatus;
}
