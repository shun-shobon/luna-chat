import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { writeFileAtomic } from "../../../shared/atomic-file";
import { workerSchema } from "../domain/worker";
import type { Worker } from "../domain/worker";
import type { WorkerStorePort } from "../ports/worker-store-port";

const WORKER_FILE_SUFFIX = ".json";

export class JsonFileWorkerStore implements WorkerStorePort {
	constructor(
		private readonly directory: string,
		private readonly onInvalidFile: (path: string, error: unknown) => void,
	) {}

	async loadAll(): Promise<readonly Worker[]> {
		const names = (await readdir(this.directory)).filter((name) =>
			name.endsWith(WORKER_FILE_SUFFIX),
		);
		const workers: Worker[] = [];
		for (const name of names.toSorted()) {
			const path = join(this.directory, name);
			try {
				workers.push(workerSchema.parse(JSON.parse(await readFile(path, "utf8"))));
			} catch (error: unknown) {
				this.onInvalidFile(path, error);
			}
		}
		return workers;
	}

	async save(worker: Worker): Promise<void> {
		const path = join(this.directory, `${worker.id}${WORKER_FILE_SUFFIX}`);
		await writeFileAtomic(path, `${JSON.stringify(worker, null, "\t")}\n`, { mode: 0o600 });
	}
}
