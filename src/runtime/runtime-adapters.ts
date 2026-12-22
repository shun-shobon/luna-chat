import { fetchUsage } from "../modules/agent/adapters/outbound/pi/usage";
import { CronScheduleTimer } from "../modules/automation/adapters/cron-schedule-timer";
import type {
	AutomationScheduleTimerPort,
	AutomationScheduleWatcherPort,
} from "../modules/automation/ports/automation-schedule-port";
import { startDashboardServer } from "../modules/dashboard/adapters/dashboard-server";
import { createDiscordGatewayClient } from "../modules/discord/adapters/discord-gateway-adapter";
import { startHttpEventServer } from "../modules/http/adapters/http-event-server";
import { ChokidarFileWatcher } from "../shared/chokidar-file-watcher";
import { createAgentModels } from "./agent-runtime";

// プロセスの外（Discord、モデル、待ち受けるポート、ファイルの監視、時計）との接点。テストはここだけを差し替えて全体を組み立てる。
export type RuntimeAdapters = Readonly<{
	createAgentModels: typeof createAgentModels;
	createDiscordClient: typeof createDiscordGatewayClient;
	createFileWatcher(path: string): AutomationScheduleWatcherPort;
	createScheduleTimer(): AutomationScheduleTimerPort;
	fetchUsage: typeof fetchUsage;
	startDashboardServer: typeof startDashboardServer;
	startHttpEventServer: typeof startHttpEventServer;
}>;

export const runtimeAdapters: RuntimeAdapters = {
	createAgentModels,
	createDiscordClient: createDiscordGatewayClient,
	createFileWatcher: (path) => new ChokidarFileWatcher(path),
	createScheduleTimer: () => new CronScheduleTimer(),
	fetchUsage,
	startDashboardServer,
	startHttpEventServer,
};
