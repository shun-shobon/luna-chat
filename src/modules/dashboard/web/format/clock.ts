import { formatLocalDate } from "../../../../shared/local-date";

const TIME_FORMAT = new Intl.DateTimeFormat("ja-JP", {
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
});

export function formatClock(iso: string, today: string): string {
	const date = new Date(iso);
	const time = TIME_FORMAT.format(date);

	if (formatLocalDate(date) === today) {
		return time;
	}

	const monthDay = `${String(date.getMonth() + 1)}/${String(date.getDate())}`;
	const hourMinute = time.slice(0, 5);
	return `${monthDay} ${hourMinute}`;
}
