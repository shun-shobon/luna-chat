import type { HomeAssistantRestPort } from "../ports/home-assistant-api-port";
import type { AssistDevices } from "./assist-devices";

const IDLE_POLL_MS = 1_000;
const IDLE_WAIT_MS = 60_000;
// 読み上げ終わるまで応答が返らないため、ほかのサービスより長く待つ。
const ANNOUNCE_TIMEOUT_MS = 120_000;

class AssistSpeakerError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AssistSpeakerError";
	}
}

// 応答を待つリクエストがない時に、端末から話す。
export class AssistSpeaker {
	constructor(
		private readonly dependencies: Readonly<{
			devices: Pick<AssistDevices, "byId">;
			rest: Pick<HomeAssistantRestPort, "callService" | "getState">;
			now: () => number;
			sleep: (milliseconds: number, signal: AbortSignal) => Promise<unknown>;
		}>,
	) {}

	async announce(deviceId: string, speech: string, signal: AbortSignal): Promise<void> {
		const device = await this.dependencies.devices.byId(deviceId);
		if (device === undefined) {
			throw new AssistSpeakerError(`This device cannot speak: ${deviceId}.`);
		}
		await this.#waitUntilIdle(device.satelliteId, signal);
		await this.dependencies.rest.callService(
			{
				domain: "assist_satellite",
				service: "announce",
				data: { entity_id: device.satelliteId, message: speech },
				returnResponse: false,
				timeoutMs: ANNOUNCE_TIMEOUT_MS,
			},
			signal,
		);
	}

	// HAの読み上げは進行中の聞き取りや返事を打ち切るため、話が終わるのを待つ。
	async #waitUntilIdle(satelliteId: string, signal: AbortSignal): Promise<void> {
		const { now, rest, sleep } = this.dependencies;
		const deadline = now() + IDLE_WAIT_MS;
		while (true) {
			const state = (await rest.getState(satelliteId, signal))?.state;
			if (state === "idle") return;
			if (state === undefined || state === "unavailable" || state === "unknown") {
				throw new AssistSpeakerError(`The device is not connected: ${satelliteId}.`);
			}
			if (now() >= deadline) {
				throw new AssistSpeakerError(`The device is still busy (${state}): ${satelliteId}.`);
			}
			await sleep(IDLE_POLL_MS, signal);
		}
	}
}
