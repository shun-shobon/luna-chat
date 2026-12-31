import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

import { z } from "zod";

import { writeFileAtomic } from "../../../shared/atomic-file";
import { hasErrorCode } from "../../../shared/error-code";
import { jsonObjectSchema } from "../../../shared/json";
import type { TriggerState } from "../domain/trigger";
import type { TriggerStatePort, TriggerStateRecord } from "../ports/trigger-storage-port";

// problem は読み込むたびに調べ直すので、読み戻さない。
const stateFileSchema = z.object({
	loadedAt: z.iso.datetime().nullable(),
	error: z.string().nullable(),
	triggers: z.array(
		z.object({
			id: z.string(),
			status: z.enum(["waiting", "done", "expired"]),
			fires: z.number().int().nonnegative(),
			lastFiredAt: z.iso.datetime().nullable(),
			lastFiredBySubject: z.record(z.string(), z.iso.datetime()),
			definition: jsonObjectSchema,
		}),
	),
});

export class TriggerStateFile implements TriggerStatePort {
	constructor(private readonly path: string) {}

	async load(): Promise<readonly TriggerState[] | undefined> {
		let source: string;
		try {
			source = await readFile(this.path, "utf8");
		} catch (error: unknown) {
			if (hasErrorCode(error, "ENOENT")) return undefined;
			throw error;
		}
		return stateFileSchema.parse(JSON.parse(source)).triggers;
	}

	async save(record: TriggerStateRecord): Promise<void> {
		await mkdir(dirname(this.path), { recursive: true });
		await writeFileAtomic(this.path, `${JSON.stringify(record, null, "\t")}\n`, { mode: 0o600 });
	}
}
