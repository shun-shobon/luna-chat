import { createModels } from "@earendil-works/pi-ai/models";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import type { FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { DEFAULT_WORKSPACE_CONFIG } from "../modules/workspace/domain/workspace-config";
import { waitFor } from "../shared/testing/wait-for";
import { createApplicationHarness } from "./composition-root-testing";

const model = { provider: "faux", model: "faux-1", thinking: "off" } as const;
const SATELLITE = "assist_satellite.echo";

describe("Assistの会話", () => {
	it("聞き取りの間に会話を用意し、操作と返事を1回で済ませ、任せた作業の結果を端末で読み上げる", async () => {
		const home = stubHomeAssistant();
		const { app, handle, harness } = await createAssistHarness();
		const systemPrompts: string[] = [];
		// 会話と作業エージェントは並行に動くため、順番ではなく新しく届いた入力で応答を選ぶ。
		const respond: FauxResponseStep = (context) => {
			const lastReply = context.messages.findLastIndex(({ role }) => role === "assistant");
			const text = JSON.stringify(
				context.messages.slice(lastReply + 1).filter(({ role }) => role === "user"),
			);
			const requestId = /\\"id\\":\\"([0-9a-f-]+)\\",\\"type\\":\\"home_assistant/u.exec(text)?.[1];
			if (text.includes("エアコンつけて")) {
				systemPrompts.push(JSON.stringify(context.messages[0]));
				return fauxAssistantMessage(
					[
						fauxToolCall("assist_respond", {
							request_id: requestId ?? "",
							speech: "つけたよ",
							actions: [{ domain: "climate", service: "turn_on", entity_id: "climate.living" }],
						}),
					],
					{ stopReason: "toolUse" },
				);
			}
			if (text.includes("終電を調べて")) {
				return fauxAssistantMessage(
					[
						fauxToolCall("assist_respond", { request_id: requestId ?? "", speech: "調べるね" }),
						fauxToolCall("session_start", { title: "終電", instructions: "終電の依頼" }),
					],
					{ stopReason: "toolUse" },
				);
			}
			if (text.includes("終電の依頼")) {
				return fauxAssistantMessage(
					[
						fauxToolCall("session_message", {
							to: { kind: "assist_device", deviceId: "echo" },
							text: "0時12分だった",
						}),
					],
					{ stopReason: "toolUse" },
				);
			}
			if (text.includes("0時12分だった")) {
				return fauxAssistantMessage(
					[fauxToolCall("assist_announce", { speech: "終電は0時12分だよ" })],
					{ stopReason: "toolUse" },
				);
			}
			return fauxAssistantMessage([fauxText("以上")]);
		};
		handle.setResponses(Array.from({ length: 12 }, () => respond));

		const application = await harness.start();
		await home.connected;
		home.listen();
		await waitFor(() => expect(home.calls).toContain("GET /api/services"));
		const operated = await speak(app, "エアコンつけて");
		const delegated = await speak(app, "終電を調べて");
		await waitFor(() => {
			expect(home.calls.at(-1)).toBe(
				`POST /api/services/assist_satellite/announce {"entity_id":"${SATELLITE}","message":"終電は0時12分だよ"}`,
			);
		});
		await application.shutdown();

		expect([operated, delegated]).toEqual([
			{ speech: "つけたよ", continue_conversation: false },
			{ speech: "調べるね", continue_conversation: false },
		]);
		expect(home.calls).toContain(
			'POST /api/services/climate/turn_on {"entity_id":"climate.living"}',
		);
		// 家の一覧は、用意した時に1度だけ読む。
		expect(home.calls.filter((call) => call === "GET /api/services")).toHaveLength(1);
		expect(systemPrompts[0]).toContain("climate.living | エアコン | リビング");
		expect(systemPrompts[0]).not.toContain("lock.front");
		expect(systemPrompts[0]).not.toContain("Scratch directory");
	});
});

async function createAssistHarness() {
	const handle = fauxProvider();
	const app = new Hono();
	const harness = await createApplicationHarness(
		{
			...DEFAULT_WORKSPACE_CONFIG,
			heartbeat: { ...DEFAULT_WORKSPACE_CONFIG.heartbeat, enabled: false },
			models: {
				conversation: model,
				event: model,
				voice: model,
				worker: {
					default: "standard",
					choices: { standard: { ...model, description: "General background work." } },
				},
			},
		},
		{
			createAgentModels: () => {
				const models = createModels();
				models.setProvider(handle.provider);
				return { models, prepareRequest: () => {} };
			},
			startHttpEventServer: (input) => {
				input.configure?.(app);
				return Promise.resolve({ close: () => Promise.resolve(), port: 3000 });
			},
		},
	);
	vi.stubEnv("HOME_ASSISTANT_URL", "http://homeassistant.local:8123");
	vi.stubEnv("HOME_ASSISTANT_TOKEN", "ha-token");
	return { app, handle, harness };
}

async function speak(app: Hono, text: string): Promise<unknown> {
	const response = await app.request("/home-assistant/conversation", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			text,
			language: "ja",
			conversation_id: "conv-1",
			device_id: "echo",
			satellite_id: SATELLITE,
			device_name: "Echo",
			area_name: "寝室",
			user_name: null,
		}),
	});
	return await response.json();
}

// HAのRESTとWebSocketの代わり。プロセスの外へは出ない。
function stubHomeAssistant() {
	const calls: string[] = [];
	const states = [
		state("climate.living", "off", { friendly_name: "エアコン" }),
		state("lock.front", "locked", {}),
	];
	const services = [
		{ domain: "climate", services: { turn_on: { fields: {} } } },
		{ domain: "lock", services: { unlock: { fields: {} } } },
	];
	vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
		const path = input.pathname;
		const body = typeof init.body === "string" ? ` ${init.body}` : "";
		calls.push(`${init.method ?? "GET"} ${path}${body}`);
		if (path === "/api/states") return Response.json(states);
		if (path === "/api/services") return Response.json(services);
		if (path === `/api/states/${SATELLITE}`) return Response.json(state(SATELLITE, "idle", {}));
		return Response.json([]);
	});

	const results: Readonly<Record<string, unknown>> = {
		"config/area_registry/list": [{ area_id: "living", name: "リビング" }],
		"config/device_registry/list": [
			{ id: "echo", area_id: null, name: "Echo", name_by_user: null },
		],
		"config/entity_registry/list": [
			{ entity_id: "climate.living", area_id: "living", device_id: null },
			{ entity_id: SATELLITE, area_id: null, device_id: "echo" },
		],
		"homeassistant/expose_entity/list": {
			exposed_entities: { "climate.living": { conversation: true } },
		},
	};
	const connected = Promise.withResolvers<undefined>();
	const messageSchema = z.looseObject({ type: z.string(), id: z.number().optional() });
	let emit: (message: unknown) => void = () => {};
	vi.stubGlobal(
		"WebSocket",
		class extends EventTarget {
			constructor() {
				super();
				emit = (message) => {
					this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
				};
				queueMicrotask(() => emit({ type: "auth_required" }));
			}
			send(text: string): void {
				const message = messageSchema.parse(JSON.parse(text));
				if (message.type === "auth") queueMicrotask(() => emit({ type: "auth_ok" }));
				else if (message.type === "subscribe_events") connected.resolve(undefined);
				else {
					const result = results[message.type];
					queueMicrotask(() => emit({ type: "result", id: message.id, success: true, result }));
				}
			}
			close(): void {}
		},
	);
	return {
		calls,
		connected: connected.promise,
		listen: () => {
			emit({
				type: "event",
				id: 1,
				event: {
					event_type: "state_changed",
					data: {
						entity_id: SATELLITE,
						old_state: state(SATELLITE, "idle", {}),
						new_state: state(SATELLITE, "listening", {}),
					},
				},
			});
		},
	};
}

function state(entityId: string, value: string, attributes: Readonly<Record<string, string>>) {
	return {
		entity_id: entityId,
		state: value,
		attributes,
		last_changed: "2026-11-14T00:00:00.000Z",
		last_updated: "2026-11-14T00:00:00.000Z",
	};
}
