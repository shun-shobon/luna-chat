import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { z } from "zod";

import { writeFileAtomic } from "../../../shared/atomic-file";
import { hasErrorCode } from "../../../shared/error-code";
import { SerialQueue } from "../../../shared/serial-queue";
import type { SkillUsage } from "../domain/skill";

const usageSchema = z.record(
	z.string(),
	z.strictObject({ lastUsedAt: z.iso.datetime(), uses: z.number().int().nonnegative() }),
);

// 使われていないskillを日次整理で片付けられるよう、最後に読み込んだ時刻と回数を残す。
export class SkillUsageStore {
	readonly #queue = new SerialQueue();

	constructor(private readonly filePath: string) {}

	record(name: string, at: Date): Promise<void> {
		return this.#queue.run(async () => {
			const previous = this.read();
			const uses = (previous.get(name)?.uses ?? 0) + 1;
			const usage = {
				...Object.fromEntries(previous),
				[name]: { lastUsedAt: at.toISOString(), uses },
			};
			await mkdir(dirname(this.filePath), { recursive: true });
			await writeFileAtomic(this.filePath, `${JSON.stringify(usage, null, "\t")}\n`);
		});
	}

	read(): ReadonlyMap<string, SkillUsage> {
		try {
			return new Map(
				Object.entries(usageSchema.parse(JSON.parse(readFileSync(this.filePath, "utf8")))),
			);
		} catch (error: unknown) {
			if (hasErrorCode(error, "ENOENT")) return new Map();
			throw error;
		}
	}
}
