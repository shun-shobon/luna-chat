import { setImmediate } from "node:timers/promises";

// タイマーも I/O も使わない偽物だけで動く処理を、続きがなくなるまで進める。
export async function settleMicrotasks(): Promise<void> {
	await setImmediate();
}
