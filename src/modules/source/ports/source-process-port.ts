import type { SourceExit } from "../domain/source";

export type SourceOutput = Readonly<{
	onLine(line: string): void;
	// 長すぎて捨てた行。
	onOversizedLine(): void;
}>;

export type SourceProcess = Readonly<{
	// 起動できなければ null。
	pid: number | null;
	// 書かれた行をすべて渡し終えてから解決する。失敗しても例外にしない。
	exited: Promise<SourceExit>;
	stop(): void;
}>;

export interface SourceProcessPort {
	start(command: string, output: SourceOutput): SourceProcess;
}
