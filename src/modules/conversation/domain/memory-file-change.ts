// LUNA.md・MEMORY.md と、memory/ 以下の日次メモやトピック、users/ の人ごとのメモ。ワークスペースからの相対パス。
export type MemoryFileName = "LUNA.md" | "MEMORY.md" | `memory/${string}.md` | `users/${string}.md`;

export function isMemoryFileName(name: string): name is MemoryFileName {
	return (
		name === "LUNA.md" ||
		name === "MEMORY.md" ||
		(name.startsWith("memory/") && name.endsWith(".md"))
	);
}

// 大きな書き換えは全文（消えた時は null）、入力に載せきれない変化は増減した行の数だけを渡す。
export type MemoryFileChange =
	| Readonly<{ file: MemoryFileName; added: readonly string[]; removed: readonly string[] }>
	| Readonly<{ file: MemoryFileName; content: string | null }>
	| Readonly<{ file: MemoryFileName; omitted: Readonly<{ added: number; removed: number }> }>;

// 増減した行がこの割合を超える書き換えは、差分では読みにくいため全文を渡す。
const FULL_CONTENT_RATIO = 0.5;
// 整理でトピックを移した時などに、開いている会話すべてへ大きな本文を流し込まないための上限（文字数）。
const CHANGE_TEXT_LIMIT = 8_000;

// ownText に含まれる行は、そのセッションが自分で書いた行として除く。
export function describeMemoryFileChange(
	file: MemoryFileName,
	seen: string | undefined,
	current: string | undefined,
	ownText: string,
): MemoryFileChange | undefined {
	if (seen === current) return undefined;
	if (current === undefined) return { file, content: null };
	const isOthers = (line: string): boolean => !ownText.includes(line);
	const lines = diffLines(seen ?? "", current);
	const added = lines.added.filter(isOthers);
	const removed = lines.removed.filter(isOthers);
	if (added.length === 0 && removed.length === 0) return undefined;
	const changedLength = [...added, ...removed].reduce((total, line) => total + line.length, 0);
	// 追記だけなら増えた行がそのまま読めるため、全文にはしない。
	const full = removed.length > 0 && changedLength > current.length * FULL_CONTENT_RATIO;
	if ((full ? current.length : changedLength) > CHANGE_TEXT_LIMIT) {
		return { file, omitted: { added: added.length, removed: removed.length } };
	}
	return full ? { file, content: current } : { file, added, removed };
}

// 行の並びではなく行の出現回数で比べる。記憶は箇条書きと追記が中心で、位置よりどの行が増減したかが要るため。
function diffLines(
	before: string,
	after: string,
): Readonly<{ added: string[]; removed: string[] }> {
	const remaining = new Map<string, number>();
	for (const line of meaningfulLines(before)) {
		remaining.set(line, (remaining.get(line) ?? 0) + 1);
	}
	const added: string[] = [];
	for (const line of meaningfulLines(after)) {
		const count = remaining.get(line) ?? 0;
		if (count > 0) remaining.set(line, count - 1);
		else added.push(line);
	}
	const removed: string[] = [];
	for (const line of meaningfulLines(before)) {
		const count = remaining.get(line) ?? 0;
		if (count === 0) continue;
		remaining.set(line, count - 1);
		removed.push(line);
	}
	return { added, removed };
}

function meaningfulLines(text: string): string[] {
	return text.split("\n").filter((line) => line.trim() !== "");
}
