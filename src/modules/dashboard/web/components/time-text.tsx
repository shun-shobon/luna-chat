import { formatClock } from "../format/clock";
import { formatElapsed, formatRemaining } from "../format/duration";
import { useNow, useToday } from "../time/use-now";

export function Elapsed({ since, suffix = "" }: Readonly<{ since: string; suffix?: string }>) {
	const nowMs = useNow();
	return formatElapsed(since, nowMs) + suffix;
}

export function Remaining({ until }: Readonly<{ until: string }>) {
	const nowMs = useNow();
	return formatRemaining(until, nowMs);
}

export function Clock({ at }: Readonly<{ at: string }>) {
	const today = useToday();
	return formatClock(at, today);
}
