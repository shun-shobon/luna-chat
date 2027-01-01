export type InterruptVerdict = "interruption" | "backchannel" | "not_to_luna";

export type InterruptQuestion = Readonly<{
	speaker: string;
	heard: string;
	lunaSaying: string;
	answeringTo: string;
	conversation: readonly string[];
}>;

export interface InterruptClassifierPort {
	classify(question: InterruptQuestion, signal: AbortSignal): Promise<InterruptVerdict>;
}
