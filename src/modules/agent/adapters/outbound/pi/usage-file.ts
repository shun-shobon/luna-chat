import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { writeFileAtomic } from "../../../../../shared/atomic-file";
import type { LoggerPort } from "../../../../observability/ports/logger-port";
import type { UsageSnapshot } from "./usage";

// ワークスペースのスクリプトから読める場所へ書き出す。書き出せなくても、取得できた使用枠の表示は続ける。
export async function writeUsageFile(
	filePath: string,
	usage: UsageSnapshot,
	logger: LoggerPort,
): Promise<void> {
	try {
		await mkdir(dirname(filePath), { recursive: true });
		await writeFileAtomic(filePath, `${JSON.stringify(usage, null, 2)}\n`);
	} catch (error: unknown) {
		logger.warn("agent.usage_write_failed", { error });
	}
}
