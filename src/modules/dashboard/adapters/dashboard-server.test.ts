import { afterEach, describe, expect, it, vi } from "vitest";

import type { HonoServerHandle } from "../../../shared/hono-server";
import type { DashboardSnapshot } from "../application/dashboard-service";
import type { UsageDay } from "../domain/token-usage";
import { startDashboardServer } from "./dashboard-server";

const servers: HonoServerHandle[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map(async (server) => await server.close()));
});

describe("dashboard server", () => {
	it("ページをキャッシュさせずに返す", async () => {
		const { url } = await start(() => snapshot);

		const response = await fetch(url);

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.text()).toContain("api/snapshot");
	});

	it("取得のたびに最新のスナップショットをJSONで返す", async () => {
		let generatedAt = "2026-10-20T00:00:00.000Z";
		const { url } = await start(() => ({ ...snapshot, generatedAt }));

		const first = await fetch(`${url}/api/snapshot`);
		generatedAt = "2026-10-20T00:00:03.000Z";
		const second = await fetch(`${url}/api/snapshot`);

		expect(first.headers.get("cache-control")).toBe("no-store");
		expect(await first.json()).toEqual(snapshot);
		expect(await second.json()).toEqual({ ...snapshot, generatedAt });
	});

	it("日別の使用量をキャッシュさせずにJSONで返す", async () => {
		const { url } = await start(
			() => snapshot,
			async () => usageDays,
		);

		const response = await fetch(`${url}/api/usage`);

		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual(usageDays);
	});

	it("使用量の集計の例外は500にして記録する", async () => {
		const failure = new Error("usage failed");
		const { onError, url } = await start(
			() => snapshot,
			async () => {
				throw failure;
			},
		);

		const response = await fetch(`${url}/api/usage`);

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({ error: "internal_error" });
		expect(onError).toHaveBeenCalledWith(failure);
	});

	it("スナップショット取得の例外は500にして記録し、未知のパスは404にする", async () => {
		const failure = new Error("snapshot failed");
		const { onError, url } = await start(() => {
			throw failure;
		});

		const failed = await fetch(`${url}/api/snapshot`);
		const missing = await fetch(`${url}/events`);

		expect(failed.status).toBe(500);
		expect(await failed.json()).toEqual({ error: "internal_error" });
		expect(onError).toHaveBeenCalledWith(failure);
		expect(missing.status).toBe(404);
	});
});

const snapshot: DashboardSnapshot = {
	activity: [],
	agent: { auth: "ready", lastFailure: null, sessions: [], usage: null },
	automation: {
		heartbeat: { enabled: true, nextFireAt: "2026-10-20T00:10:00.000Z" },
		memoryMaintenance: { cron: "0 4 * * *", enabled: true, nextFireAt: null },
		schedule: [],
	},
	conversations: [],
	events: [],
	generatedAt: "2026-10-20T00:00:00.000Z",
	homeAssistant: null,
	minecraft: null,
	startedAt: "2026-10-19T23:00:00.000Z",
	tasks: { maxConcurrent: 2, running: 0, tasks: [] },
	workspace: {
		disk: { totalBytes: 100, freeBytes: 40 },
		trash: [{ date: "2026-11-14", deleteOn: "2026-11-28", entries: ["old"] }],
	},
};

const usageDays: readonly UsageDay[] = [
	{
		date: "2026-11-30",
		groups: [
			{ model: "p/m", kind: "conversation", input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
		],
	},
];

async function start(
	read: () => DashboardSnapshot,
	dailyUsage: () => Promise<readonly UsageDay[]> = async () => [],
) {
	const onError = vi.fn();
	const server = await startDashboardServer({
		dashboard: { snapshot: read },
		usage: { dailyUsage },
		hostname: "127.0.0.1",
		port: 0,
		onError,
	});
	servers.push(server);
	return { onError, url: `http://127.0.0.1:${String(server.port)}` };
}
