import type { SessionAddress, SessionParty } from "../../messaging/domain/session-address";
import type { SessionStopped } from "../../messaging/domain/session-event";

export interface WorkerStopNotifierPort {
	notifyStopped(to: SessionAddress, worker: SessionParty, stopped: SessionStopped): Promise<void>;
}
