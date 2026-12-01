import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 開発サーバーは /api を起動中のLunaのダッシュボードへ中継する。既定のポートは docs/SPEC.md の LUNA_DASHBOARD_PORT に合わせる。
const dashboardPort = process.env["LUNA_DASHBOARD_PORT"] ?? "3001";

// ダッシュボードのフロントエンドを dist/dashboard に出力する。サーバーは tsdown で別にビルドし、この出力を配信する。
export default defineConfig({
	root: "src/modules/dashboard/web",
	plugins: [react()],
	build: {
		outDir: resolve(import.meta.dirname, "dist/dashboard"),
		emptyOutDir: true,
	},
	server: {
		proxy: {
			"/api": `http://127.0.0.1:${dashboardPort}`,
		},
	},
});
