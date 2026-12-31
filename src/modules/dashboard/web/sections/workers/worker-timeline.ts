import type { Worker, WorkerMessage, WorkerStop } from "../../api/snapshot-types";

export type TimelineEntry =
	| Readonly<{ type: "instructions"; at: string; text: string }>
	| Readonly<{ type: "received"; at: string; message: WorkerMessage }>
	| Readonly<{ type: "sent"; at: string; message: WorkerMessage }>
	| Readonly<{ type: "stop"; at: string; stop: WorkerStop }>;

// 依頼と、受け取ったメッセージ・送ったメッセージ・最後の停止を、起きた順の1本の流れにする。
export function workerTimeline(worker: Worker): TimelineEntry[] {
	const self = `worker:${worker.id}`;
	const messages = worker.messages.map((message): TimelineEntry => ({
		type: message.from.label === self ? "sent" : "received",
		at: message.sentAt,
		message,
	}));
	const stops: TimelineEntry[] =
		worker.lastStop == null
			? []
			: [{ type: "stop", at: worker.lastStop.at, stop: worker.lastStop }];
	const instructions: TimelineEntry = {
		type: "instructions",
		at: worker.createdAt,
		text: worker.instructions,
	};

	return [instructions, ...messages, ...stops].toSorted(
		(left, right) => Date.parse(left.at) - Date.parse(right.at),
	);
}
