const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86_400;

// 大きい方から2つの単位で表す（「3日4時間」「5分12秒」など）。
export function formatDuration(milliseconds: number): string {
	const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));

	const days = Math.floor(totalSeconds / SECONDS_PER_DAY);
	const hours = Math.floor((totalSeconds % SECONDS_PER_DAY) / SECONDS_PER_HOUR);
	const minutes = Math.floor((totalSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
	const seconds = totalSeconds % SECONDS_PER_MINUTE;

	if (days > 0) {
		return `${String(days)}日${String(hours)}時間`;
	}
	if (hours > 0) {
		return `${String(hours)}時間${String(minutes)}分`;
	}
	if (minutes > 0) {
		return `${String(minutes)}分${String(seconds)}秒`;
	}
	return `${String(seconds)}秒`;
}

export function formatElapsed(since: string, nowMs: number): string {
	return formatDuration(nowMs - Date.parse(since));
}

export function formatRemaining(until: string, nowMs: number): string {
	const remainingMs = Date.parse(until) - nowMs;

	if (remainingMs <= 0) {
		return "まもなく";
	}

	return `あと${formatDuration(remainingMs)}`;
}
