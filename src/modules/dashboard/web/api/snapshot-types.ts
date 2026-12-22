import type { SnapshotResponse } from "../../domain/snapshot-response";

export type Snapshot = SnapshotResponse;
export type AgentStatus = Snapshot["agent"];
export type ProviderUsageStatus = AgentStatus["usage"][number];
export type ProviderUsage = NonNullable<ProviderUsageStatus["usage"]>;
export type Conversation = Snapshot["conversations"][number];
export type EventExecution = Snapshot["events"][number];
export type TaskBoard = Snapshot["tasks"];
export type Task = TaskBoard["tasks"][number];
export type TaskReport = Task["reports"][number];
export type TaskMessage = Task["messages"][number];
export type TaskOrigin = Task["origin"];
export type Automation = Snapshot["automation"];
export type ScheduleJob = Automation["schedule"][number];
export type HomeAssistant = NonNullable<Snapshot["homeAssistant"]>;
export type Workspace = Snapshot["workspace"];
export type TrashFolder = Workspace["trash"][number];
export type ActivityRecord = Snapshot["activity"][number];
