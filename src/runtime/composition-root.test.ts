import { describe, expect, it, vi } from "vitest";

import { createRecordingLogger } from "../modules/observability/testing/recording-logger";
import { shutdownApplication } from "./composition-root";

describe("application composition lifecycle", () => {
	it("一つのcleanup失敗後も全resourceを停止して失敗を返す", async () => {
		const calls: string[] = [];
		const failure = new Error("MCP close failed");
		const shutdown = shutdownApplication({
			automation: {
				stopIntake: vi.fn(async () => {
					calls.push("automation.stopIntake");
				}),
				drain: vi.fn(async () => {
					calls.push("automation.drain");
				}),
			},
			clientDestroy: async () => {
				calls.push("client.destroy");
			},
			configClose: async () => {
				calls.push("config.close");
			},
			conversation: {
				stopIntake: vi.fn(() => {
					calls.push("conversation.stopIntake");
				}),
				drain: vi.fn(async () => {
					calls.push("conversation.drain");
				}),
			},
			dashboardClose: async () => {
				calls.push("dashboard.close");
			},
			events: {
				stopBackground: vi.fn(async () => {
					calls.push("events.stopBackground");
				}),
			},
			gateway: {
				stop: vi.fn(() => {
					calls.push("gateway.stop");
				}),
			},
			homeAssistant: {
				stopIntake: () => {
					calls.push("homeAssistant.stopIntake");
				},
				failPending: () => {
					calls.push("homeAssistant.failPending");
				},
				stop: () => {
					calls.push("homeAssistant.stop");
				},
			},
			http: {
				stopIntake: vi.fn(() => calls.push("http.stopIntake")),
				drain: vi.fn(async () => {
					calls.push("http.drain");
				}),
			},
			httpClose: async () => {
				calls.push("http.close");
			},
			httpFailPending: () => {
				calls.push("http.failPending");
			},
			logger: { ...createRecordingLogger(), flush: vi.fn(async () => undefined) },
			sources: {
				stop: vi.fn(async () => {
					calls.push("sources.stop");
				}),
			},
			triggers: {
				settleDeliveries: vi.fn(async () => {
					calls.push("triggers.settleDeliveries");
				}),
				stopIntake: vi.fn(() => {
					calls.push("triggers.stopIntake");
				}),
				drain: vi.fn(async () => {
					calls.push("triggers.drain");
				}),
			},
			workers: {
				stopIntake: vi.fn(() => {
					calls.push("workers.stopIntake");
				}),
				drain: vi.fn(async () => {
					calls.push("workers.drain");
				}),
			},
			usageStop: async () => {
				calls.push("usage.stop");
				throw failure;
			},
			voiceStop: async () => {
				calls.push("voice.stop");
			},
		});

		await expect(shutdown).rejects.toThrow("Application shutdown failed");
		// 最後に知らされた出来事を失わないよう、受付を止める前に届け終える。
		expect(calls.slice(0, 2)).toEqual(["sources.stop", "triggers.settleDeliveries"]);
		expect(calls).toEqual(
			expect.arrayContaining([
				"gateway.stop",
				"conversation.stopIntake",
				"automation.stopIntake",
				"config.close",
				"http.stopIntake",
				"homeAssistant.stopIntake",
				"triggers.stopIntake",
				"workers.stopIntake",
				"events.stopBackground",
				"voice.stop",
				"conversation.drain",
				"automation.drain",
				"http.drain",
				"triggers.drain",
				"workers.drain",
				"http.failPending",
				"homeAssistant.failPending",
				"homeAssistant.stop",
				"http.close",
				"dashboard.close",
				"usage.stop",
				"client.destroy",
			]),
		);
	});
});
