import type { TriggerEvent, TriggerEventType } from "../../trigger/domain/trigger-event";
import { HOME_ASSISTANT_EVENT_SOURCE } from "./home-assistant-event";

const STATE_CHANGED_EVENT_TYPE = "home_assistant.state_changed.v1";

export const STATE_CHANGED_TRIGGER_EVENT: TriggerEventType = {
	type: STATE_CHANGED_EVENT_TYPE,
	fields: ["entity_id", "friendly_name", "old_state", "new_state", "unit", "device_class"],
};

export type HomeAssistantState = Readonly<{
	entityId: string;
	state: string;
	attributes: Readonly<Record<string, unknown>>;
	lastChanged: string;
	lastUpdated: string;
}>;

export type StateChange = Readonly<{
	entityId: string;
	oldState: HomeAssistantState | null;
	newState: HomeAssistantState | null;
}>;

// エンティティの追加・削除と、属性だけの変化はイベントにしない。
export function createStateChangedEvent(change: StateChange, id: string): TriggerEvent | undefined {
	const { entityId, oldState, newState } = change;
	if (oldState == null || newState == null || oldState.state === newState.state) return undefined;
	const fields = {
		entity_id: entityId,
		friendly_name: friendlyNameOf(newState),
		old_state: oldState.state,
		new_state: newState.state,
		unit: stringAttribute(newState.attributes, "unit_of_measurement"),
		device_class: stringAttribute(newState.attributes, "device_class"),
	};
	return {
		event: {
			id,
			type: STATE_CHANGED_EVENT_TYPE,
			source: HOME_ASSISTANT_EVENT_SOURCE,
			subject: entityId,
			occurredAt: newState.lastChanged,
			data: fields,
		},
		fields,
	};
}

export function friendlyNameOf(state: HomeAssistantState): string | null {
	return stringAttribute(state.attributes, "friendly_name");
}

function stringAttribute(
	attributes: Readonly<Record<string, unknown>>,
	name: string,
): string | null {
	const value = attributes[name];
	return typeof value === "string" ? value : null;
}
