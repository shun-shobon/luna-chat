import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { DashboardApiError, fetchValidated } from "./fetch-validated";

const SCHEMA = z.object({ value: z.number() });

describe("fetchValidated", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("キャッシュを使わずに取得し、スキーマを満たす応答を返す", async () => {
		const fetchMock = stubFetch(async () => Response.json({ value: 1, extra: "ignored" }));

		const result = await fetchValidated("api/test", SCHEMA, new AbortController().signal);

		expect(result).toEqual({ value: 1 });
		expect(fetchMock).toHaveBeenCalledWith(
			"api/test",
			expect.objectContaining({ cache: "no-store" }),
		);
	});

	it("成功以外のステータスは HTTP のステータスを添えて失敗にする", async () => {
		stubFetch(async () => Response.json({ error: "internal_error" }, { status: 500 }));

		const result = fetchValidated("api/test", SCHEMA, new AbortController().signal);

		await expect(result).rejects.toThrow(new DashboardApiError("HTTP 500"));
	});

	it("JSONでない応答は失敗にする", async () => {
		stubFetch(async () => new Response("<html>", { status: 200 }));

		const result = fetchValidated("api/test", SCHEMA, new AbortController().signal);

		await expect(result).rejects.toThrow(new DashboardApiError("Response is not JSON."));
	});

	it("スキーマに合わない応答は失敗にする", async () => {
		stubFetch(async () => Response.json({ value: "1" }));

		const result = fetchValidated("api/test", SCHEMA, new AbortController().signal);

		await expect(result).rejects.toThrow(new DashboardApiError("Invalid response."));
	});

	it("通信の例外はそのまま失敗にする", async () => {
		const failure = new TypeError("Failed to fetch");
		stubFetch(async () => {
			throw failure;
		});

		const result = fetchValidated("api/test", SCHEMA, new AbortController().signal);

		await expect(result).rejects.toBe(failure);
	});

	it("応答がなければ10秒で打ち切る", async () => {
		const timeout = new AbortController();
		const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
		stubFetch(waitForAbort);

		const result = fetchValidated("api/test", SCHEMA, new AbortController().signal);
		timeout.abort(new DOMException("timed out", "TimeoutError"));

		await expect(result).rejects.toThrow("timed out");
		expect(timeoutSpy).toHaveBeenCalledWith(10_000);
	});

	it("呼び出し元が取り消せば取得も取り消す", async () => {
		const caller = new AbortController();
		stubFetch(waitForAbort);

		const result = fetchValidated("api/test", SCHEMA, caller.signal);
		caller.abort(new DOMException("cancelled", "AbortError"));

		await expect(result).rejects.toThrow("cancelled");
	});
});

function stubFetch(implementation: (path: string, init: RequestInit) => Promise<Response>) {
	const fetchMock = vi.fn(implementation);
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

// 取り消されるまで応答しない fetch。
async function waitForAbort(_path: string, init: RequestInit): Promise<Response> {
	return await new Promise((_resolve, reject) => {
		init.signal?.addEventListener("abort", () => {
			const reason: unknown = init.signal?.reason;
			if (reason instanceof Error) {
				reject(reason);
			}
		});
	});
}
