import { describe, expect, it } from "vitest";

import { createStateChangedEvent } from "./state-change";
import type { HomeAssistantState } from "./state-change";

describe("createStateChangedEvent", () => {
	it("stateが変わったら、変化の内容をイベントと条件の項目にする", () => {
		const changed = createStateChangedEvent(
			{
				entityId: "sensor.living_temperature",
				oldState: state("21.5"),
				newState: state("23", {
					friendly_name: "リビングの温度",
					unit_of_measurement: "°C",
					device_class: "temperature",
				}),
			},
			"event-1",
		);

		const fields = {
			entity_id: "sensor.living_temperature",
			friendly_name: "リビングの温度",
			old_state: "21.5",
			new_state: "23",
			unit: "°C",
			device_class: "temperature",
		};
		expect(changed).toEqual({
			event: {
				id: "event-1",
				type: "home_assistant.state_changed.v1",
				source: "home_assistant",
				subject: "sensor.living_temperature",
				occurredAt: "2026-11-14T09:59:00.000Z",
				data: fields,
			},
			fields,
		});
	});

	it("文字列でない属性やない属性はnullにする", () => {
		const changed = createStateChangedEvent(
			{ entityId: "sensor.x", oldState: state("1"), newState: state("2", { friendly_name: 3 }) },
			"event-2",
		);

		expect(changed?.fields).toMatchObject({ friendly_name: null, unit: null, device_class: null });
	});

	it.each([
		["変化前がない", null, state("on")],
		["変化後がない", state("on"), null],
		["stateが同じ（属性だけの変化）", state("on"), state("on", { brightness: 1 })],
	])("%s変化はイベントにしない", (_label, oldState, newState) => {
		expect(
			createStateChangedEvent({ entityId: "light.x", oldState, newState }, "event-3"),
		).toBeUndefined();
	});
});

function state(value: string, attributes: Record<string, unknown> = {}): HomeAssistantState {
	return {
		entityId: "sensor.x",
		state: value,
		attributes,
		lastChanged: "2026-11-14T09:59:00.000Z",
		lastUpdated: "2026-11-14T09:59:30.000Z",
	};
}
