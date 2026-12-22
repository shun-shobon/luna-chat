import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

import { z } from "zod";

import { writeFileAtomic } from "../../../shared/atomic-file";
import { hasErrorCode } from "../../../shared/error-code";
import type { LoggerPort } from "../../observability/ports/logger-port";
import { fileStampSchema } from "./session-file-usage";
import type { SessionFileUsage } from "./session-file-usage";
import { TranscriptUsage, transcriptUsageStateSchema } from "./transcript-usage";

// 記録の読み方（数える行や組の分け方）を変えたら上げる。古い集計値を使い続けず、記録から作り直すため。
const FORMAT_VERSION = 1;

const savedFileSchema = z.strictObject({
	version: z.literal(FORMAT_VERSION),
	files: z.record(
		z.string(),
		z.strictObject({
			stamp: fileStampSchema,
			readOffset: z.number().int().nonnegative(),
			usage: transcriptUsageStateSchema,
		}),
	),
});
const versionSchema = z.looseObject({ version: z.number() });

// 記録ファイルごとの集計値を保存し、Luna の再起動後に全期間の記録を読み直さずに済ませる。
// 中身はすべて記録から作り直せるため、読み書きの失敗は警告にとどめて集計を続ける。
export class SessionUsageFile {
	readonly #filePath: string;
	readonly #logger: LoggerPort;

	constructor(input: Readonly<{ filePath: string; logger: LoggerPort }>) {
		this.#filePath = input.filePath;
		this.#logger = input.logger;
	}

	async load(): Promise<Map<string, SessionFileUsage>> {
		try {
			const value: unknown = JSON.parse(await readFile(this.#filePath, "utf8"));

			const version = versionSchema.safeParse(value);
			if (version.success && version.data.version !== FORMAT_VERSION) {
				return new Map();
			}

			const { files } = savedFileSchema.parse(value);
			return new Map(
				Object.entries(files).map(([path, file]) => [
					path,
					{ ...file, usage: TranscriptUsage.fromState(file.usage) },
				]),
			);
		} catch (error: unknown) {
			if (!hasErrorCode(error, "ENOENT")) {
				this.#logger.warn("dashboard.token_usage_load_failed", { error });
			}
			return new Map();
		}
	}

	async save(files: ReadonlyMap<string, SessionFileUsage>): Promise<void> {
		const saved: z.infer<typeof savedFileSchema> = {
			version: FORMAT_VERSION,
			files: Object.fromEntries(
				[...files].map(([path, file]) => [path, { ...file, usage: file.usage.toState() }]),
			),
		};

		try {
			await mkdir(dirname(this.#filePath), { recursive: true });
			await writeFileAtomic(this.#filePath, `${JSON.stringify(saved)}\n`);
		} catch (error: unknown) {
			this.#logger.warn("dashboard.token_usage_save_failed", { error });
		}
	}
}
