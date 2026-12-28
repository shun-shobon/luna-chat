import type { Task, TaskMessage, TaskReport } from "../../api/snapshot-types";

export type TimelineEntry =
	| Readonly<{ type: "instructions"; at: string; text: string }>
	| Readonly<{ type: "message"; at: string; message: TaskMessage }>
	| Readonly<{ type: "report"; at: string; report: TaskReport }>;

// 依頼元の指示・追加指示とワーカーの報告を、起きた順の1本の流れにする。
export function taskTimeline(task: Task): TimelineEntry[] {
	const messages = task.messages.map((message): TimelineEntry => ({
		type: "message",
		at: message.receivedAt,
		message,
	}));
	const reports = task.reports.map((report): TimelineEntry => ({
		type: "report",
		at: report.reportedAt,
		report,
	}));
	const instructions: TimelineEntry = {
		type: "instructions",
		at: task.createdAt,
		text: task.instructions,
	};

	return [instructions, ...messages, ...reports].toSorted(
		(left, right) => Date.parse(left.at) - Date.parse(right.at),
	);
}

// 取消の理由。失敗の理由は最後の報告と同じ内容なので、ここでは扱わない。
export function cancelReason(task: Task): string | null {
	return task.status === "cancelled" ? task.outcome : null;
}
