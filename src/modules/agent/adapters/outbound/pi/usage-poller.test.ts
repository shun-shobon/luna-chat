import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProviderUsage } from "../../../ports/outbound/agent-session-port";
import { UsagePoller } from "./usage-poller";

const USAGE: ProviderUsage = { status: "unavailable", reason: "logged_out" };

describe("UsagePoller", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("失敗を知らせた後も、次の間隔で取得し直す", async () => {
		const fetch = vi
			.fn<() => Promise<ProviderUsage>>()
			.mockRejectedValueOnce(new Error("timed out"))
			.mockResolvedValueOnce(USAGE);
		const { poller, onUsage, onError, warn } = setup(fetch);

		poller.start();
		await vi.advanceTimersByTimeAsync(0);

		expect(onError).toHaveBeenCalledWith("timed out");
		expect(warn).toHaveBeenCalledWith(
			"agent.usage_fetch_failed",
			expect.objectContaining({ provider: "claude-code" }),
		);
		expect(onUsage).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1000);

		expect(onUsage).toHaveBeenCalledWith(USAGE);
		await poller.stop();
	});

	it("止めると取得中のものを中断し、結果も失敗も知らせない", async () => {
		const fetch = vi.fn(
			async (signal: AbortSignal) =>
				await new Promise<ProviderUsage>((_resolve, reject) => {
					signal.addEventListener("abort", () => {
						reject(new Error("aborted"));
					});
				}),
		);
		const { poller, onUsage, onError } = setup(fetch);

		poller.start();
		await poller.stop();
		await vi.advanceTimersByTimeAsync(10_000);

		expect(fetch).toHaveBeenCalledOnce();
		expect(onUsage).not.toHaveBeenCalled();
		expect(onError).not.toHaveBeenCalled();
	});
});

function setup(fetch: (signal: AbortSignal) => Promise<ProviderUsage>) {
	const onUsage = vi.fn();
	const onError = vi.fn();
	const warn = vi.fn();
	const poller = new UsagePoller({
		provider: "claude-code",
		fetch,
		intervalMs: 1000,
		logger: { child: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
		onUsage,
		onError,
	});
	return { poller, onUsage, onError, warn };
}
