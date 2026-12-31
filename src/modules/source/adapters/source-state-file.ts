import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { writeFileAtomic } from "../../../shared/atomic-file";
import type { SourceStatePort, SourceStateRecord } from "../ports/source-storage-port";

export class SourceStateFile implements SourceStatePort {
	constructor(private readonly path: string) {}

	async save(record: SourceStateRecord): Promise<void> {
		await mkdir(dirname(this.path), { recursive: true });
		await writeFileAtomic(this.path, `${JSON.stringify(record, null, "\t")}\n`, { mode: 0o600 });
	}
}
