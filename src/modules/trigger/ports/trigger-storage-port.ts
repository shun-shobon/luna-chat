import type { Trigger, TriggerState } from "../domain/trigger";

export type TriggerStateRecord = Readonly<{
	loadedAt: string | null;
	error: string | null;
	triggers: readonly (TriggerState & Readonly<{ problem: string | null }>)[];
}>;

export interface TriggerDefinitionPort {
	read(): Promise<readonly Trigger[]>;
}

export interface TriggerStatePort {
	load(): Promise<readonly TriggerState[] | undefined>;
	save(record: TriggerStateRecord): Promise<void>;
}
