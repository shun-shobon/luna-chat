import { formatLocalDate } from "../../../../shared/local-date";

const TIME_FORMAT = new Intl.DateTimeFormat("ja-JP", {
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
});

// 今日の時刻は秒まで、別の日は日付と時分で表す。today はローカル日付（YYYY-MM-DD）。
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
