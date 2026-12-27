import type { Opener } from "../domain/opener";

export type TurnQuestion = Readonly<{
	// ターンの始めからこれまでに聞き取った発話。
	heard: string;
	// その直前にエージェントが声に出していたこと。なければ空。
	lunaSaid: string;
}>;

export type TurnVerdict = Readonly<{
	// 言い終えた確率（0〜1）。低ければ、まだ続きを言う途中と見る。
	finished: number;
	// 返事の前に出すひとこと。出さない方がよければ null。
	opener: Opener | null;
}>;

// 声が途切れた時に、その人が言い終えたのかと、最初にどう応じるかを見分ける。
export interface TurnClassifierPort {
	// 判定できなければ例外で終わる。
	judgeTurn(question: TurnQuestion, signal: AbortSignal): Promise<TurnVerdict>;
}
