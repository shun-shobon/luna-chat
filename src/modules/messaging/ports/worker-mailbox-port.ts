import type { LunaEvent } from "../../event/domain/luna-event";
import type { ToolExecution } from "../../tool/domain/tool";
import type { SessionParty } from "../domain/session-address";

export type WorkerCaller = Pick<ToolExecution, "origin" | "ownerId">;

export type SessionMail = Readonly<{
	id: string;
	from: SessionParty;
	workerTitle: string | null;
	text: string;
	sentAt: string;
}>;

export interface WorkerMailboxPort {
	// 今の実行からの呼び出しでなければ例外にし、そうならタイトルを返す。
	titleOfCaller(caller: WorkerCaller): string;
	receive(workerId: string, mail: SessionMail): Promise<void>;
	// 停止の通知や trigger のように、メッセージに数えない知らせを受け取る。
	receiveEvent(workerId: string, event: LunaEvent): void;
	recordSent(caller: WorkerCaller, sent: SessionMail & Readonly<{ to: SessionParty }>): void;
}
