import type { UsageDay } from "../domain/token-usage";

export interface TokenUsagePort {
	// 今日を含む直近30日分を古い順に返す。
	dailyUsage(): Promise<readonly UsageDay[]>;
}
