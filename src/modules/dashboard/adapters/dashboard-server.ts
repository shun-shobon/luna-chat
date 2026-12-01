import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

import { hasErrorCode } from "../../../shared/error-code";
import { listenHono } from "../../../shared/hono-server";
import type { HonoServerHandle } from "../../../shared/hono-server";
import type { DashboardService } from "../application/dashboard-service";
import type { SnapshotResponse } from "../domain/snapshot-response";
import type { TokenUsagePort } from "../ports/token-usage-port";

const NO_STORE = { "cache-control": "no-store" };

// Vite はアセットのファイル名に内容のハッシュを付けるため、同じURLの中身は変わらない。
const IMMUTABLE_ASSET = "public, max-age=31536000, immutable";

class DashboardAssetsMissingError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "DashboardAssetsMissingError";
	}
}

// ページは起動時に1度だけ読む。ビルドされていなければ起動を失敗させ、気付かずに404を返し続けないようにする。
async function readIndexHtml(assetsDir: string): Promise<string> {
	const path = join(assetsDir, "index.html");

	try {
		return await readFile(path, "utf8");
	} catch (error: unknown) {
		if (hasErrorCode(error, "ENOENT")) {
			throw new DashboardAssetsMissingError(
				`Dashboard page is missing: ${path}. Run pnpm run build.`,
				{ cause: error },
			);
		}
		throw error;
	}
}

export async function startDashboardServer(
	input: Readonly<{
		dashboard: Pick<DashboardService, "snapshot">;
		usage: TokenUsagePort;
		// vite build の出力先（dist/dashboard）。
		assetsDir: string;
		hostname: string;
		port: number;
		onError(error: Error): void;
	}>,
): Promise<HonoServerHandle> {
	const indexHtml = await readIndexHtml(input.assetsDir);

	const app = new Hono();

	app.onError((error, context) => {
		input.onError(error);
		return context.json({ error: "internal_error" }, 500);
	});

	app.get("/", (context) => context.html(indexHtml, 200, NO_STORE));

	app.use(
		"/assets/*",
		serveStatic({
			root: input.assetsDir,
			onFound: (_path, context) => {
				context.header("cache-control", IMMUTABLE_ASSET);
			},
		}),
	);

	app.get("/api/snapshot", (context) => {
		// ページはこの応答を snapshotResponseSchema で検証して読むため、型がそのスキーマを満たすことをここで確かめる。
		const snapshot: SnapshotResponse = input.dashboard.snapshot();
		return context.json(snapshot, 200, NO_STORE);
	});

	app.get("/api/usage", async (context) => {
		return context.json(await input.usage.dailyUsage(), 200, NO_STORE);
	});

	return await listenHono(app, input);
}
