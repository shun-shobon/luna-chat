import type {
	AcceptedConversationEvent,
	ConversationSession,
} from "../../conversation/domain/conversation-session";
import type { LoggerPort } from "../../observability/ports/logger-port";
import {
	createAssistDeviceSession,
	createAssistRequestedEvent,
	createAssistSession,
} from "../domain/assist-request";
import type { AssistHomeState, AssistRequest } from "../domain/assist-request";
import type { StateChange } from "../domain/state-change";
import { AssistDevices } from "./assist-devices";
import type { AssistHome } from "./assist-home";
import type { AssistOutcome, AssistResponseRegistry } from "./assist-response-registry";

export type AssistSubmission = AssistOutcome | Readonly<{ kind: "unavailable" }>;

export class AssistService {
	#accepting = true;
	// 端末ごとの、最後に聞き取りを始めた時刻。返事の速さを測るために使う。
	readonly #listeningSince = new Map<string, Date>();

	constructor(
		private readonly dependencies: Readonly<{
			conversation: Readonly<{
				accept(input: AcceptedConversationEvent): boolean;
				prepare(session: ConversationSession): void;
			}>;
			createId: () => string;
			// HAの接続を設定していなければ undefined。
			home:
				| Readonly<{
						devices: Pick<AssistDevices, "bySatellite">;
						overview: Pick<AssistHome, "states">;
				  }>
				| undefined;
			logger: LoggerPort;
			now: () => Date;
			responses: AssistResponseRegistry;
		}>,
	) {}

	async submit(request: AssistRequest): Promise<AssistSubmission> {
		if (!this.#accepting) return { kind: "unavailable" };
		const receivedAt = this.dependencies.now();
		let home: readonly AssistHomeState[] | null;
		try {
			home = (await this.dependencies.home?.overview.states()) ?? null;
		} catch (error: unknown) {
			this.dependencies.logger.error("assist.home_unavailable", { error });
			return { kind: "failed" };
		}
		// 家の状態を読む間に受付が止まっていれば、会話が受け付けない。
		const event = createAssistRequestedEvent(
			request,
			home,
			this.dependencies.createId(),
			receivedAt,
		);
		const outcome = this.dependencies.responses.register(event.id);
		const accepted = this.dependencies.conversation.accept({
			session: createAssistSession(request),
			event,
		});
		if (!accepted) {
			this.dependencies.responses.complete(event.id, false);
			return { kind: "unavailable" };
		}
		const settled = await outcome;
		this.#logResponded(request, event.id, receivedAt, settled);
		return settled;
	}

	// 端末が聞き取りを始めたら、話している間にその端末の会話を用意する。
	async onStateChanged(change: StateChange): Promise<void> {
		const { home, logger } = this.dependencies;
		if (
			!this.#accepting ||
			home === undefined ||
			!AssistDevices.isSatellite(change.entityId) ||
			change.newState?.state !== "listening" ||
			change.oldState?.state === "listening"
		) {
			return;
		}
		const listeningAt = this.dependencies.now();
		try {
			const device = await home.devices.bySatellite(change.entityId);
			if (device === undefined) return;
			this.#listeningSince.set(device.deviceId, listeningAt);
			this.dependencies.conversation.prepare(createAssistDeviceSession(device));
		} catch (error: unknown) {
			logger.warn("assist.prepare_failed", { entityId: change.entityId, error });
		}
	}

	stopIntake(): void {
		this.#accepting = false;
	}

	#logResponded(
		request: AssistRequest,
		requestId: string,
		receivedAt: Date,
		outcome: AssistOutcome,
	): void {
		const deviceId = request.device_id;
		const listeningAt = deviceId == null ? undefined : this.#listeningSince.get(deviceId);
		if (deviceId != null) this.#listeningSince.delete(deviceId);
		this.dependencies.logger.info("assist.responded", {
			requestId,
			outcome: outcome.kind,
			listeningMs: listeningAt === undefined ? null : receivedAt.getTime() - listeningAt.getTime(),
			responseMs: this.dependencies.now().getTime() - receivedAt.getTime(),
		});
	}
}
