import type { Opener } from "../domain/opener";

export type TurnQuestion = Readonly<{
	heard: string;
	lunaSaid: string;
}>;

export type TurnVerdict = Readonly<{
	finished: number;
	opener: Opener | null;
}>;

export interface TurnClassifierPort {
	judgeTurn(question: TurnQuestion, signal: AbortSignal): Promise<TurnVerdict>;
}
