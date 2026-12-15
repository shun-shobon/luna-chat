import { stat } from "node:fs/promises";

import { writeFileAtomic } from "../../../shared/atomic-file";
import { SerialQueue } from "../../../shared/serial-queue";
import type { LoggerPort } from "../../observability/ports/logger-port";
import type { WorkspaceConfig } from "../domain/workspace-config";
import { readWorkspaceConfig, serializeWorkspaceConfig } from "./config-toml";

type FileWatcher = Readonly<{
	start(input: { onChange: () => void; onError: (error: unknown) => void }): Promise<void>;
	close(): Promise<void>;
}>;

type WorkspaceConfigHooks = Readonly<{
	// モデルのカタログとの照合のように、ファイルだけでは決まらない検証。通らなければ例外を投げる。
	validate(config: WorkspaceConfig): void;
	onChange(previous: WorkspaceConfig, next: WorkspaceConfig): void;
}>;

// config.toml の今の設定を持ち、ファイルの変更を監視して読み直す。検証を通った時だけ全体を置き換える。
export class WorkspaceConfigStore {
	readonly #logger: LoggerPort;
	readonly #path: string;
	readonly #queue = new SerialQueue();
	readonly #reloadDebounceMs: number;
	readonly #watcher: FileWatcher;

	#closed = false;
	#current: WorkspaceConfig;
	#hooks: WorkspaceConfigHooks | undefined;
	#reloadTimer: NodeJS.Timeout | undefined;

	constructor(
		input: Readonly<{
			initial: WorkspaceConfig;
			logger: LoggerPort;
			path: string;
			reloadDebounceMs: number;
			watcher: FileWatcher;
		}>,
	) {
		this.#current = input.initial;
		this.#logger = input.logger;
		this.#path = input.path;
		this.#reloadDebounceMs = input.reloadDebounceMs;
		this.#watcher = input.watcher;
	}

	get current(): WorkspaceConfig {
		return this.#current;
	}

	async start(hooks: WorkspaceConfigHooks): Promise<void> {
		this.#hooks = hooks;
		await this.#watcher.start({
			onChange: () => this.#scheduleReload(),
			onError: (error) => this.#logger.error("workspace.config_watcher_failed", { error }),
		});
	}

	async close(): Promise<void> {
		this.#closed = true;
		clearTimeout(this.#reloadTimer);
		this.#reloadTimer = undefined;
		await this.#watcher.close();
	}

	reload(): Promise<void> {
		return this.#queue.run(async () => {
			if (this.#closed) return;
			try {
				this.#apply(await this.#readValidated());
			} catch (error: unknown) {
				this.#logger.error("workspace.config_reload_failed", { error, path: this.#path });
			}
		});
	}

	// change はファイルから読み直した設定を書き換え、変えたかどうかを返す。
	update(change: (config: WorkspaceConfig) => boolean): Promise<boolean> {
		return this.#queue.run(async () => {
			const config = await this.#readValidated();
			const changed = change(config);
			if (changed) {
				const { mode } = await stat(this.#path);
				await writeFileAtomic(this.#path, serializeWorkspaceConfig(config), {
					mode: mode & 0o777,
				});
			}
			this.#apply(config);
			return changed;
		});
	}

	async #readValidated(): Promise<WorkspaceConfig> {
		const config = await readWorkspaceConfig(this.#path);
		this.#requireHooks().validate(config);
		return config;
	}

	#apply(next: WorkspaceConfig): void {
		if (serializeWorkspaceConfig(next) === serializeWorkspaceConfig(this.#current)) return;
		const previous = this.#current;
		this.#current = next;
		this.#logger.info("workspace.config_reloaded", { path: this.#path });
		this.#requireHooks().onChange(previous, next);
	}

	#requireHooks(): WorkspaceConfigHooks {
		if (this.#hooks === undefined) throw new Error("Workspace config store is not started");
		return this.#hooks;
	}

	#scheduleReload(): void {
		if (this.#closed) return;
		clearTimeout(this.#reloadTimer);
		this.#reloadTimer = setTimeout(() => {
			this.#reloadTimer = undefined;
			void this.reload();
		}, this.#reloadDebounceMs);
	}
}
