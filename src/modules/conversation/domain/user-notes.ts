export type UserNotes = Readonly<
	| { userId: string; file: string; content: string }
	| { userId: string; file: string; characters: number }
>;
