import type { Opener } from "../domain/opener";

export type TurnQuestion = Readonly<{
	speaker: string;
	heard: string;
	conversation: readonly string[];
	peopleInCall: number;
}>;

export type TurnVerdict = Readonly<{
	finished: number;
	opener: Opener | null;
}>;

export interface TurnClassifierPort {
	judgeTurn(question: TurnQuestion, signal: AbortSignal): Promise<TurnVerdict>;
}
