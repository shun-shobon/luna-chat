import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { writeFileAtomic } from "../../../../../shared/atomic-file";
import type { LoggerPort } from "../../../../observability/ports/logger-port";
import type { UsageSnapshot } from "./usage";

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
