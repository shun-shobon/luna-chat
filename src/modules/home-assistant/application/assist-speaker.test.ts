import { describe, expect, it, vi } from "vitest";

import type { HomeAssistantRestPort } from "../ports/home-assistant-api-port";
import { AssistDevices } from "./assist-devices";
import { AssistSpeaker } from "./assist-speaker";

const signal = new AbortController().signal;

describe("AssistSpeaker", () => {
	it("端末の話が終わるのを待ってから、読み上げ終わるまで待てる時間で話す", async () => {
		const { callService, sleep, speaker } = create(["responding", "listening", "idle"]);

		await speaker.announce("device-1", "見つかったよ", signal);

		expect(sleep).toHaveBeenCalledTimes(2);
		expect(callService).toHaveBeenCalledExactlyOnceWith(
			{
				domain: "assist_satellite",
				service: "announce",
				data: { entity_id: "assist_satellite.echo", message: "見つかったよ" },
				returnResponse: false,
				timeoutMs: 120_000,
			},
			signal,
		);
	});

	it("60秒待っても話が終わらなければ、割り込まずに失敗する", async () => {
		const { callService, sleep, speaker } = create(["responding"]);

		await expect(speaker.announce("device-1", "ねえ", signal)).rejects.toThrow(
			"The device is still busy (responding)",
		);

		expect(sleep).toHaveBeenCalledTimes(60);
		expect(callService).not.toHaveBeenCalled();
	});

	it.each([["unavailable"], ["unknown"], [undefined]])(
		"端末の状態が%sなら待たずに失敗する",
		async (state) => {
			const { callService, sleep, speaker } = create([state]);

			await expect(speaker.announce("device-1", "ねえ", signal)).rejects.toThrow(
				"The device is not connected: assist_satellite.echo.",
			);

			expect(sleep).not.toHaveBeenCalled();
			expect(callService).not.toHaveBeenCalled();
		},
	);

	it("読み上げのエンティティがない機器では失敗する", async () => {
		const { speaker } = create(["idle"]);

		await expect(speaker.announce("lamp", "ねえ", signal)).rejects.toThrow(
			"This device cannot speak: lamp.",
		);
	});
});

// 渡した状態を順に返し、尽きたら最後のものを返し続ける。
function create(states: readonly (string | undefined)[]) {
	let now = 0;
	let index = 0;
	const callService = vi.fn<HomeAssistantRestPort["callService"]>(async () => ({
		changedStates: [],
		serviceResponse: undefined,
	}));
	const sleep = vi.fn(async (milliseconds: number) => {
		now += milliseconds;
	});
	const placement = (deviceId: string | null) => ({
		areaId: null,
		areaName: null,
		deviceId,
		deviceName: null,
	});
	const speaker = new AssistSpeaker({
		devices: new AssistDevices({
			entityPlacements: async () =>
				new Map([
					["light.lamp", placement("lamp")],
					["assist_satellite.orphan", placement(null)],
					["assist_satellite.echo", placement("device-1")],
				]),
		}),
		rest: {
			callService,
			getState: async (entityId) => {
				const state = states[Math.min(index++, states.length - 1)];
				return state === undefined
					? undefined
					: { entityId, state, attributes: {}, lastChanged: "", lastUpdated: "" };
			},
		},
		now: () => now,
		sleep,
	});
	return { callService, sleep, speaker };
}
