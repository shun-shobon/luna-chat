export type TurnEndQuestion = Readonly<{
	// ターンの始めからこれまでに聞き取った発話。
	heard: string;
	// その直前にエージェントが声に出していたこと。なければ空。
	lunaSaid: string;
}>;

// 声が途切れた時に、その人が言い終えたのか、まだ続きを言う途中なのかを分ける。
export interface TurnEndClassifierPort {
	// 言い終えていれば true。判定できなければ例外で終わる。
	hasFinished(question: TurnEndQuestion, signal: AbortSignal): Promise<boolean>;
}
