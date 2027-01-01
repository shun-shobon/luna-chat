import type { ConversationSession } from "../../conversation/domain/conversation-session";
import type { ConversationAddress } from "../../messaging/domain/session-address";
import type { AssistDevices } from "../application/assist-devices";
import { assistDeviceIdOf, createAssistDeviceSession } from "../domain/assist-request";

type AssistDeviceAddress = Extract<ConversationAddress, { kind: "assist_device" }>;

export class AssistConversationAddresses {
	constructor(private readonly devices: Pick<AssistDevices, "byId">) {}

	async resolve(address: AssistDeviceAddress): Promise<ConversationSession> {
		const device = await this.devices.byId(address.deviceId);
		if (device === undefined) {
			throw new Error(`Assist device not found: ${address.deviceId}`);
		}
		return createAssistDeviceSession(device);
	}

	addressOf(session: ConversationSession): AssistDeviceAddress | undefined {
		const deviceId = assistDeviceIdOf(session);
		return deviceId === undefined ? undefined : { kind: "assist_device", deviceId };
	}
}
