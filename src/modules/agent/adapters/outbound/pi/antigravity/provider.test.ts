import { createModels } from "@earendil-works/pi-ai/models";
import { afterEach, describe, expect, it } from "vitest";

import { antigravityProvider } from "./provider";
import { createFakeAgy } from "./testing";
import type { FakeAgy } from "./testing";

const fakes: FakeAgy[] = [];
const original = { ...process.env };

afterEach(async () => {
	for (const key of ["PATH", "FAKE_AGY_RECORD", "FAKE_AGY_SCENARIO", "AGY_LLM_GATEWAY_URL"]) {
		const value = original[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	await Promise.all(fakes.splice(0).map(async (fake) => await fake.cleanup()));
});

async function check(scenario: string[], path?: string) {
	const fake = await createFakeAgy(scenario);
	fakes.push(fake);
	Object.assign(process.env, fake.env);
	if (path !== undefined) process.env["PATH"] = path;
	const result = await antigravityProvider({ dataDir: fake.dataDir }).auth.apiKey?.check?.({
		ctx: { env: () => Promise.resolve(undefined), fileExists: () => Promise.resolve(false) },
		signal: new AbortController().signal,
	});
	return { result, fake };
}

describe("antigravityProvider", () => {
	it("Antigravity のモデルを antigravity として載せる", () => {
		const models = createModels();
		models.setProvider(antigravityProvider({ dataDir: "/luna-home/antigravity" }));

		expect(models.getModel("antigravity", "gemini-4-hydrogen")?.api).toBe("antigravity-cloud-code");
		expect(models.getModel("antigravity", "gemini-4-neon")?.api).toBe("antigravity-cloud-code");
	});

	it("専用の gemini-dir でログイン済みなら設定済みと報告し、生成は送らない", async () => {
		const { result, fake } = await check([]);

		expect(result).toEqual({ type: "oauth", source: "Antigravity CLI" });
		const [launch] = await fake.readRecord("launches.jsonl");
		expect(launch).toMatchObject({ args: expect.arrayContaining(["--gemini-dir", fake.dataDir]) });
		expect(await fake.readRecord("cli-responses.jsonl")).toEqual([
			expect.objectContaining({ method: "loadCodeAssist" }),
		]);
	});

	it("未ログインなら設定されていないと報告する", async () => {
		const { result } = await check(["logged-out"]);

		expect(result).toBeUndefined();
	});

	it("生成の経路を変える設定があれば、agy を起動せずに確認を失敗にする", async () => {
		const fake = await createFakeAgy([]);
		fakes.push(fake);
		Object.assign(process.env, fake.env, { AGY_LLM_GATEWAY_URL: "http://127.0.0.1:9" });

		await expect(
			antigravityProvider({ dataDir: fake.dataDir }).auth.apiKey?.check?.({
				ctx: { env: () => Promise.resolve(undefined), fileExists: () => Promise.resolve(false) },
				signal: new AbortController().signal,
			}),
		).rejects.toThrow(
			"refuses settings that send generation around luna's relay: AGY_LLM_GATEWAY_URL",
		);
		expect(await fake.readRecord("launches.jsonl")).toEqual([]);
	});

	it("agy が無ければ設定されていないと報告する", async () => {
		const { result } = await check([], "/nonexistent");

		expect(result).toBeUndefined();
	});
});
