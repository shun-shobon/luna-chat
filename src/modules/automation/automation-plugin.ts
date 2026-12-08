import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import {
	readWorkspaceSchedule,
	removeWorkspaceScheduleJob,
} from "../workspace/adapters/schedule-toml";
import { TRASH_RETENTION_DAYS } from "../workspace/adapters/workspace-trash";
import { readHeartbeatContext } from "../workspace/application/workspace-instructions";
import { ChildProcessCheckRunner } from "./adapters/child-process-check-runner";
import { ChokidarScheduleWatcher } from "./adapters/chokidar-schedule-watcher";
import { CronScheduleTimer } from "./adapters/cron-schedule-timer";
import { randomIntegerInclusive, SystemAutomationClock } from "./adapters/system-clock";
import { AutomationService } from "./application/automation-service";
import { HeartbeatController } from "./application/heartbeat-controller";
import { MemoryMaintenanceController } from "./application/memory-maintenance-controller";
import { RetentionCleaner } from "./application/retention-cleaner";
import { ScheduleController } from "./application/schedule-controller";
import type { AutomationStatus } from "./ports/automation-status";
import type { AutomationWorkspacePort } from "./ports/automation-workspace-port";

const SCHEDULE_RELOAD_DEBOUNCE_MS = 250;
const SCHEDULE_CHECK_TIMEOUT_MS = 120_000;
const SCHEDULE_CHECK_KILL_GRACE_MS = 5_000;
const TRASH_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

declare module "@deepseek-ai/cordis" {
	interface Context {
		automation: AutomationStatusService;
	}
}

class AutomationStatusService extends Service {
	private readonly automation: AutomationService;

	constructor(ctx: Context, automation: AutomationService) {
		super(ctx, "automation");
		this.automation = automation;
	}

	snapshot(): AutomationStatus {
		return this.automation.snapshot();
	}
}

export type AutomationPluginConfig = Readonly<{ parentEnvironment: NodeJS.ProcessEnv }>;

// ハートビート・日次整理・cron・記録の掃除。
export const automationPlugin = {
	name: "automation",
	provide: "automation",
	inject: ["log", "lifecycle", "conversation", "agent", "workspace"],
	async apply(ctx: Context, config: AutomationPluginConfig): Promise<void> {
		const logger = ctx.log.logger;
		const workspace = ctx.workspace;
		const executor = ctx.conversation;
		const agent = ctx.agent;
		const clock = new SystemAutomationClock();
		const scheduleTimer = new CronScheduleTimer();
		const automationWorkspace: AutomationWorkspacePort = {
			readHeartbeatContext: async () => await readHeartbeatContext(workspace.workspaceDir),
			readSchedule: async () => await readWorkspaceSchedule(workspace.cronPath),
			removeScheduleJob: (jobId) => {
				removeWorkspaceScheduleJob(workspace.cronPath, jobId);
			},
		};
		const automation = new AutomationService({
			heartbeat: new HeartbeatController({
				clock,
				enabled: workspace.config.heartbeat.enabled,
				executor,
				logger,
				nextDelayMs: () =>
					randomIntegerInclusive(
						workspace.config.heartbeat.minIntervalMs,
						workspace.config.heartbeat.maxIntervalMs,
					),
				workspace: automationWorkspace,
			}),
			memoryMaintenance: new MemoryMaintenanceController({
				clock,
				cron: workspace.config.memory.maintenanceCron,
				enabled: workspace.config.memory.enabled,
				executor,
				scheduleTimer,
			}),
			cleaners: [
				...(workspace.config.agent.transcriptCleanupEnabled
					? [
							new RetentionCleaner({
								cleanupIntervalMs: workspace.config.agent.transcriptCleanupIntervalMs,
								clock,
								failureEvent: "automation.transcript_retention.prune_failed",
								logger,
								pruner: {
									prune: async (now, retentionMs) => {
										await agent.pruneTranscripts(now, retentionMs);
									},
								},
								retentionMs: workspace.config.agent.transcriptRetentionMs,
							}),
						]
					: []),
				new RetentionCleaner({
					cleanupIntervalMs: TRASH_CLEANUP_INTERVAL_MS,
					clock,
					failureEvent: "workspace.trash.prune_failed",
					logger,
					pruner: { prune: async (now) => await workspace.trash.prune(now) },
					retentionMs: TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000,
				}),
			],
			schedule: new ScheduleController({
				checkRunner: new ChildProcessCheckRunner({
					cwd: workspace.workspaceDir,
					killGraceMs: SCHEDULE_CHECK_KILL_GRACE_MS,
					parentEnvironment: config.parentEnvironment,
					timeoutMs: SCHEDULE_CHECK_TIMEOUT_MS,
				}),
				clock,
				executor,
				logger,
				reloadDebounceMs: SCHEDULE_RELOAD_DEBOUNCE_MS,
				scheduleTimer,
				watcher: new ChokidarScheduleWatcher(workspace.cronPath),
				workspace: automationWorkspace,
			}),
		});
		await ctx.plugin(AutomationStatusService, automation);

		ctx.lifecycle.register({
			start: async () => await automation.startAutomation(workspace.schedule),
			stopIntake: async () => await automation.stopIntake(),
			drain: async () => await automation.drain(),
		});
	},
};
