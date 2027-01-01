import { describe, expect, it } from "vitest";

import type { HomeAssistantState } from "../domain/state-change";
import type { HomeAssistantServiceDomain } from "../ports/home-assistant-api-port";
import { AssistHome } from "./assist-home";

const home = new AssistHome({
	rest: {
		listStates: async () => [
			state("climate.living", "cool", {
				friendly_name: "エアコン",
				hvac_modes: ["off", "cool"],
			}),
			state("sensor.temperature", "24.5", {}),
			state("lock.front", "locked", { friendly_name: "玄関" }),
		],
		listServices: async (): Promise<readonly HomeAssistantServiceDomain[]> => [
			{
				domain: "climate",
				services: {
					set_temperature: { fields: { temperature: "温度", hvac_mode: null } },
					turn_off: { fields: {} },
				},
			},
			{ domain: "lock", services: { unlock: { fields: {} } } },
		],
	},
	registry: {
		entityPlacements: async () =>
			new Map([
				[
					"climate.living",
					{ areaId: "living", areaName: "リビング", deviceId: "d1", deviceName: "AC" },
				],
			]),
		exposedEntityIds: async () =>
			new Set(["climate.living", "sensor.temperature", "light.removed"]),
	},
});

describe("AssistHome", () => {
	it("公開したエンティティの名前とエリア、そのドメインの操作だけを一覧にする", async () => {
		await expect(home.describe()).resolves.toBe(`# Home

## Devices and sensors (entity_id | name | area)

climate.living | エアコン | リビング
sensor.temperature |  | 

## Actions by domain (service(data keys))

climate: set_temperature(temperature, hvac_mode), turn_off()`);
	});

	it("公開したエンティティの今の状態を属性つきで返す", async () => {
		await expect(home.states()).resolves.toEqual([
			{
				entity_id: "climate.living",
				state: "cool",
				attributes: { friendly_name: "エアコン", hvac_modes: ["off", "cool"] },
			},
			{ entity_id: "sensor.temperature", state: "24.5", attributes: {} },
		]);
	});
});

function state(
	entityId: string,
	value: string,
	attributes: Readonly<Record<string, unknown>>,
): HomeAssistantState {
	return { entityId, state: value, attributes, lastChanged: "", lastUpdated: "" };
}
