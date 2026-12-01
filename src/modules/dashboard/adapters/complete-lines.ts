import type { FileHandle } from "node:fs/promises";

const NEWLINE = 0x0a;

const CHUNK_BYTES = 64 * 1024;

class TranscriptTruncatedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TranscriptTruncatedError";
	}
}

async function readChunk(handle: FileHandle, position: number, length: number): Promise<Buffer> {
	const buffer = Buffer.alloc(length);
	const { bytesRead } = await handle.read(buffer, 0, length, position);

	if (bytesRead === 0) {
		throw new TranscriptTruncatedError("Session transcript was truncated while reading.");
	}

	return buffer.subarray(0, bytesRead);
}

// start から end までのうち改行で終わる行だけを順に渡し、最後の改行の次の位置を返す。
// 改行のない末尾は書きかけの行なので渡さず、次に読むときは返した位置から読み直す。
export async function readCompleteLines(
	handle: FileHandle,
	range: Readonly<{ start: number; end: number }>,
	onLine: (line: string) => void,
): Promise<number> {
	let position = range.start;
	let completedUntil = range.start;
	let unfinishedLine: Buffer[] = [];

	while (position < range.end) {
		const chunk = await readChunk(handle, position, Math.min(CHUNK_BYTES, range.end - position));

		let lineStart = 0;
		let newline = chunk.indexOf(NEWLINE);

		while (newline !== -1) {
			unfinishedLine.push(chunk.subarray(lineStart, newline));
			onLine(Buffer.concat(unfinishedLine).toString("utf8"));

			unfinishedLine = [];
			lineStart = newline + 1;
			completedUntil = position + lineStart;
			newline = chunk.indexOf(NEWLINE, lineStart);
		}

		unfinishedLine.push(chunk.subarray(lineStart));
		position += chunk.length;
	}

	return completedUntil;
}
