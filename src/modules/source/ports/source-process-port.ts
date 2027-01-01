import type { SourceExit } from "../domain/source";

export type SourceOutput = Readonly<{
	onLine(line: string): void;
	onOversizedLine(): void;
}>;

export type SourceProcess = Readonly<{
	pid: number | null;
	exited: Promise<SourceExit>;
	stop(): void;
}>;

export interface SourceProcessPort {
	start(command: string, output: SourceOutput): SourceProcess;
}
