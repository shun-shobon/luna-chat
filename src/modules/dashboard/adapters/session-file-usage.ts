import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";

import { readCompleteLines } from "./complete-lines";
import { TranscriptUsage } from "./transcript-usage";

// ファイルの実体と内容が変わったかを判断するための属性。
type FileStamp = Readonly<{
	dev: number;
	ino: number;
	size: number;
	mtimeMs: number;
	ctimeMs: number;
}>;

export type SessionFileUsage = Readonly<{
	stamp: FileStamp;
	// 次に読み始める位置。改行まで書き終わった最後の行の直後を指す。
	readOffset: number;
	usage: TranscriptUsage;
}>;

export type OpenTranscript = (path: string) => Promise<FileHandle>;

type ReadStart = Readonly<{ readOffset: number; usage: TranscriptUsage }>;

function toStamp(stats: Stats): FileStamp {
	return {
		dev: stats.dev,
		ino: stats.ino,
		size: stats.size,
		mtimeMs: stats.mtimeMs,
		ctimeMs: stats.ctimeMs,
	};
}

function isSameFile(previous: FileStamp, current: FileStamp): boolean {
	return previous.dev === current.dev && previous.ino === current.ino;
}

function isUnchanged(previous: FileStamp, current: FileStamp): boolean {
	return (
		isSameFile(previous, current) &&
		previous.size === current.size &&
		previous.mtimeMs === current.mtimeMs &&
		previous.ctimeMs === current.ctimeMs
	);
}

// 同じ実体が大きくなったときだけ追記とみなし、前回の続きから読む。
// 切り詰め・同じサイズでの書き換え・別ファイルへの入れ替えは、どこが変わったか分からないので先頭から読む。
function decideReadStart(previous: SessionFileUsage | undefined, current: FileStamp): ReadStart {
	const isAppended =
		previous !== undefined &&
		isSameFile(previous.stamp, current) &&
		current.size > previous.stamp.size;

	if (isAppended) {
		// 読み取りに失敗しても前回の結果を壊さないよう、複製に追記分を足す。
		return { readOffset: previous.readOffset, usage: previous.usage.clone() };
	}

	return { readOffset: 0, usage: new TranscriptUsage() };
}

export async function readSessionFileUsage(
	openTranscript: OpenTranscript,
	path: string,
	previous: SessionFileUsage | undefined,
): Promise<SessionFileUsage> {
	await using handle = await openTranscript(path);

	const stamp = toStamp(await handle.stat());

	if (previous !== undefined && isUnchanged(previous.stamp, stamp)) {
		return previous;
	}

	const start = decideReadStart(previous, stamp);

	// 読み始めた時点のサイズまでを読み、その後の追記は次回に回す。
	const readOffset = await readCompleteLines(
		handle,
		{ start: start.readOffset, end: stamp.size },
		(line) => {
			start.usage.readLine(line);
		},
	);

	return { stamp, readOffset, usage: start.usage };
}
