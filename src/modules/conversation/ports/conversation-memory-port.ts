import type { MemoryFileChange } from "../domain/memory-file-change";

// 会話セッションが最後に見た記憶ファイルの版を覚え、外で変わった分を次の入力で渡す。
export interface ConversationMemoryPort {
	// 最後に見た版から変わったファイル。返した版を、そのセッションが見た版として覚える。
	changesFor(sessionId: string): readonly MemoryFileChange[];
	forget(sessionId: string): void;
}
