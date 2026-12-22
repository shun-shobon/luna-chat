import { vi } from "vitest";

// vi.waitFor の既定は50ms間隔で、数msで済む待ちも次の確認まで延びる。既定の1秒の上限も、負荷の高いCIでは足りない。
export async function waitFor<T>(callback: () => T | Promise<T>): Promise<T> {
	return await vi.waitFor(callback, { interval: 5, timeout: 4_000 });
}
