import { useSyncExternalStore } from "react";

import { formatLocalDate } from "../../../../shared/local-date";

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

export function useNow(): number {
	return useSyncExternalStore(subscribe, readNow);
}

export function useToday(): string {
	return useSyncExternalStore(subscribe, readToday);
}
