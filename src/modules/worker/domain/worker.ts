import { z } from "zod";

import type { JsonObject } from "../../../shared/json";
import { sessionPartySchema, workerLabel } from "../../messaging/domain/session-address";
import type { SessionAddress, SessionParty } from "../../messaging/domain/session-address";

const SUMMARY_TEXT_LIMIT = 1000;

const isoDateTime = z.iso.datetime({ offset: true });

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;

// 設定を変えても開始済みの作業エージェントは同じモデルで続けるよう、開始時に選んだモデルを持たせる。
const chosenModelSchema = z.strictObject({
	name: z.string().min(1),
	provider: z.string().min(1),
	model: z.string().min(1),
	thinking: z.enum(THINKING_LEVELS),
});

const workerMessageSchema = z.strictObject({
	id: z.string().min(1),
	from: sessionPartySchema,
	to: sessionPartySchema,
	text: z.string(),
	sentAt: isoDateTime,
	// 作業エージェントが送ったものは、相手が受け付けた時に記録するため常に値を持つ。
	deliveredAt: isoDateTime.nullable(),
});

const workerStopSchema = z.strictObject({
	at: isoDateTime,
	reason: z.enum(["finished", "run_failed", "interrupted", "stopped"]),
	detail: z.string().nullable(),
	lastText: z.string().nullable(),
	// session_stop で止めたセッション。ほかの理由では null。
	by: z.string().min(1).nullable(),
	// 止まった時点のメッセージの件数。これより後のものが、次に動き始めてから受け取ったものになる。
	messageCount: z.number().int().min(0),
});

export const workerSchema = z.strictObject({
	version: z.literal(1),
	id: z.string().min(1),
	title: z.string(),
	instructions: z.string(),
	worker: chosenModelSchema,
	startedBy: sessionPartySchema,
	running: z.boolean(),
	// 最後まで終わらずに中断された実行が、いくつ続いているか。
	interruptions: z.number().int().min(0),
	createdAt: isoDateTime,
	updatedAt: isoDateTime,
	messages: z.array(workerMessageSchema),
	lastStop: workerStopSchema.nullable(),
	// 最後に作業したセッション。続きの実行はこれを記録から開き直す。
	sessionId: z.string().min(1).nullable(),
});

export type Worker = Readonly<z.infer<typeof workerSchema>>;
export type WorkerMessage = Worker["messages"][number];
export type WorkerStop = NonNullable<Worker["lastStop"]>;
export type WorkerModel = Readonly<Omit<Worker["worker"], "name">>;

// session_start で選べる作業エージェント。description は選ぶ手がかりとしてモデルに見せる。
export type WorkerChoice = Readonly<{ name: string; description: string; model: WorkerModel }>;

export type WorkerCatalog = Readonly<{
	defaultName: string;
	choices: readonly [WorkerChoice, ...WorkerChoice[]];
}>;

export type WorkerBoardStatus = Readonly<{
	running: number;
	workers: readonly Worker[];
}>;

export type WorkerSearch = Readonly<{
	query: string | undefined;
	running: boolean | undefined;
	since: string | undefined;
	until: string | undefined;
	limit: number;
}>;

export type WaitingSender = Readonly<{
	label: string;
	address: SessionAddress;
	messages: readonly string[];
}>;

export function workerModelOf(worker: Worker): WorkerModel {
	const { provider, model, thinking } = worker.worker;
	return { provider, model, thinking };
}

export function pendingMessagesOf(worker: Worker): readonly WorkerMessage[] {
	return worker.messages.filter((message) => message.deliveredAt == null);
}

// 動き始めてから今までにメッセージを受け取った相手。返事を送れる相手だけを、受け取った本文と合わせて返す。
export function waitingSendersOf(worker: Worker): readonly WaitingSender[] {
	const self = workerLabel(worker.id);
	const received = worker.messages
		.slice(worker.lastStop?.messageCount ?? 0)
		.filter((message) => message.to.label === self);
	const requests: ReadonlyArray<Readonly<{ from: SessionParty; text: string }>> =
		worker.lastStop == null
			? [{ from: worker.startedBy, text: worker.instructions }, ...received]
			: received;

	const senders = new Map<string, { label: string; address: SessionAddress; messages: string[] }>();
	for (const { from, text } of requests) {
		if (from.address.kind === "no_reply") continue;
		const known = senders.get(from.label);
		if (known === undefined) {
			senders.set(from.label, { label: from.label, address: from.address, messages: [text] });
		} else known.messages.push(text);
	}
	return [...senders.values()];
}

export function matchesSearch(worker: Worker, search: WorkerSearch): boolean {
	const created = Date.parse(worker.createdAt);
	if (search.since !== undefined && created < Date.parse(search.since)) return false;
	if (search.until !== undefined && created > Date.parse(search.until)) return false;
	if (search.running !== undefined && worker.running !== search.running) return false;
	if (search.query === undefined) return true;
	const query = search.query.toLowerCase();
	return [
		worker.title,
		worker.instructions,
		...worker.messages.map((message) => message.text),
	].some((text) => text.toLowerCase().includes(query));
}

export function toMessageJson(message: WorkerMessage): JsonObject {
	return {
		id: message.id,
		from: message.from.label,
		to: message.to.label,
		text: message.text,
		sentAt: message.sentAt,
	};
}

// 一覧はどの会話にも渡るため、報告の本文や更新時刻は載せない。載せると無関係な会話まで長くなり、変わるたびに渡し直すことになる。
export function toBoardEntry(worker: Worker): JsonObject {
	return {
		workerId: worker.id,
		title: worker.title,
		running: worker.running,
		// 動作中に残っているのは前回止まった時の理由なので、今の状態と取り違えないよう載せない。
		stopReason: worker.running ? null : (worker.lastStop?.reason ?? null),
	};
}

export function summarizeWorker(worker: Worker): JsonObject {
	return toSummary(worker, SUMMARY_TEXT_LIMIT);
}

export function describeWorker(worker: Worker): JsonObject {
	return toSummary(worker, Number.POSITIVE_INFINITY);
}

function toSummary(worker: Worker, textLimit: number): JsonObject {
	const lastMessage = worker.messages.at(-1);
	const { lastStop } = worker;
	return {
		workerId: worker.id,
		title: worker.title,
		worker: worker.worker.name,
		running: worker.running,
		origin: worker.startedBy.label,
		createdAt: worker.createdAt,
		updatedAt: worker.updatedAt,
		lastMessage:
			lastMessage === undefined
				? null
				: {
						...toMessageJson(lastMessage),
						text: lastMessage.text.slice(0, textLimit),
						truncated: lastMessage.text.length > textLimit,
					},
		lastStop:
			lastStop == null
				? null
				: {
						reason: lastStop.reason,
						detail: lastStop.detail,
						lastText: lastStop.lastText?.slice(0, textLimit) ?? null,
						truncated: (lastStop.lastText?.length ?? 0) > textLimit,
						at: lastStop.at,
					},
		undeliveredMessages: pendingMessagesOf(worker).length,
	};
}
