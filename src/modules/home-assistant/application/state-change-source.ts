import type { TriggerEventPort } from "../../trigger/ports/trigger-event-port";
import { createStateChangedEvent } from "../domain/state-change";
import type { StateChange } from "../domain/state-change";

export class StateChangeSource {
	constructor(
		private readonly triggers: TriggerEventPort,
		private readonly createId: () => string,
	) {}

	handle(change: StateChange): void {
		const changed = createStateChangedEvent(change, this.createId());
		if (changed !== undefined) this.triggers.publish(changed);
	}
}
