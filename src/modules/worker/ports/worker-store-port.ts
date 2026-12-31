import type { Worker } from "../domain/worker";

export interface WorkerStorePort {
	loadAll(): Promise<readonly Worker[]>;
	save(worker: Worker): Promise<void>;
}
