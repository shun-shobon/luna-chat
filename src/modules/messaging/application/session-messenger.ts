import type {
	AcceptedConversationEvent,
	ConversationSession,
} from "../../conversation/domain/conversation-session";
import type { LunaEvent } from "../../event/domain/luna-event";
import type { ToolOrigin } from "../../tool/domain/tool";
import { noReplyParty, workerParty } from "../domain/session-address";
import type { SessionAddress, SessionParty } from "../domain/session-address";
import { createSessionMessageEvent, createSessionStoppedEvent } from "../domain/session-event";
import type { SessionStopped } from "../domain/session-event";
import type { ConversationAddressPort } from "../ports/conversation-address-port";
import type { SessionMail, WorkerCaller, WorkerMailboxPort } from "../ports/worker-mailbox-port";

type Target = Readonly<{
	party: SessionParty;
	deliverMail(mail: SessionMail): Promise<void> | void;
	deliverEvent(event: LunaEvent): void;
}>;

class SessionMessageError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SessionMessageError";
	}
}

export class SessionMessenger {
	constructor(
		private readonly dependencies: Readonly<{
			addresses: ConversationAddressPort;
			conversation: Readonly<{ accept(input: AcceptedConversationEvent): boolean }>;
			createId: () => string;
			now: () => Date;
			workers: WorkerMailboxPort;
		}>,
	) {}

	partyOf(origin: ToolOrigin): SessionParty {
		switch (origin.kind) {
			case "conversation": {
				const address = this.dependencies.addresses.addressOf(origin.session);
				return address === undefined
					? noReplyParty(origin.session.key)
					: { label: origin.session.key, address };
			}
			case "event":
				return noReplyParty(origin.eventType);
			case "worker":
				return workerParty(origin.workerId);
			default: {
				const unexpected: never = origin;
				throw new Error(`Unexpected tool origin: ${JSON.stringify(unexpected)}.`);
			}
		}
	}

	async send(caller: WorkerCaller, to: SessionAddress, text: string): Promise<void> {
		const from = this.partyOf(caller.origin);
		const target = await this.#targetOf(to);
		if (target.party.label === from.label) {
			throw new SessionMessageError("A session cannot send a message to itself.");
		}

		// 宛先の解決を待つ間に止められた実行からも送らないよう、解決した後に確かめる。
		const mail: SessionMail = {
			id: this.dependencies.createId(),
			from,
			workerTitle:
				caller.origin.kind === "worker" ? this.dependencies.workers.titleOfCaller(caller) : null,
			text,
			sentAt: this.dependencies.now().toISOString(),
		};
		await target.deliverMail(mail);
		if (caller.origin.kind === "worker") {
			this.dependencies.workers.recordSent(caller, { ...mail, to: target.party });
		}
	}

	async notifyStopped(
		to: SessionAddress,
		worker: SessionParty,
		stopped: SessionStopped,
	): Promise<void> {
		await this.deliverEvent(
			to,
			createSessionStoppedEvent({
				id: this.dependencies.createId(),
				from: worker,
				stopped,
				occurredAt: this.dependencies.now().toISOString(),
			}),
		);
	}

	// メッセージに数えない知らせを、メッセージと同じ届き方で渡す。
	async deliverEvent(to: SessionAddress, event: LunaEvent): Promise<void> {
		const target = await this.#targetOf(to);
		target.deliverEvent(event);
	}

	async #targetOf(to: SessionAddress): Promise<Target> {
		const { addresses, workers } = this.dependencies;
		if (to.kind === "worker") {
			return {
				party: workerParty(to.workerId),
				deliverMail: async (mail) => await workers.receive(to.workerId, mail),
				deliverEvent: (event) => workers.receiveEvent(to.workerId, event),
			};
		}
		const session = await addresses.resolve(to);
		return {
			party: { label: session.key, address: to },
			deliverMail: (mail) =>
				this.#accept(session, createSessionMessageEvent({ ...mail, occurredAt: mail.sentAt })),
			deliverEvent: (event) => this.#accept(session, event),
		};
	}

	#accept(session: ConversationSession, event: LunaEvent): void {
		if (!this.dependencies.conversation.accept({ session, event })) {
			throw new SessionMessageError(`Conversation intake is stopped: ${session.key}`);
		}
	}
}
