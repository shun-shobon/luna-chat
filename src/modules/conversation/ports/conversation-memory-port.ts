import type { MemoryFileChange } from "../domain/memory-file-change";
import type { UserNotes } from "../domain/user-notes";

export interface ConversationMemoryPort {
	changesFor(sessionId: string): readonly MemoryFileChange[];
	notesFor(sessionId: string, userIds: readonly string[]): readonly UserNotes[];
	forget(sessionId: string): void;
}
