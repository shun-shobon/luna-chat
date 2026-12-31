import type { SourceDefinition, SourceStatus } from "../domain/source";

export type SourceStateRecord = Readonly<{
	loadedAt: string | null;
	error: string | null;
	sources: readonly SourceStatus[];
}>;

export interface SourceDefinitionPort {
	// ファイルがなければ空。不正なら例外にする。
	read(): Promise<readonly SourceDefinition[]>;
}

export interface SourceStatePort {
	save(record: SourceStateRecord): Promise<void>;
}
