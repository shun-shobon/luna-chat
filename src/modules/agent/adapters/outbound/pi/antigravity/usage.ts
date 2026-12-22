import { z } from "zod";

import type { ProviderUsage, UsageWindow } from "../../../../ports/outbound/agent-session-port";
import { probeAntigravity } from "./agy-cli";
import type { AgyRunInput } from "./agy-cli";

const bucketSchema = z.looseObject({
	window: z.string().optional(),
	remainingFraction: z.number().min(0).max(1).optional(),
	// まだ使っていない枠では省かれる。
	resetTime: z.iso.datetime({ offset: true }).optional(),
	disabled: z.boolean().optional(),
});
const quotaSummarySchema = z.looseObject({
	groups: z.array(
		z.looseObject({
			displayName: z.string().min(1),
			buckets: z.array(bucketSchema).optional(),
		}),
	),
});
type QuotaBucket = z.infer<typeof bucketSchema>;

const NAMED_WINDOW_MINUTES = new Map([
	["daily", 1440],
	["weekly", 10_080],
]);

function windowMinutes(window: string): number {
	const named = NAMED_WINDOW_MINUTES.get(window);
	if (named !== undefined) return named;
	const hours = /^(\d+)h$/u.exec(window)?.[1];
	if (hours === undefined) throw new Error(`Unknown Antigravity quota window: ${window}.`);
	return Number(hours) * 60;
}

// 長さか残量のない項目は説明だけのもので、使用率を持たない。
function toWindow(bucket: QuotaBucket): UsageWindow | undefined {
	const { window, remainingFraction, resetTime } = bucket;
	if (window === undefined || remainingFraction === undefined || (bucket.disabled ?? false)) {
		return undefined;
	}
	return {
		// 0.88 の残りを 12 と表す。小数の誤差は0.1%の単位で落とす。
		usedPercent: Math.round((1 - remainingFraction) * 1000) / 10,
		windowMinutes: windowMinutes(window),
		resetsAt: resetTime === undefined ? null : new Date(resetTime).toISOString(),
	};
}

function toLimits(summary: unknown): Extract<ProviderUsage, { status: "available" }>["limits"] {
	const parsed = quotaSummarySchema.safeParse(summary);
	if (!parsed.success) {
		throw new Error(`Unexpected Antigravity quota summary: ${parsed.error.message}`);
	}
	return parsed.data.groups
		.map((group) => ({
			name: group.displayName,
			windows: (group.buckets ?? [])
				.map(toWindow)
				.filter((window) => window !== undefined)
				.toSorted((left, right) => left.windowMinutes - right.windowMinutes),
		}))
		.filter((limit) => limit.windows.length > 0);
}

// `agy usage` は --gemini-dir を受け付けず、Luna とは別のログインの枠を返し得るため使わない。
export async function fetchAntigravityUsage(input: AgyRunInput): Promise<ProviderUsage> {
	const result = await probeAntigravity(
		input,
		async (agy, guard) => await agy.readQuotaSummary(guard),
	);
	if (result.state !== "ready") return { status: "unavailable", reason: result.state };
	return {
		status: "available",
		fetchedAt: new Date().toISOString(),
		planType: null,
		limits: toLimits(result.value),
	};
}
