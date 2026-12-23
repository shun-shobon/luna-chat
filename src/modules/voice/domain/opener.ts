// 返事の言葉が出る前に、エージェントが先に出すひとこと。
export type Opener = "un" | "hee" | "uun" | "sokka";

type OpenerLine = Readonly<{ text: string; tag: string }>;

// Irodori-TTS は0.5秒に満たない読み上げを断るため、「うん。」1つでは話速を上げた時に読めない。
export const OPENER_LINES: Readonly<Record<Opener, OpenerLine>> = {
	un: { text: "うん、うん。", tag: "[soft, agreeing]" },
	hee: { text: "へえー。", tag: "[impressed]" },
	uun: { text: "うーん、そうだなあ。", tag: "[thoughtful, hesitant]" },
	sokka: { text: "そっかあ。", tag: "[gentle, understanding]" },
};
