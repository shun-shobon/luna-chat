// 長いメモは文字数だけを渡し、必要な所をエージェントに読ませる。
export type UserNotes = Readonly<
	| { userId: string; file: string; content: string }
	| { userId: string; file: string; characters: number }
>;
