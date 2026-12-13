import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { formatLocalDate } from "../../../shared/local-date";
import { describeMemoryFileChange } from "../domain/memory-file-change";
import type { MemoryFileChange, MemoryFileName } from "../domain/memory-file-change";
import type { ConversationMemoryPort } from "../ports/conversation-memory-port";

// 自分で書いた行を見分けるために残す、ツール呼び出しの引数の量。古いものから捨てる。
const OWN_TEXT_LIMIT = 256 * 1024;

type SessionView = {
	seen: Map<MemoryFileName, string | undefined>;
	ownTexts: string[];
	ownLength: number;
};

export class MemoryFileViews implements ConversationMemoryPort {
	readonly #workspaceDir: string;
	readonly #now: () => Date;
	readonly #views = new Map<string, SessionView>();

	constructor(workspaceDir: string, now: () => Date) {
		this.#workspaceDir = workspaceDir;
		this.#now = now;
	}

	// LUNA.md・MEMORY.md はシステムプロンプトに入れた版を、日次メモは開いた時の版を、そのセッションが見た版にする。
	track(
		sessionId: string,
		files: Readonly<{ luna: string | undefined; memory: string | undefined }>,
	): void {
		const daily = this.#dailyFile();
		this.#views.set(sessionId, {
			seen: new Map([
				["LUNA.md", files.luna],
				["MEMORY.md", files.memory],
				[daily, this.#read(daily)],
			]),
			ownTexts: [],
			ownLength: 0,
		});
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
		const daily = this.#dailyFile();
		// 日付が変わった後は、前の日の最後の変化を渡してから新しい日の日次メモに移る。
		const files = new Set<MemoryFileName>([...view.seen.keys(), daily]);
		const ownText = view.ownTexts.join("\n");
		const changes = [...files].flatMap((file) => {
			const current = this.#read(file);
			const change = describeMemoryFileChange(file, view.seen.get(file), current, ownText);
			view.seen.set(file, current);
			return change === undefined ? [] : [change];
		});
		for (const file of view.seen.keys()) {
			if (file.startsWith("memory/") && file !== daily) view.seen.delete(file);
		}
		return changes;
	}

	forget(sessionId: string): void {
		this.#views.delete(sessionId);
	}

	#dailyFile(): MemoryFileName {
		return `memory/${formatLocalDate(this.#now())}.md`;
	}

	#read(file: MemoryFileName): string | undefined {
		try {
			return readFileSync(resolve(this.#workspaceDir, file), "utf8");
		} catch (error: unknown) {
			if (isNotFound(error)) return undefined;
			throw error;
		}
	}
}

function isNotFound(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}
