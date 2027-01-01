import { z } from "zod";

import type {
	HomeAssistantRegistryEntry,
	HomeAssistantRegistryPort,
} from "../ports/home-assistant-api-port";
import { HomeAssistantConnectionError } from "./home-assistant-connection";

// エリアやデバイスの付け替えは稀で、一覧のたびに3種類の登録情報を引き直すほどではない。
const CACHE_TTL_MS = 300_000;

const areasSchema = z.array(z.looseObject({ area_id: z.string(), name: z.string() }));
const devicesSchema = z.array(
	z.looseObject({
		id: z.string(),
		area_id: z.string().nullable(),
		name: z.string().nullable(),
		name_by_user: z.string().nullable(),
	}),
);
const entitiesSchema = z.array(
	z.looseObject({
		entity_id: z.string(),
		area_id: z.string().nullable(),
		device_id: z.string().nullable(),
	}),
);

// 管理者のトークンでなければHAが断る。
const exposedEntitiesSchema = z.looseObject({
	exposed_entities: z.record(z.string(), z.record(z.string(), z.boolean())),
});
const ASSIST_ID = "conversation";

type Requester = Readonly<{
	request(message: Readonly<Record<string, unknown>>): Promise<unknown>;
}>;

type Cached<T> = Readonly<{ expiresAt: number; value: T }>;

export class HomeAssistantRegistry implements HomeAssistantRegistryPort {
	#placements: Cached<ReadonlyMap<string, HomeAssistantRegistryEntry>> | undefined;
	#exposed: Cached<ReadonlySet<string>> | undefined;

	constructor(
		private readonly dependencies: Readonly<{ connection: Requester; now: () => Date }>,
	) {}

	async entityPlacements(): Promise<ReadonlyMap<string, HomeAssistantRegistryEntry>> {
		const now = this.dependencies.now().getTime();
		if (this.#placements !== undefined && this.#placements.expiresAt > now) {
			return this.#placements.value;
		}

		const [areas, devices, entities] = await Promise.all([
			this.#request("config/area_registry/list", areasSchema),
			this.#request("config/device_registry/list", devicesSchema),
			this.#request("config/entity_registry/list", entitiesSchema),
		]);
		const areaNames = new Map(areas.map((area) => [area.area_id, area.name]));
		const devicesById = new Map(devices.map((device) => [device.id, device]));
		const placements = new Map<string, HomeAssistantRegistryEntry>();
		for (const entity of entities) {
			const device = entity.device_id == null ? undefined : devicesById.get(entity.device_id);
			const areaId = entity.area_id ?? device?.area_id ?? null;
			placements.set(entity.entity_id, {
				areaId,
				areaName: areaId == null ? null : (areaNames.get(areaId) ?? null),
				deviceId: entity.device_id,
				deviceName: device === undefined ? null : (device.name_by_user ?? device.name),
			});
		}
		this.#placements = { expiresAt: now + CACHE_TTL_MS, value: placements };
		return placements;
	}

	async exposedEntityIds(): Promise<ReadonlySet<string>> {
		const now = this.dependencies.now().getTime();
		if (this.#exposed !== undefined && this.#exposed.expiresAt > now) return this.#exposed.value;

		const { exposed_entities: entities } = await this.#request(
			"homeassistant/expose_entity/list",
			exposedEntitiesSchema,
		);
		const value = new Set(
			Object.entries(entities).flatMap(([entityId, assistants]) =>
				(assistants[ASSIST_ID] ?? false) ? [entityId] : [],
			),
		);
		this.#exposed = { expiresAt: now + CACHE_TTL_MS, value };
		return value;
	}

	async #request<T>(type: string, schema: z.ZodType<T>): Promise<T> {
		const result = schema.safeParse(await this.dependencies.connection.request({ type }));
		if (!result.success) {
			throw new HomeAssistantConnectionError(
				`Home Assistant returned an unexpected ${type} result: ${z.prettifyError(result.error)}`,
			);
		}
		return result.data;
	}
}
