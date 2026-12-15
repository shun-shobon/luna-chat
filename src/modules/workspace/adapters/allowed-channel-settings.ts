import type { WorkspaceConfigStore } from "./workspace-config-store";

export type AllowedChannelChange = "add" | "remove";

export class AllowedChannelSettings {
	constructor(private readonly config: Pick<WorkspaceConfigStore, "current" | "update">) {}

	get ids(): ReadonlySet<string> {
		return new Set(this.config.current.discord.allowedChannelIds);
	}

	async change(action: AllowedChannelChange, channelId: string): Promise<boolean> {
		return await this.config.update((config) => {
			const ids = new Set(config.discord.allowedChannelIds);
			if (action === "add" ? ids.has(channelId) : !ids.has(channelId)) return false;
			if (action === "add") ids.add(channelId);
			else ids.delete(channelId);
			config.discord.allowedChannelIds = [...ids];
			return true;
		});
	}
}
