import type { LunaEvent } from "../../event/domain/luna-event";
import type { SessionAddress, SessionParty } from "./session-address";

const SESSION_EVENT_SOURCE = "luna/session";
const SESSION_MESSAGE_EVENT_TYPE = "luna.session.message.v1";
const SESSION_STOPPED_EVENT_TYPE = "luna.session.stopped.v1";

type WorkerStopReason = "finished" | "run_failed" | "interrupted" | "stopped";

export type SessionStopped = Readonly<{
	worker: SessionAddress;
	workerTitle: string;
	reason: WorkerStopReason;
	detail: string | null;
	lastText: string | null;
	messages: readonly string[];
}>;

export function createSessionMessageEvent(
	input: Readonly<{
		id: string;
		from: SessionParty;
		workerTitle: string | null;
		text: string;
		occurredAt: string;
	}>,
): LunaEvent {
	return {
		id: input.id,
		type: SESSION_MESSAGE_EVENT_TYPE,
		source: SESSION_EVENT_SOURCE,
		subject: input.from.label,
		occurredAt: input.occurredAt,
		data: { from: input.from.address, workerTitle: input.workerTitle, text: input.text },
	};
}

export function createSessionStoppedEvent(
	input: Readonly<{ id: string; from: SessionParty; stopped: SessionStopped; occurredAt: string }>,
): LunaEvent {
	return {
		id: input.id,
		type: SESSION_STOPPED_EVENT_TYPE,
		source: SESSION_EVENT_SOURCE,
		subject: input.from.label,
		occurredAt: input.occurredAt,
		data: { ...input.stopped, messages: [...input.stopped.messages] },
	};
}
