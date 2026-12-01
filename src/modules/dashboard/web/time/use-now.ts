import { useSyncExternalStore } from "react";

import { formatLocalDate } from "../../../../shared/local-date";

// 経過時間と残り時間の表示を1秒ごとに進める、ページ全体で共有する時計。購読者がいる間だけタイマーを動かす。
const TICK_MS = 1000;

const listeners = new Set<() => void>();
let currentMs = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;

function tick(): void {
	currentMs = Date.now();

	for (const listener of listeners) {
		listener();
	}
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);

	if (timer === undefined) {
		currentMs = Date.now();
		timer = setInterval(tick, TICK_MS);
	}

	return () => {
		listeners.delete(listener);

		if (listeners.size === 0) {
			clearInterval(timer);
			timer = undefined;
		}
	};
}

function readNow(): number {
	return currentMs;
}

function readToday(): string {
	return formatLocalDate(new Date(currentMs));
}

// 現在時刻（ミリ秒）。1秒ごとに再描画する。
export function useNow(): number {
	return useSyncExternalStore(subscribe, readNow);
}

// 今日のローカル日付（YYYY-MM-DD）。日付が変わったときだけ再描画する。
export function useToday(): string {
	return useSyncExternalStore(subscribe, readToday);
}
