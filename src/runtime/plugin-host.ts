import type { Context, Fiber, Plugin } from "@deepseek-ai/cordis";

// id を付けてプラグインを読み込み、後から外せるようにする。
// アプリが起動した後に読み込んだプラグインは、読み込んだ時点で起動の段まで進める。
export class PluginHost {
	private readonly root: Context;
	private readonly fibers = new Map<string, Fiber>();
	private started = false;

	constructor(root: Context) {
		this.root = root;
	}

	async load<T>(id: string, plugin: Plugin.Object<T>, config: T): Promise<void> {
		if (this.fibers.has(id)) throw new Error(`Plugin is already loaded: ${id}`);
		const fiber = this.root.plugin(plugin, config);
		try {
			await fiber;
			if (this.started) await this.root.lifecycle.start();
		} catch (error: unknown) {
			await fiber.dispose();
			throw error;
		}
		this.fibers.set(id, fiber);
	}

	async unload(id: string): Promise<void> {
		const fiber = this.fibers.get(id);
		if (fiber === undefined) throw new Error(`Plugin is not loaded: ${id}`);
		this.fibers.delete(id);
		await fiber.dispose();
	}

	// 読み込んだ順に起動する。起動の順序はプラグインを読み込む順で決まる。
	async start(signal?: AbortSignal): Promise<void> {
		await this.root.lifecycle.start(signal);
		this.started = true;
	}

	// 後から読み込んだものから順に外す。
	async unloadAll(): Promise<void> {
		for (const id of [...this.fibers.keys()].toReversed()) await this.unload(id);
	}
}
