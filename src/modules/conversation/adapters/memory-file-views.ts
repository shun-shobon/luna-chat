import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

import { describeMemoryFileChange, isMemoryFileName } from "../domain/memory-file-change";
import type { MemoryFileChange, MemoryFileName } from "../domain/memory-file-change";
import type { UserNotes } from "../domain/user-notes";
import type { ConversationMemoryPort } from "../ports/conversation-memory-port";

// 自分で書いた行を見分けるために残す、ツール呼び出しの引数の量。古いものから捨てる。
const OWN_TEXT_LIMIT = 256 * 1024;
// 全文を渡すメモの長さ（文字数）。docs/SPEC.md で定めたもの。
const NOTES_LENGTH_LIMIT = 3_000;

type Files = ReadonlyMap<MemoryFileName, string>;

type SessionView = {
	seen: Files;
	// メモを渡したか、ないことを確かめた人。
	readonly introduced: Set<string>;
	ownTexts: string[];
	ownLength: number;
};

type CachedFile = Readonly<{ mtimeMs: number; size: number; content: string }>;

export class MemoryFileViews implements ConversationMemoryPort {
	readonly #workspaceDir: string;
	readonly #views = new Map<string, SessionView>();
	// memory/ には数百のファイルがあるため、更新時刻と大きさが変わったものだけを読み直し、中身はセッション間で共有する。
	readonly #cache = new Map<MemoryFileName, CachedFile>();

	constructor(workspaceDir: string) {
		this.#workspaceDir = workspaceDir;
	}

	// LUNA.md・MEMORY.md はシステムプロンプトに入れた版を、memory/ は開いた時の版を、そのセッションが見た版にする。
	track(
		sessionId: string,
		files: Readonly<{ luna: string | undefined; memory: string | undefined }>,
	): void {
		const seen = new Map(this.#readAll());
		setOrDelete(seen, "LUNA.md", files.luna);
		setOrDelete(seen, "MEMORY.md", files.memory);
		this.#views.set(sessionId, { seen, introduced: new Set(), ownTexts: [], ownLength: 0 });
	}

	// セッションのツール呼び出しの引数。ここに含まれる行は、そのセッションへ差分として戻さない。
	recordToolInput(sessionId: string, texts: readonly string[]): void {
		const view = this.#views.get(sessionId);
		if (view === undefined) return;
		for (const text of texts) {
			view.ownTexts.push(text);
			view.ownLength += text.length;
		}
		while (view.ownLength > OWN_TEXT_LIMIT && view.ownTexts.length > 1) {
			view.ownLength -= view.ownTexts.shift()?.length ?? 0;
		}
	}

	changesFor(sessionId: string): readonly MemoryFileChange[] {
		const view = this.#views.get(sessionId);
		if (view === undefined) return [];
		const current = new Map(this.#readAll());
		for (const file of view.seen.keys()) {
			if (isUserNotes(file)) setOrDelete(current, file, this.#read(file));
		}
		const ownText = view.ownTexts.join("\n");
		const files = new Set([...view.seen.keys(), ...current.keys()]);
		const changes = [...files].toSorted().flatMap((file) => {
			const change = describeMemoryFileChange(
				file,
				view.seen.get(file),
				current.get(file),
				ownText,
			);
			return change === undefined ? [] : [change];
		});
		view.seen = current;
		return changes;
	}

	notesFor(sessionId: string, userIds: readonly string[]): readonly UserNotes[] {
		const view = this.#views.get(sessionId);
		if (view === undefined) return [];
		return [...new Set(userIds)].flatMap((userId): UserNotes[] => {
			if (view.introduced.has(userId)) return [];
			const file: MemoryFileName = `users/${userId}.md`;
			const content = this.#read(file);
			view.introduced.add(userId);
			if (content === undefined) return [];
			if (content.length > NOTES_LENGTH_LIMIT)
				return [{ userId, file, characters: content.length }];
			view.seen = new Map([...view.seen, [file, content]]);
			return [{ userId, file, content }];
		});
	}

	forget(sessionId: string): void {
		this.#views.delete(sessionId);
	}

	#readAll(): Files {
		const names: MemoryFileName[] = ["LUNA.md", "MEMORY.md", ...this.#listMemoryDirectory()];
		const files = new Map<MemoryFileName, string>();
		for (const name of names) {
			const content = this.#read(name);
			if (content !== undefined) files.set(name, content);
		}
		for (const name of this.#cache.keys()) {
			if (!files.has(name)) this.#cache.delete(name);
		}
		return files;
	}

	#listMemoryDirectory(): MemoryFileName[] {
		try {
			return readdirSync(resolve(this.#workspaceDir, "memory"), {
				encoding: "utf8",
				recursive: true,
			}).flatMap((entry): MemoryFileName[] => {
				const name = `memory/${entry.split(sep).join("/")}`;
				return isMemoryFileName(name) ? [name] : [];
			});
		} catch (error: unknown) {
			if (isNotFound(error)) return [];
			throw error;
		}
	}

	#read(name: MemoryFileName): string | undefined {
		const path = join(this.#workspaceDir, name);
		try {
			const stats = statSync(path);
			if (!stats.isFile()) return undefined;
			const cached = this.#cache.get(name);
			if (cached?.mtimeMs === stats.mtimeMs && cached.size === stats.size) return cached.content;
			const content = readFileSync(path, "utf8");
			this.#cache.set(name, { mtimeMs: stats.mtimeMs, size: stats.size, content });
			return content;
		} catch (error: unknown) {
			if (isNotFound(error)) return undefined;
			throw error;
		}
	}
}

function isUserNotes(file: MemoryFileName): boolean {
	return file.startsWith("users/");
}

function setOrDelete(
	files: Map<MemoryFileName, string>,
	name: MemoryFileName,
	content: string | undefined,
): void {
	if (content === undefined) files.delete(name);
	else files.set(name, content);
}

function isNotFound(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}
