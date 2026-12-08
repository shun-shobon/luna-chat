import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import { AllowedChannelSettings } from "../modules/workspace/adapters/allowed-channel-settings";
import type { InitializedWorkspace } from "../modules/workspace/adapters/initialize-workspace";
import { WorkspaceTrash } from "../modules/workspace/adapters/workspace-trash";
import type { WorkspaceConfig } from "../modules/workspace/domain/workspace-config";
import type { WorkspaceSchedule } from "../modules/workspace/domain/workspace-schedule";

// 初期化済みのワークスペースと設定。設定は起動時に読んだものを使い続ける。
export class WorkspaceService extends Service {
	static readonly inject = ["log"];

	readonly config: WorkspaceConfig;
	readonly schedule: WorkspaceSchedule;
	readonly lunaHomeDir: string;
	readonly workspaceDir: string;
	readonly configPath: string;
	readonly cronPath: string;
	readonly tasksDir: string;
	readonly allowedChannels: AllowedChannelSettings;
	readonly trash: WorkspaceTrash;

	constructor(ctx: Context, workspace: InitializedWorkspace) {
		super(ctx, "workspace");
		this.config = workspace.config;
		this.schedule = workspace.schedule;
		this.lunaHomeDir = workspace.lunaHomeDir;
		this.workspaceDir = workspace.workspaceDir;
		this.configPath = workspace.configPath;
		this.cronPath = workspace.cronPath;
		this.tasksDir = workspace.tasksDir;
		this.allowedChannels = new AllowedChannelSettings(
			workspace.configPath,
			workspace.config.discord.allowedChannelIds,
		);
		this.trash = new WorkspaceTrash(workspace.workspaceDir, ctx.log.logger);
	}
}
