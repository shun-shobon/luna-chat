// `*` は任意の文字列に一致し、それ以外の文字は完全一致とする。
export function matchesTextPattern(pattern: string, text: string): boolean {
	const source = pattern
		.split("*")
		.map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&"))
		.join(".*");
	return new RegExp(`^${source}$`, "su").test(text);
}

// 全角半角や大文字小文字の違いで取りこぼさないよう、比べる前に揃える。
export function includesText(text: string, part: string): boolean {
	return normalize(text).includes(normalize(part));
}

function normalize(value: string): string {
	return value.normalize("NFKC").toLowerCase();
}
