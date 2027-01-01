import { setImmediate } from "node:timers/promises";

export async function settleMicrotasks(): Promise<void> {
	await setImmediate();
}
