const TAG = /\[[^\]]*\]|<\/?[a-z]+>/gu;

// 読み方を指示するタグ（Irodori-TTS v5 の [cheerful] や <whisper>…</whisper>）を除いた、声に出す言葉。
export function withoutSpeechTags(text: string): string {
	return text.replaceAll(TAG, "").trim();
}
