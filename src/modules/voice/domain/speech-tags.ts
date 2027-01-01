const TAG = /\[[^\]]*\]|<\/?[a-z]+>/gu;

export function withoutSpeechTags(text: string): string {
	return text.replaceAll(TAG, "").trim();
}
