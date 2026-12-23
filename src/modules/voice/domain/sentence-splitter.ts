import { withoutSpeechTags } from "./speech-tags";

// 文末の記号の後に閉じ括弧が続けば、それも同じ文に含める。
const SENTENCE_END = /[。．！!？?♪\n]+[」』）)]*/gu;
// 返事の最初の区切りだけは読点でも切る。一文を書き終えるのを待たずに読み上げを始めるため。
const FIRST_PIECE_END = /[。．！!？?♪\n]+[」』）)]*|[、，,]/gu;
// 区切りの頭に置かれた、読み方を指示するタグ。その場で音を出すだけのタグは含めない。
const LEADING_TAG = /^\[(?!(?:giggle|sigh)\])[^\]]*\]/u;
const SPOKEN_CHAR = /[\p{L}\p{N}]/gu;
// Irodori-TTS は0.5秒に満たない読み上げを断る。「うん。」だけのような短い区切りは次とつなげて読ませる。
const MIN_SPOKEN_CHARS = 3;

// モデルが流す文字を、読み上げに回せる区切りずつに切る。
export class SentenceSplitter {
	#buffer = "";
	#emitted = false;
	#tag = "";

	push(delta: string): string[] {
		this.#buffer += delta;
		const pieces: string[] = [];
		for (let end = this.#nextEnd(); end !== undefined; end = this.#nextEnd()) {
			pieces.push(this.#withTag(this.#buffer.slice(0, end).trim()));
			this.#buffer = this.#buffer.slice(end);
			this.#emitted = true;
		}
		return pieces;
	}

	// 区切りの記号がないまま終わった残り。
	flush(): string | undefined {
		const rest = this.#buffer.trim();
		this.#buffer = "";
		return rest === "" ? undefined : this.#withTag(rest);
	}

	// 区切りは1つずつ別に合成するので、タグのない区切りには直前のタグを付けて、読み方が途中で変わらないようにする。
	#withTag(piece: string): string {
		const tag = LEADING_TAG.exec(piece)?.[0];
		if (tag === undefined) return this.#tag + piece;
		this.#tag = tag;
		return piece;
	}

	#nextEnd(): number | undefined {
		for (const match of this.#buffer.matchAll(this.#emitted ? SENTENCE_END : FIRST_PIECE_END)) {
			const end = match.index + match[0].length;
			// 届いた文字の末尾で終わる記号の後には、「？」や閉じ括弧が続いて届くことがある。
			if (end === this.#buffer.length) return undefined;
			const piece = this.#buffer.slice(0, end);
			if (isInsideTag(piece)) continue;
			if (spokenChars(piece) >= MIN_SPOKEN_CHARS) return end;
		}
		return undefined;
	}
}

// タグや <whisper>…</whisper> の途中で切ると、TTS がタグとして読めない。
function isInsideTag(text: string): boolean {
	return (
		text.lastIndexOf("[") > text.lastIndexOf("]") ||
		text.lastIndexOf("<whisper>") > text.lastIndexOf("</whisper>")
	);
}

function spokenChars(text: string): number {
	return withoutSpeechTags(text).match(SPOKEN_CHAR)?.length ?? 0;
}
