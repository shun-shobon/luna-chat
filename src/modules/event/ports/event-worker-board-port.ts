import type { JsonObject } from "../../../shared/json";

export interface EventWorkerBoardPort {
	recent(): readonly JsonObject[];
}
