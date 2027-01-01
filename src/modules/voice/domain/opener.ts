export type Opener = "un" | "hee" | "uun" | "sokka";

type OpenerLine = Readonly<{ text: string; tag: string }>;

export const OPENER_LINES: Readonly<Record<Opener, OpenerLine>> = {
	un: { text: "うん。", tag: "[soft, agreeing]" },
	hee: { text: "へえー。", tag: "[impressed]" },
	uun: { text: "うーん、そうだなあ。", tag: "[thoughtful, hesitant]" },
	sokka: { text: "そっかあ。", tag: "[gentle, understanding]" },
};
