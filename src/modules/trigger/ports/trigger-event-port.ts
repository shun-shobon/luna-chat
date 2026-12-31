import type { TriggerEvent } from "../domain/trigger-event";

export interface TriggerEventPort {
	publish(event: TriggerEvent): void;
}
