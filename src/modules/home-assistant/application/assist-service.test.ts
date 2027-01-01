import { describe, expect, it, vi } from "vitest";

import { settleMicrotasks } from "../../../shared/testing/settle-microtasks";
import type {
	AcceptedConversationEvent,
	ConversationSession,
} from "../../conversation/domain/conversation-session";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { AssistHomeState, AssistRequest } from "../domain/assist-request";
import type { HomeAssistantState, StateChange } from "../domain/state-change";
import { AssistResponseRegistry } from "./assist-response-registry";
import { AssistService } from "./assist-service";

const HOME: readonly AssistHomeState[] = [
	{ entity_id: "climate.living", state: "off", attributes: { min_temp: 16 } },
];
const DEVICE = {
	deviceId: "device-1",
	deviceName: "Voice PE",
	areaName: "リビング",
	satelliteId: "assist_satellite.voice_pe",
};
const DEVICE_SESSION = {
	key: "home_assistant:assist:device:device-1",
	source: "home_assistant",
	context: { device_id: "device-1", device_name: "Voice PE", area_name: "リビング" },
};

describe("AssistService", () => {
	it("端末があれば端末ごとの会話へ、今の家の状態を添えて渡し、assist_respondの応答を返す", async () => {
		const { accepted, answer, service } = createService();

		const pending = service.submit(request({ device_id: "device-1" }));
		await settleMicrotasks();
		await answer("つけたよ");

		await expect(pending).resolves.toEqual({
			kind: "response",
			speech: "つけたよ",
			continueConversation: false,
		});
		expect(accepted[0]).toEqual({
			session: DEVICE_SESSION,
			event: {
				id: "id-1",
				type: "home_assistant.assist.requested.v1",
				source: "home_assistant",
				occurredAt: "2026-11-14T00:00:00.000Z",
				data: { ...request({ device_id: "device-1" }), home: HOME },
			},
		});
	});

	it("端末がなければHAの会話IDごとの会話へ渡し、HAの接続がなければ家の状態をnullにする", async () => {
		const { accepted, responses, service } = createService({ home: false });

		const pending = service.submit(request({ device_id: null }));
		await settleMicrotasks();
		responses.complete("id-1", true);
		await pending;

		expect(accepted[0]?.session).toEqual({
			key: "home_assistant:assist:conversation:conv-1",
			source: "home_assistant",
			context: { conversation_id: "conv-1" },
		});
		expect(accepted[0]?.event.data).toMatchObject({ home: null });
	});

	it("家の状態を読めなければ、会話へ渡さずに失敗を返す", async () => {
		const { accepted, logger, service, states } = createService();
		states.mockRejectedValueOnce(new Error("not connected"));

		await expect(service.submit(request({}))).resolves.toEqual({ kind: "failed" });

		expect(accepted).toEqual([]);
		expect(logger.entries).toContainEqual(
			expect.objectContaining({ level: "error", event: "assist.home_unavailable" }),
		);
	});

	it("会話が受け付けなければunavailableを返し、応答待ちを残さない", async () => {
		const { answer, service } = createService({ accept: false });

		await expect(service.submit(request({}))).resolves.toEqual({ kind: "unavailable" });
		await expect(answer("はい")).rejects.toThrow("not waiting");
	});

	it("stopIntakeの後は会話へ渡さずunavailableを返し、聞き取りが始まっても用意しない", async () => {
		const { accepted, prepare, service } = createService();

		service.stopIntake();

		await expect(service.submit(request({}))).resolves.toEqual({ kind: "unavailable" });
		await service.onStateChanged(change("idle", "listening"));
		expect(accepted).toEqual([]);
		expect(prepare).not.toHaveBeenCalled();
	});

	it("端末が聞き取りを始めたら会話を用意し、返事までの時間を聞き取りの開始から記録する", async () => {
		const { advance, answer, logger, prepare, service } = createService();

		await service.onStateChanged(change("idle", "listening"));
		expect(prepare).toHaveBeenCalledExactlyOnceWith(DEVICE_SESSION);
		advance(3_000);
		const pending = service.submit(request({}));
		await settleMicrotasks();
		advance(1_200);
		await answer("つけたよ");
		await pending;

		expect(logger.entries).toContainEqual(
			expect.objectContaining({
				level: "info",
				event: "assist.responded",
				details: { requestId: "id-1", outcome: "response", listeningMs: 3_000, responseMs: 1_200 },
			}),
		);
	});

	it.each([
		["端末でないエンティティ", change("idle", "listening", "media_player.echo")],
		["聞き取り以外の状態", change("listening", "processing")],
		["聞き取り中の属性の変化", change("listening", "listening")],
		["登録情報のない端末", change("idle", "listening", "assist_satellite.unknown")],
	])("%sでは用意しない", async (_label, input) => {
		const { prepare, service } = createService();

		await service.onStateChanged(input);

		expect(prepare).not.toHaveBeenCalled();
	});

	it("端末を調べられなければ警告だけを残す", async () => {
		const { bySatellite, logger, prepare, service } = createService();
		bySatellite.mockRejectedValueOnce(new Error("not connected"));

		await service.onStateChanged(change("idle", "listening"));

		expect(prepare).not.toHaveBeenCalled();
		expect(logger.entries).toContainEqual(
			expect.objectContaining({ level: "warn", event: "assist.prepare_failed" }),
		);
	});
});

function createService(options: { accept?: boolean; home?: boolean } = {}) {
	let nextId = 0;
	let now = Date.parse("2026-11-14T00:00:00.000Z");
	const accepted: AcceptedConversationEvent[] = [];
	const responses = new AssistResponseRegistry();
	const logger = createRecordingLogger();
	const prepare = vi.fn<(session: ConversationSession) => void>();
	const states = vi.fn(async () => HOME);
	const bySatellite = vi.fn(async (satelliteId: string) =>
		satelliteId === DEVICE.satelliteId ? DEVICE : undefined,
	);
	const service = new AssistService({
		conversation: {
			accept: (input) => {
				accepted.push(input);
				return options.accept ?? true;
			},
			prepare,
		},
		createId: () => `id-${String(++nextId)}`,
		home: (options.home ?? true) ? { devices: { bySatellite }, overview: { states } } : undefined,
		logger,
		now: () => new Date(now),
		responses,
	});
	return {
		accepted,
		advance: (milliseconds: number): void => {
			now += milliseconds;
		},
		answer: async (speech: string) =>
			await responses.respond("id-1", { speech, continueConversation: false }, async () => {}),
		bySatellite,
		logger,
		prepare,
		responses,
		service,
		states,
	};
}

function change(from: string, to: string, entityId = DEVICE.satelliteId): StateChange {
	const state = (value: string): HomeAssistantState => ({
		entityId,
		state: value,
		attributes: {},
		lastChanged: "2026-11-14T00:00:00.000Z",
		lastUpdated: "2026-11-14T00:00:00.000Z",
	});
	return { entityId, oldState: state(from), newState: state(to) };
}

function request(overrides: Partial<AssistRequest>): AssistRequest {
	return {
		text: "電気つけて",
		language: "ja",
		conversation_id: "conv-1",
		device_id: "device-1",
		satellite_id: "assist_satellite.voice_pe",
		device_name: "Voice PE",
		area_name: "リビング",
		user_name: "はる",
		...overrides,
	};
}
