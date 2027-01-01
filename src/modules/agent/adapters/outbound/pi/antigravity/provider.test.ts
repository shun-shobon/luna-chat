import { createModels } from "@earendil-works/pi-ai/models";
import { afterEach, describe, expect, it } from "vitest";

import { antigravityProvider } from "./provider";
import { createFakeAgy, createFakeUpstream } from "./testing";

const cleanups: (() => Promise<void>)[] = [];
const original = { ...process.env };

afterEach(async () => {
	for (const key of ["PATH", "FAKE_AGY_RECORD", "FAKE_AGY_SCENARIO", "AGY_LLM_GATEWAY_URL"]) {
		const value = original[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	await Promise.all(cleanups.splice(0).map(async (cleanup) => await cleanup()));
});

async function setup(scenario: string[]) {
	const fake = await createFakeAgy(scenario);
	const upstream = await createFakeUpstream((_, response) => {
		response.writeHead(500).end();
	});
	cleanups.push(async () => {
		await upstream.close();
		await fake.cleanup();
	});
	Object.assign(process.env, fake.env);
	const { provider } = antigravityProvider({ dataDir: fake.dataDir, upstream: upstream.url });
	return { fake, upstream, provider };
}

async function check(scenario: string[], path?: string) {
	const { fake, upstream, provider } = await setup(scenario);
	if (path !== undefined) process.env["PATH"] = path;
	const result = await provider.auth.apiKey?.check?.({
		ctx: { env: () => Promise.resolve(undefined), fileExists: () => Promise.resolve(false) },
		signal: new AbortController().signal,
	});
	return { result, fake, upstream };
}

describe("antigravityProvider", () => {
	it("Antigravity のモデルを antigravity として載せる", () => {
		const models = createModels();
		models.setProvider(
			antigravityProvider({ dataDir: "/luna-home/antigravity", upstream: "http://127.0.0.1:9" })
				.provider,
		);

		expect(models.getModel("antigravity", "gemini-4-hydrogen")?.api).toBe("antigravity-cloud-code");
		expect(models.getModel("antigravity", "gemini-4-neon")?.api).toBe("antigravity-cloud-code");
	});

	it("専用の gemini-dir でログイン済みなら設定済みと報告し、生成は送らない", async () => {
		const { result, fake, upstream } = await check([]);

		expect(result).toEqual({ type: "oauth", source: "Antigravity CLI" });
		const [launch] = await fake.readRecord("launches.jsonl");
		expect(launch).toMatchObject({ args: expect.arrayContaining(["--gemini-dir", fake.dataDir]) });
		expect(await fake.readRecord("cli-responses.jsonl")).toEqual([
			expect.objectContaining({ method: "loadCodeAssist" }),
		]);
		expect(upstream.requests.map((request) => request.path)).toEqual([
			"/v1internal:loadCodeAssist",
		]);
	});

	it("未ログインなら設定されていないと報告する", async () => {
		const { result } = await check(["logged-out"]);

		expect(result).toBeUndefined();
	});

	it("生成の経路を変える設定があれば、agy を起動せずに確認を失敗にする", async () => {
		const { fake, provider } = await setup([]);
		process.env["AGY_LLM_GATEWAY_URL"] = "http://127.0.0.1:9";

		await expect(
			provider.auth.apiKey?.check?.({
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
