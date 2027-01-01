import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HonoServerHandle } from "../../../shared/hono-server";
import type { DashboardSnapshot } from "../application/dashboard-service";
import type { UsageDay } from "../domain/token-usage";
import { startDashboardServer } from "./dashboard-server";

const INDEX_HTML = '<!doctype html><script type="module" src="/assets/index-abc123.js"></script>';
const SCRIPT = "console.log('dashboard');";

describe("startDashboardServer", () => {
	const servers: HonoServerHandle[] = [];
	let assetsDir: string;

	beforeEach(async () => {
		assetsDir = await mkdtemp(join(tmpdir(), "dashboard-assets-"));
		await mkdir(join(assetsDir, "assets"));
		await writeFile(join(assetsDir, "index.html"), INDEX_HTML);
		await writeFile(join(assetsDir, "assets", "index-abc123.js"), SCRIPT);
	});

	afterEach(async () => {
		await Promise.all(servers.splice(0).map(async (server) => await server.close()));
		await rm(assetsDir, { recursive: true, force: true });
	});

	async function start(sources: Partial<Sources> = {}) {
		const onError = vi.fn();
		const server = await startDashboardServer({
			dashboard: { snapshot: sources.snapshot ?? (() => SNAPSHOT) },
			usage: { dailyUsage: sources.dailyUsage ?? (async () => USAGE_DAYS) },
			assetsDir,
			hostname: "127.0.0.1",
			port: 0,
			onError,
		});
		servers.push(server);

		return { onError, url: `http://127.0.0.1:${String(server.port)}` };
	}

	it("ページをキャッシュさせずに返す", async () => {
		const { url } = await start();

		const response = await fetch(url);

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.text()).toBe(INDEX_HTML);
	});

	it("アセットは内容が変わらないものとして長くキャッシュさせる", async () => {
		const { url } = await start();

		const response = await fetch(`${url}/assets/index-abc123.js`);

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("javascript");
		expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
		expect(await response.text()).toBe(SCRIPT);
	});

	it.each(["/assets/missing.js", "/assets/%2e%2e/index.html", "/index.html", "/events"])(
		"%s は404にする",
		async (path) => {
			const { url } = await start();

			const response = await fetch(`${url}${path}`);

			expect(response.status).toBe(404);
		},
	);

	it("取得のたびに最新のスナップショットをキャッシュさせずに返す", async () => {
		let generatedAt = "2026-10-20T00:00:00.000Z";
		const { url } = await start({ snapshot: () => ({ ...SNAPSHOT, generatedAt }) });

		const first = await fetch(`${url}/api/snapshot`);
		generatedAt = "2026-10-20T00:00:03.000Z";
		const second = await fetch(`${url}/api/snapshot`);

		expect(first.headers.get("cache-control")).toBe("no-store");
		expect(await first.json()).toEqual(SNAPSHOT);
		expect(await second.json()).toEqual({ ...SNAPSHOT, generatedAt });
	});

	it("日別の使用量をキャッシュさせずに返す", async () => {
		const { url } = await start();

		const response = await fetch(`${url}/api/usage`);

		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual(USAGE_DAYS);
	});

	it("スナップショット取得の例外は500にして記録する", async () => {
		const failure = new Error("snapshot failed");
		const { onError, url } = await start({
			snapshot: () => {
				throw failure;
			},
		});

		const response = await fetch(`${url}/api/snapshot`);

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({ error: "internal_error" });
		expect(onError).toHaveBeenCalledWith(failure);
	});

	it("使用量の集計の例外は500にして記録する", async () => {
		const failure = new Error("usage failed");
		const { onError, url } = await start({
			dailyUsage: async () => {
				throw failure;
			},
		});

		const response = await fetch(`${url}/api/usage`);

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({ error: "internal_error" });
		expect(onError).toHaveBeenCalledWith(failure);
	});

	it("ページがビルドされていなければ起動を失敗させる", async () => {
		await rm(join(assetsDir, "index.html"));

		await expect(start()).rejects.toThrow(
			`Dashboard page is missing: ${join(assetsDir, "index.html")}. Run pnpm run build.`,
		);
	});
});

type Sources = Readonly<{
	snapshot: () => DashboardSnapshot;
	dailyUsage: () => Promise<readonly UsageDay[]>;
}>;

const SNAPSHOT: DashboardSnapshot = {
	activity: [],
	agent: { auth: "ready", lastFailure: null, sessions: [], subagents: [], usage: [] },
	automation: {
		heartbeat: { enabled: true, nextFireAt: "2026-10-20T00:10:00.000Z" },
		memoryMaintenance: { cron: "0 4 * * *", enabled: true, nextFireAt: null },
		schedule: [],
	},
	conversationNames: {},
	conversations: [],
	events: [],
	generatedAt: "2026-10-20T00:00:00.000Z",
	homeAssistant: null,
	startedAt: "2026-10-19T23:00:00.000Z",
	sources: { loadedAt: null, error: null, sources: [] },
	triggers: { loadedAt: null, error: null, triggers: [] },
	workers: { running: 0, workers: [] },
	skills: { skills: [], problems: [] },
	workspace: {
		disk: { totalBytes: 100, freeBytes: 40 },
		trash: [{ date: "2026-11-14", deleteOn: "2026-11-28", entries: ["old"] }],
	},
};

const USAGE_DAYS: readonly UsageDay[] = [
	{
		date: "2026-11-30",
		groups: [
			{ model: "p/m", kind: "conversation", input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
		],
	},
];
