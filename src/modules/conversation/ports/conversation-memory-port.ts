import type { MemoryFileChange } from "../domain/memory-file-change";
import type { UserNotes } from "../domain/user-notes";

// 会話セッションが最後に見た記憶ファイルの版を覚え、外で変わった分を次の入力で渡す。
export interface ConversationMemoryPort {
	// 最後に見た版から変わったファイル。返した版を、そのセッションが見た版として覚える。
	changesFor(sessionId: string): readonly MemoryFileChange[];
	// まだそのセッションに渡していない人のメモ。全文を返したものは、以後の変化を changesFor で返す。
	notesFor(sessionId: string, userIds: readonly string[]): readonly UserNotes[];
	forget(sessionId: string): void;
}
