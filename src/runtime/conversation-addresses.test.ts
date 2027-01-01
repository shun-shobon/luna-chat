import { describe, expect, it, vi } from "vitest";

import { AssistConversationAddresses } from "../modules/home-assistant/adapters/assist-conversation-addresses";
import { ConversationAddresses } from "./conversation-addresses";

const DISCORD_SESSION = { key: "discord:dm:1:2", source: "discord/main", context: {} };
const DEVICE_SESSION = {
	key: "home_assistant:assist:device:d1",
	source: "home_assistant",
	context: { device_id: "d1", device_name: "Echo", area_name: "寝室" },
};

describe("ConversationAddresses", () => {
	it("端末の宛先はAssistの会話へ、それ以外はDiscordの会話へ解決する", async () => {
		const { addresses, discord } = create(true);

		await expect(addresses.resolve({ kind: "assist_device", deviceId: "d1" })).resolves.toEqual(
			DEVICE_SESSION,
		);
		await expect(addresses.resolve({ kind: "dm_user", userId: "2" })).resolves.toBe(
			DISCORD_SESSION,
		);
		expect(discord.resolve).toHaveBeenCalledExactlyOnceWith({ kind: "dm_user", userId: "2" });
	});

	it("見つからない端末と、HAの接続がない時の端末は失敗にする", async () => {
		await expect(
			create(true).addresses.resolve({ kind: "assist_device", deviceId: "gone" }),
		).rejects.toThrow("Assist device not found: gone");
		await expect(
			create(false).addresses.resolve({ kind: "assist_device", deviceId: "d1" }),
		).rejects.toThrow("Home Assistant is not connected");
	});

	it("端末の会話は宛先を持ち、端末の分からない会話とHAの接続がない時は持たない", () => {
		const { addresses } = create(true);

		expect(addresses.addressOf(DISCORD_SESSION)).toEqual({ kind: "dm_user", userId: "2" });
		expect(addresses.addressOf(DEVICE_SESSION)).toEqual({ kind: "assist_device", deviceId: "d1" });
		expect(
			addresses.addressOf({ ...DEVICE_SESSION, key: "home_assistant:assist:conversation:c1" }),
		).toBeUndefined();
		expect(create(false).addresses.addressOf(DEVICE_SESSION)).toBeUndefined();
	});
});

function create(homeAssistant: boolean) {
	const discord = {
		resolve: vi.fn(async () => await Promise.resolve(DISCORD_SESSION)),
		addressOf: (session: { key: string }) =>
			session.key === DISCORD_SESSION.key ? ({ kind: "dm_user", userId: "2" } as const) : undefined,
	};
	const assist = new AssistConversationAddresses({
		byId: async (deviceId) =>
			await Promise.resolve(
				deviceId === "d1"
					? {
							deviceId,
							deviceName: "Echo",
							areaName: "寝室",
							satelliteId: "assist_satellite.echo",
						}
					: undefined,
			),
	});
	return {
		addresses: new ConversationAddresses(discord, homeAssistant ? assist : undefined),
		discord,
	};
}
