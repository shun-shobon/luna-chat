const INTEGER_FORMAT = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 });

// グラフの目盛り用。日本語の単位（万・億・兆）で短く表す。
const COMPACT_FORMAT = new Intl.NumberFormat("ja-JP", {
	notation: "compact",
	maximumFractionDigits: 1,
});

export function formatTokenCount(tokens: number): string {
	return INTEGER_FORMAT.format(tokens);
}

export function formatTokensCompact(tokens: number): string {
	return COMPACT_FORMAT.format(tokens);
}
