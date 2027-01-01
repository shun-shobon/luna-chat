export function matchesTextPattern(pattern: string, text: string): boolean {
	const source = pattern
		.split("*")
		.map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&"))
		.join(".*");
	return new RegExp(`^${source}$`, "su").test(text);
}

export function includesText(text: string, part: string): boolean {
	return normalize(text).includes(normalize(part));
}

function normalize(value: string): string {
	return value.normalize("NFKC").toLowerCase();
}
