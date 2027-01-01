import type { SourceDefinition, SourceStatus } from "../domain/source";

export type SourceStateRecord = Readonly<{
	loadedAt: string | null;
	error: string | null;
	sources: readonly SourceStatus[];
}>;

export interface SourceDefinitionPort {
	read(): Promise<readonly SourceDefinition[]>;
}

export interface SourceStatePort {
	save(record: SourceStateRecord): Promise<void>;
}
