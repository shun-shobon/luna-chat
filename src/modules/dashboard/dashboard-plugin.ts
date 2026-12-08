import type { Context } from "@deepseek-ai/cordis";

import type { HonoServerHandle } from "../../shared/hono-server";
import { startDashboardServer } from "./adapters/dashboard-server";
import { DashboardService } from "./application/dashboard-service";

export type DashboardPluginConfig = Readonly<{ hostname: string; port: number; startedAt: Date }>;

// 各モジュールの状態を集めて見せる。Home Assistant と Minecraft は任意のプラグインなので、無ければ null を出す。
export const dashboardPlugin = {
	name: "dashboard",
	inject: ["log", "lifecycle", "agent", "conversation", "workspace", "tasks", "automation"],
	apply(ctx: Context, config: DashboardPluginConfig): void {
		const { log, agent, conversation, workspace, tasks, automation } = ctx;
		const dashboard = new DashboardService({
			now: () => new Date(),
			sources: {
				activity: () => log.recent(),
				agent: () => agent.status(),
				homeAssistant: () => ctx.get("home-assistant")?.status() ?? null,
				minecraft: () => ctx.get("minecraft")?.snapshot() ?? null,
				automation: () => automation.snapshot(),
				workspace: () => workspace.trash.status(),
				conversations: () => conversation.snapshot(),
				events: () => conversation.eventsSnapshot(),
				tasks: () => tasks.snapshot(),
			},
			startedAt: config.startedAt,
		});

		let server: HonoServerHandle | undefined;
		ctx.lifecycle.register({
			start: async () => {
				server = await startDashboardServer({
					dashboard,
					hostname: config.hostname,
					port: config.port,
					onError: (error) => log.logger.error("dashboard.server_failed", { error }),
				});
			},
			close: async () => await server?.close(),
		});
	},
};
