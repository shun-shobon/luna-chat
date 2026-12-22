import { describe, expect, test } from "vitest";

import { createFakeAgy, createFakeUpstream } from "./testing";
import { fetchAntigravityUsage } from "./usage";

type SetupInput = Readonly<{
	scenario?: string[];
	status?: number;
	body?: unknown;
	timeoutMs?: number;
	path?: string;
}>;

// 同時に走るテストが互いの偽物を片付けないよう、後始末をテストごとに持つ。
// oxlint-disable-next-line eslint/no-empty-pattern -- vitest は fixture の第1引数に分割代入を求める。
const it = test.extend("setup", ({}, { onCleanup }) => {
	const cleanups: (() => Promise<void>)[] = [];
	onCleanup(async () => {
		await Promise.all(cleanups.map(async (cleanup) => await cleanup()));
	});
	return async (input: SetupInput) => {
		const fake = await createFakeAgy(input.scenario ?? ["quota"]);
		const upstream = await createFakeUpstream(
			(_, response) => {
				response.writeHead(500).end();
			},
			(request, response) => {
				const isQuota = request.path === "/v1internal:retrieveUserQuotaSummary";
				response
					.writeHead(isQuota ? (input.status ?? 200) : 200, { "content-type": "application/json" })
					.end(JSON.stringify(isQuota ? input.body : {}));
			},
		);
		cleanups.push(async () => {
			await upstream.close();
			await fake.cleanup();
		});
		const usage = async () =>
			await fetchAntigravityUsage({
				dataDir: fake.dataDir,
				upstream: upstream.url,
				env: input.path === undefined ? fake.env : { ...fake.env, PATH: input.path },
				timeoutMs: input.timeoutMs,
			});
		return { usage, upstream };
	};
});

describe.concurrent("fetchAntigravityUsage", () => {
	it("グループごとの使用枠を残量から使用率に直し、生成は送らない", async ({ setup }) => {
		const { usage, upstream } = await setup({
			body: {
				groups: [
					{
						displayName: "Gemini Models",
						buckets: [
							bucket({
								window: "weekly",
								remainingFraction: 0.88,
								resetTime: "2026-12-28T00:00:00Z",
							}),
							bucket({ window: "5h", remainingFraction: 0 }),
							bucket({ window: "daily", remainingFraction: 0.5, disabled: true }),
							bucket({ window: "daily" }),
						],
					},
					{ displayName: "説明だけのグループ" },
				],
			},
		});

		await expect(usage()).resolves.toEqual({
			status: "available",
			fetchedAt: expect.any(String),
			planType: null,
			limits: [
				{
					name: "Gemini Models",
					windows: [
						{ usedPercent: 100, windowMinutes: 300, resetsAt: null },
						{ usedPercent: 12, windowMinutes: 10_080, resetsAt: "2026-12-28T00:00:00.000Z" },
					],
				},
			],
		});
		expect(upstream.generations()).toEqual([]);
	});

	it.for([
		[
			"知らない長さの枠",
			{
				groups: [
					{ displayName: "g", buckets: [bucket({ window: "lunar", remainingFraction: 1 })] },
				],
			},
			"Unknown Antigravity quota window: lunar.",
		],
		["グループのない応答", {}, "Unexpected Antigravity quota summary"],
	])("%s は失敗にする", async ([_label, body, message], { setup }) => {
		const { usage } = await setup({ body });

		await expect(usage()).rejects.toThrow(message);
	});

	it("上流のエラーは状態と説明を添えて失敗にする", async ({ setup }) => {
		const { usage } = await setup({
			status: 403,
			body: { error: { message: "no access", status: "PERMISSION_DENIED" } },
		});

		await expect(usage()).rejects.toThrow(
			"Antigravity upstream HTTP 403 PERMISSION_DENIED: no access",
		);
	});

	it("agy が使用枠を問い合わせなければ時間切れで失敗する", async ({ setup }) => {
		const { usage } = await setup({ scenario: [], timeoutMs: 300 });

		await expect(usage()).rejects.toThrow("timed out after 300 ms");
	});

	it("未ログインなら取得できないと返す", async ({ setup }) => {
		const { usage } = await setup({ scenario: ["logged-out"] });

		await expect(usage()).resolves.toEqual({ status: "unavailable", reason: "logged_out" });
	});

	it("agy が無ければ取得できないと返す", async ({ setup }) => {
		const { usage } = await setup({ path: "/nonexistent" });

		await expect(usage()).resolves.toEqual({ status: "unavailable", reason: "not_installed" });
	});
});

function bucket(value: {
	window?: string;
	remainingFraction?: number;
	resetTime?: string;
	disabled?: boolean;
}) {
	return { bucketId: "id", displayName: "name", ...value };
}
