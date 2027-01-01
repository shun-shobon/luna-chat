export function toolCallsLabel(toolCalls: Readonly<Record<string, number>>): string {
	const counts = Object.entries(toolCalls).toSorted(([, left], [, right]) => right - left);

	return counts.length === 0
		? "なし"
		: counts.map(([name, count]) => `${name} ${String(count)}回`).join("・");
}
