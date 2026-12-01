export function truncate(text: string, maxLength: number): string {
	if (text.length <= maxLength) {
		return text;
	}

	return `${text.slice(0, maxLength)}…`;
}

// ログの詳細と本文はJSON文字列で届く。JSONとして読めれば字下げし、読めなければそのまま表示する。
export function formatJsonText(text: string): string {
	try {
		const value: unknown = JSON.parse(text);
		return JSON.stringify(value, null, 2);
	} catch {
		return text;
	}
}
