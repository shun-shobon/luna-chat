import type { JsonObject } from "../../../shared/json";

export interface ConversationWorkerBoardPort {
	recent(): readonly JsonObject[];
}
