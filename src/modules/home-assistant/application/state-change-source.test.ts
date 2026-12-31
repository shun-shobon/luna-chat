import { expect, it, vi } from "vitest";

import type { TriggerEventPort } from "../../trigger/ports/trigger-event-port";
import type { HomeAssistantState } from "../domain/state-change";
import { StateChangeSource } from "./state-change-source";

it("stateが変わった時だけtriggerへ知らせる", () => {
	const publish = vi.fn<TriggerEventPort["publish"]>();
	const source = new StateChangeSource({ publish }, () => "id-1");

	source.handle({ entityId: "light.x", oldState: state("off"), newState: state("on") });
	source.handle({ entityId: "light.x", oldState: state("on"), newState: state("on") });

	expect(publish).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			event: expect.objectContaining({ id: "id-1", subject: "light.x" }),
		}),
	);
});

function state(value: string): HomeAssistantState {
	return {
		entityId: "light.x",
		state: value,
		attributes: {},
		lastChanged: "2026-11-14T09:59:00.000Z",
		lastUpdated: "2026-11-14T09:59:00.000Z",
	};
}
