import type { HomeAssistantRegistryPort } from "../ports/home-assistant-api-port";

const SATELLITE_PREFIX = "assist_satellite.";

export type AssistDevice = Readonly<{
	deviceId: string;
	deviceName: string | null;
	areaName: string | null;
	satelliteId: string;
}>;

export class AssistDevices {
	constructor(private readonly registry: Pick<HomeAssistantRegistryPort, "entityPlacements">) {}

	static isSatellite(entityId: string): boolean {
		return entityId.startsWith(SATELLITE_PREFIX);
	}

	async bySatellite(satelliteId: string): Promise<AssistDevice | undefined> {
		return (await this.#list()).find((device) => device.satelliteId === satelliteId);
	}

	async byId(deviceId: string): Promise<AssistDevice | undefined> {
		return (await this.#list()).find((device) => device.deviceId === deviceId);
	}

	async #list(): Promise<readonly AssistDevice[]> {
		const placements = await this.registry.entityPlacements();
		return [...placements].flatMap(([entityId, { deviceId, deviceName, areaName }]) =>
			AssistDevices.isSatellite(entityId) && deviceId != null
				? [{ deviceId, deviceName, areaName, satelliteId: entityId }]
				: [],
		);
	}
}
