import { z } from "zod";

import type { JsonObject } from "../../../shared/json";
import type { ConversationSession } from "../../conversation/domain/conversation-session";
import type { LunaEvent } from "../../event/domain/luna-event";
import { ASSIST_REQUESTED_EVENT_TYPE, HOME_ASSISTANT_EVENT_SOURCE } from "./home-assistant-event";

export const assistRequestSchema = z.strictObject({
	text: z.string().min(1),
	language: z.string(),
	conversation_id: z.string().min(1).max(128),
	device_id: z.string().min(1).nullable(),
	satellite_id: z.string().min(1).nullable(),
	device_name: z.string().nullable(),
	area_name: z.string().nullable(),
	user_name: z.string().nullable(),
});

export type AssistRequest = z.infer<typeof assistRequestSchema>;

// 発話を受け取った時点の、声で使う家の状態。
export type AssistHomeState = Readonly<{
	entity_id: string;
	state: string;
	attributes: JsonObject;
}>;

export function createAssistRequestedEvent(
	request: AssistRequest,
	home: readonly AssistHomeState[] | null,
	id: string,
	occurredAt: Date,
): LunaEvent {
	return {
		id,
		type: ASSIST_REQUESTED_EVENT_TYPE,
		source: HOME_ASSISTANT_EVENT_SOURCE,
		occurredAt: occurredAt.toISOString(),
		data: { ...request, home: home == null ? null : [...home] },
	};
}

const ASSIST_SESSION_KEY_PREFIX = "home_assistant:assist:";
const ASSIST_DEVICE_KEY_PREFIX = `${ASSIST_SESSION_KEY_PREFIX}device:`;

export function isAssistSession(session: ConversationSession): boolean {
	return session.key.startsWith(ASSIST_SESSION_KEY_PREFIX);
}

// 端末の会話でなければ undefined。
export function assistDeviceIdOf(session: Readonly<{ key: string }>): string | undefined {
	return session.key.startsWith(ASSIST_DEVICE_KEY_PREFIX)
		? session.key.slice(ASSIST_DEVICE_KEY_PREFIX.length)
		: undefined;
}

export function createAssistDeviceSession(
	device: Readonly<{ deviceId: string; deviceName: string | null; areaName: string | null }>,
): ConversationSession {
	return {
		key: `${ASSIST_DEVICE_KEY_PREFIX}${device.deviceId}`,
		source: HOME_ASSISTANT_EVENT_SOURCE,
		context: {
			device_id: device.deviceId,
			device_name: device.deviceName,
			area_name: device.areaName,
		},
	};
}

export function createAssistSession(request: AssistRequest): ConversationSession {
	if (request.device_id != null) {
		return createAssistDeviceSession({
			deviceId: request.device_id,
			deviceName: request.device_name,
			areaName: request.area_name,
		});
	}
	return {
		key: `${ASSIST_SESSION_KEY_PREFIX}conversation:${request.conversation_id}`,
		source: HOME_ASSISTANT_EVENT_SOURCE,
		context: { conversation_id: request.conversation_id },
	};
}
