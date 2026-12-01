import { useQuery } from "@tanstack/react-query";

import { dailyUsageSchema } from "../../domain/token-usage";
import { fetchValidated } from "./fetch-validated";

// サーバーは集計結果を60秒使い回すため、それより短い間隔で取得しても値は変わらない。
const USAGE_INTERVAL_MS = 60_000;

export function useDailyUsage() {
	return useQuery({
		queryKey: ["usage"],
		queryFn: async ({ signal }) => await fetchValidated("api/usage", dailyUsageSchema, signal),
		refetchInterval: USAGE_INTERVAL_MS,
	});
}
