import { describe, expect, test } from "vitest";

import { AUTH_STATUS_OK, createFakeClaude } from "./testing";
import type { FakeClaude } from "./testing";
import { fetchClaudeCodeUsage } from "./usage";

// 同時に走るテストが互いの偽物を片付けないよう、後始末をテストごとに持つ。
// oxlint-disable-next-line eslint/no-empty-pattern -- vitest は fixture の第1引数に分割代入を求める。
const it = test.extend("usageWith", ({}, { onCleanup }) => {
	const fakes: FakeClaude[] = [];
	onCleanup(async () => {
		await Promise.all(fakes.map(async (fake) => await fake.cleanup()));
	});
	return async (body: string, timeoutMs?: number) => {
		const fake = await createFakeClaude(body);
		fakes.push(fake);
		return async () =>
			await fetchClaudeCodeUsage({
				configDir: "/luna-home/claude-code",
				signal: new AbortController().signal,
				env: fake.env,
				timeoutMs,
			});
	};
});

describe.concurrent("fetchClaudeCodeUsage", () => {
	it("プラン全体とモデルごとの使用枠を返す", async ({ usageWith }) => {
		const usage = await usageWith(
			respond({
				subscription_type: "max",
				rate_limits_available: true,
				rate_limits: {
					five_hour: { utilization: 12.5, resets_at: "2026-12-23T05:00:00.123456+00:00" },
					seven_day: { utilization: 40, resets_at: null },
					model_scoped: [
						{ display_name: "Fable", utilization: 80, resets_at: "2026-12-28T00:00:00Z" },
						{ display_name: "Opus", utilization: null, resets_at: null },
					],
				},
			}),
		);

		await expect(usage()).resolves.toEqual({
			status: "available",
			fetchedAt: expect.any(String),
			planType: "max",
			limits: [
				{
					name: null,
					windows: [
						{ usedPercent: 12.5, windowMinutes: 300, resetsAt: "2026-12-23T05:00:00.123Z" },
						{ usedPercent: 40, windowMinutes: 10_080, resetsAt: null },
					],
				},
				{
					name: "Fable",
					windows: [
						{ usedPercent: 80, windowMinutes: 10_080, resetsAt: "2026-12-28T00:00:00.000Z" },
					],
				},
				{ name: "Opus", windows: [] },
			],
		});
	});

	it("プランの枠がないアカウントなら取得できないと返す", async ({ usageWith }) => {
		const usage = await usageWith(
			respond({ subscription_type: null, rate_limits_available: false, rate_limits: null }),
		);

		await expect(usage()).resolves.toEqual({ status: "unavailable", reason: "no_plan_limits" });
	});

	it("未ログインなら問い合わせずに取得できないと返す", async ({ usageWith }) => {
		const usage = await usageWith("console.log(JSON.stringify({loggedIn: false}));");

		await expect(usage()).resolves.toEqual({ status: "unavailable", reason: "logged_out" });
	});

	it("claude が無ければ取得できないと返す", async () => {
		await expect(
			fetchClaudeCodeUsage({
				configDir: "/luna-home/claude-code",
				signal: new AbortController().signal,
				env: { PATH: "/nonexistent" },
			}),
		).resolves.toEqual({ status: "unavailable", reason: "not_installed" });
	});

	it.for([
		[
			"枠を読み込めなかった応答",
			respond({ subscription_type: "max", rate_limits_available: true, rate_limits: null }),
			"Claude Code could not load the plan limits.",
		],
		["形の違う応答", respond({}), "Unexpected Claude Code usage response"],
		[
			"エラーの応答",
			`${AUTH_STATUS_OK}console.log(JSON.stringify({type: "control_response", response: {subtype: "error", request_id: "luna-usage", error: "unsupported"}}));`,
			"Claude Code could not read usage: unsupported",
		],
		["応答のない終了", AUTH_STATUS_OK, "Claude Code exited without reporting usage."],
	] as const)("%s は失敗にする", async ([_label, body, message], { usageWith }) => {
		const usage = await usageWith(body);

		await expect(usage()).rejects.toThrow(message);
	});

	it("応答がなければ時間切れで止める", async ({ usageWith }) => {
		const usage = await usageWith(`${AUTH_STATUS_OK}setInterval(() => {}, 1000);`, 300);

		await expect(usage()).rejects.toMatchObject({ name: "TimeoutError" });
	});
});

// 使用枠の問い合わせだけに答える偽物。関係のない行を先に混ぜる。
function respond(response: unknown): string {
	return `import readline from "node:readline";
${AUTH_STATUS_OK}
if (process.env.CLAUDE_CONFIG_DIR !== "/luna-home/claude-code") throw new Error("wrong config dir");
console.log("not json");
console.log(JSON.stringify({type: "system", subtype: "init"}));
for await (const line of readline.createInterface({input: process.stdin})) {
  const frame = JSON.parse(line);
  if (frame.type !== "control_request" || frame.request.subtype !== "get_usage") throw new Error("unexpected frame");
  console.log(JSON.stringify({type: "control_response", response: {subtype: "success", request_id: frame.request_id, response: ${JSON.stringify(response)}}}));
}
`;
}
