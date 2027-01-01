import { z } from "zod";

// 宛先のIDの形は、解決するモジュールが検証する。
export const sessionAddressSchema = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("channel"), channelId: z.string().min(1) }),
	z.strictObject({ kind: z.literal("dm_user"), userId: z.string().min(1) }),
	z.strictObject({ kind: z.literal("assist_device"), deviceId: z.string().min(1) }),
	z.strictObject({ kind: z.literal("worker"), workerId: z.string().min(1) }),
]);

export type SessionAddress = z.infer<typeof sessionAddressSchema>;
export type ConversationAddress = Exclude<SessionAddress, { kind: "worker" }>;

// 宛先を持たない送り主には返事を送れない。
const sessionSenderSchema = z.discriminatedUnion("kind", [
	...sessionAddressSchema.options,
	z.strictObject({ kind: z.literal("no_reply"), origin: z.string().min(1) }),
]);

// label は会話セッションのキー・イベント種別・worker:<workerId> のいずれかで、同じ相手かどうかの比較と表示に使う。
export const sessionPartySchema = z.strictObject({
	label: z.string().min(1),
	address: sessionSenderSchema,
});

export type SessionParty = Readonly<z.infer<typeof sessionPartySchema>>;

export function workerLabel(workerId: string): string {
	return `worker:${workerId}`;
}

export function workerParty(workerId: string): SessionParty {
	return { label: workerLabel(workerId), address: { kind: "worker", workerId } };
}

export function noReplyParty(origin: string): SessionParty {
	return { label: origin, address: { kind: "no_reply", origin } };
}
