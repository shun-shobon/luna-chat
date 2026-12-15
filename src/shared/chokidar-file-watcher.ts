import { watch } from "chokidar";
import type { FSWatcher } from "chokidar";

// 1つのファイルの作成・変更・削除を知らせる。準備ができた時にも1回知らせ、監視を始めるまでの変更を取りこぼさない。
export class ChokidarFileWatcher {
	readonly #path: string;
	#rejectReady: ((error: Error) => void) | undefined;
	#watcher: FSWatcher | undefined;

	constructor(path: string) {
		this.#path = path;
	}

	async start(input: { onChange: () => void; onError: (error: unknown) => void }): Promise<void> {
		const watcher = watch(this.#path, { ignoreInitial: true });
		watcher.on("add", input.onChange);
		watcher.on("change", input.onChange);
		watcher.on("unlink", input.onChange);
		this.#watcher = watcher;
		try {
			await new Promise<void>((resolve, reject) => {
				this.#rejectReady = reject;
				let ready = false;
				watcher.once("ready", () => {
					ready = true;
					input.onChange();
					resolve();
				});
				watcher.on("error", (error) => {
					if (ready) input.onError(error);
					else reject(error instanceof Error ? error : new Error(String(error)));
				});
			});
		} finally {
			this.#rejectReady = undefined;
		}
	}

	async close(): Promise<void> {
		const watcher = this.#watcher;
		this.#watcher = undefined;
		this.#rejectReady?.(new Error("File watcher closed before becoming ready"));
		await watcher?.close();
	}
}
