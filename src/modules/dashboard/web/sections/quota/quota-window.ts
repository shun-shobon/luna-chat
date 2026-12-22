import type { ProviderUsage } from "../../api/snapshot-types";

type AvailableUsage = Extract<ProviderUsage, { status: "available" }>;
type QuotaLimit = AvailableUsage["limits"][number];
type QuotaWindow = QuotaLimit["windows"][number];

export type NamedQuotaWindow = Readonly<{ limitName: string | null; window: QuotaWindow }>;

const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 1440;
const MINUTES_PER_WEEK = 10_080;

const WARNING_PERCENT = 75;
const CRITICAL_PERCENT = 90;

export function windowLabel(minutes: number): string {
	if (minutes === MINUTES_PER_WEEK) {
		return "週";
	}
	if (minutes % MINUTES_PER_DAY === 0) {
		return `${String(minutes / MINUTES_PER_DAY)}日`;
	}
	if (minutes % MINUTES_PER_HOUR === 0) {
		return `${String(minutes / MINUTES_PER_HOUR)}時間`;
	}
	return `${String(minutes)}分`;
}

export function quotaTone(usedPercent: number): "normal" | "warning" | "critical" {
	if (usedPercent >= CRITICAL_PERCENT) {
		return "critical";
	}
	if (usedPercent >= WARNING_PERCENT) {
		return "warning";
	}
	return "normal";
}

// 最も使用率の高い枠。先に上限へ達する見込みの高いものを概要で見せる。
export function tightestWindow(usage: AvailableUsage): NamedQuotaWindow | undefined {
	const windows = usage.limits.flatMap((limit) =>
		limit.windows.map((window): NamedQuotaWindow => ({ limitName: limit.name, window })),
	);

	return windows.toSorted((left, right) => right.window.usedPercent - left.window.usedPercent)[0];
}

export function describeWindow({ limitName, window }: NamedQuotaWindow): string {
	const label = windowLabel(window.windowMinutes);
	return limitName == null ? label : `${limitName}・${label}`;
}
