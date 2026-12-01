import { useQuery } from "@tanstack/react-query";

import { snapshotResponseSchema } from "../../domain/snapshot-response";
import { fetchValidated } from "./fetch-validated";

const SNAPSHOT_INTERVAL_MS = 3000;

export function useSnapshot() {
	return useQuery({
		queryKey: ["snapshot"],
		queryFn: async ({ signal }) =>
			await fetchValidated("api/snapshot", snapshotResponseSchema, signal),
		refetchInterval: SNAPSHOT_INTERVAL_MS,
	});
}
