export type InterruptVerdict = "interruption" | "backchannel" | "not_to_luna";

export type InterruptQuestion = Readonly<{
	heard: string;
	lunaSaying: string;
}>;

export interface InterruptClassifierPort {
	classify(question: InterruptQuestion, signal: AbortSignal): Promise<InterruptVerdict>;
}
