import { QueryClient } from "@tanstack/react-query";

export function createDashboardQueryClient(): QueryClient {
	return new QueryClient({
		defaultOptions: {
			queries: {
				// 一定間隔で取得し直すので、失敗はすぐに表示して次の取得を待つ。
				retry: false,
			},
		},
	});
}
