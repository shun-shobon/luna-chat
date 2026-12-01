import { formatClock } from "../format/clock";
import { formatElapsed, formatRemaining } from "../format/duration";
import { useNow, useToday } from "../time/use-now";

// 時刻から今までの経過時間。suffix は「前」などの後置き。
export function Elapsed({ since, suffix = "" }: Readonly<{ since: string; suffix?: string }>) {
	const nowMs = useNow();
	return formatElapsed(since, nowMs) + suffix;
}

// 予定時刻までの残り時間。
export function Remaining({ until }: Readonly<{ until: string }>) {
	const nowMs = useNow();
	return formatRemaining(until, nowMs);
}

export function Clock({ at }: Readonly<{ at: string }>) {
	const today = useToday();
	return formatClock(at, today);
}
