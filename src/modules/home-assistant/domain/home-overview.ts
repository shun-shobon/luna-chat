import type { EntityPlacement } from "./entity-listing";
import { friendlyNameOf } from "./state-change";
import type { HomeAssistantState } from "./state-change";

type ServiceDomain = Readonly<{
	domain: string;
	services: Readonly<Record<string, Readonly<{ fields: Readonly<Record<string, unknown>> }>>>;
}>;

// 今の状態は発話ごとに渡すため、ここには変わりにくいものだけを書く。
export function formatHome(
	states: readonly HomeAssistantState[],
	placements: ReadonlyMap<string, EntityPlacement>,
	services: readonly ServiceDomain[],
): string {
	const entities = states.map((state) =>
		[
			state.entityId,
			friendlyNameOf(state) ?? "",
			placements.get(state.entityId)?.areaName ?? "",
		].join(" | "),
	);
	const domains = new Set(states.map((state) => domainOf(state.entityId)));
	const actions = services
		.filter((entry) => domains.has(entry.domain))
		.map(
			(entry) =>
				`${entry.domain}: ${Object.entries(entry.services)
					.map(([name, service]) => `${name}(${Object.keys(service.fields).join(", ")})`)
					.join(", ")}`,
		);
	return [
		"# Home",
		"## Devices and sensors (entity_id | name | area)",
		entities.join("\n"),
		"## Actions by domain (service(data keys))",
		actions.join("\n"),
	].join("\n\n");
}

function domainOf(entityId: string): string {
	return entityId.slice(0, entityId.indexOf("."));
}
