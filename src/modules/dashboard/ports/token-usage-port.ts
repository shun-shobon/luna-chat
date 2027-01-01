import type { UsageDay } from "../domain/token-usage";

export interface TokenUsagePort {
	dailyUsage(): Promise<readonly UsageDay[]>;
}
