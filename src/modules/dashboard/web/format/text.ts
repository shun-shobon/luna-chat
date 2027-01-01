export function truncate(text: string, maxLength: number): string {
	if (text.length <= maxLength) {
		return text;
	}

	return `${text.slice(0, maxLength)}…`;
}

export function formatJsonText(text: string): string {
	try {
		const value: unknown = JSON.parse(text);
		return JSON.stringify(value, null, 2);
	} catch {
		return text;
	}
}
