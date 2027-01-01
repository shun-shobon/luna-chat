import { describe, expect, it, vi } from "vitest";

import { createRecordingLogger } from "../../observability/testing/recording-logger";
import { createToolSet } from "../../tool/application/tool-set";
import type { ToolOrigin } from "../../tool/domain/tool";
import { AssistResponseRegistry } from "../application/assist-response-registry";
import type { HomeAssistantRestPort } from "../ports/home-assistant-api-port";
import { createAssistToolProvider } from "./assist-tool-provider";

const REQUEST_ID = "4f9d2c3a-1b2e-4c5d-8e9f-0a1b2c3d4e5f";
const TURN_ON = { domain: "light", service: "turn_on", entity_id: "light.kitchen" };
const SET_TEMPERATURE = {
	domain: "climate",
	service: "set_temperature",
	data: { temperature: 24 },
};

describe("assist_respond", () => {
	it("前後の空白を除いた読み上げ文で応答し、continue_conversationの省略はfalseにする", async () => {
		const { outcome, run } = createHarness();

		const result = await run("assist_respond", {
			request_id: REQUEST_ID,
			speech: "  消したよ \n",
		});

		expect(JSON.parse(result.text)).toEqual({ request_id: REQUEST_ID });
		await expect(outcome).resolves.toEqual({
			kind: "response",
			speech: "消したよ",
			continueConversation: false,
		});
	});

	it("操作を順に済ませてから応答する", async () => {
		const { callService, outcome, run } = createHarness();

		await run("assist_respond", {
			request_id: REQUEST_ID,
			speech: "つけたよ",
			actions: [TURN_ON, SET_TEMPERATURE],
			continue_conversation: true,
		});

		expect(callService.mock.calls.map(([call]) => call)).toEqual([
			{
				domain: "light",
				service: "turn_on",
				data: { entity_id: "light.kitchen" },
				returnResponse: false,
			},
			{
				domain: "climate",
				service: "set_temperature",
				data: { temperature: 24 },
				returnResponse: false,
			},
		]);
		await expect(outcome).resolves.toMatchObject({
			speech: "つけたよ",
			continueConversation: true,
		});
	});

	it("操作が失敗したら残りを実行せず、応答待ちのまま済んだ操作を伝える", async () => {
		const { callService, outcome, run } = createHarness();
		callService.mockResolvedValueOnce({ changedStates: [], serviceResponse: undefined });
		callService.mockRejectedValueOnce(new Error("HTTP 500."));

		const failed = await run("assist_respond", {
			request_id: REQUEST_ID,
			speech: "つけたよ",
			actions: [TURN_ON, SET_TEMPERATURE, TURN_ON],
		});

		expect(failed).toMatchObject({
			isError: true,
			text: "climate.set_temperature failed: HTTP 500. Already done: light.turn_on. Nothing was said, and the request is still waiting for assist_respond.",
		});
		expect(callService).toHaveBeenCalledTimes(2);
		await run("assist_respond", { request_id: REQUEST_ID, speech: "エアコンだけだめだった" });
		await expect(outcome).resolves.toMatchObject({ speech: "エアコンだけだめだった" });
	});

	it("応答待ちでないリクエストでは、操作も実行しない", async () => {
		const { callService, run } = createHarness();

		const result = await run("assist_respond", {
			request_id: crypto.randomUUID(),
			speech: "つけたよ",
			actions: [TURN_ON],
		});

		expect(result).toMatchObject({ isError: true });
		expect(result.text).toContain("Assist request is not waiting for a response");
		expect(callService).not.toHaveBeenCalled();
	});

	it("HAの接続がなければ、操作を含む応答を失敗にし、読み上げのツールを渡さない", async () => {
		const { names, run } = createHarness({ home: false });

		const result = await run("assist_respond", {
			request_id: REQUEST_ID,
			speech: "つけたよ",
			actions: [TURN_ON],
		});

		expect(result).toMatchObject({
			isError: true,
			text: "Home Assistant is not connected; actions cannot run.",
		});
		expect(names).toEqual(["assist_respond"]);
	});

	it.each([
		["UUIDでないrequest_id", { request_id: "request-1", speech: "はい" }],
		["空白だけのspeech", { request_id: REQUEST_ID, speech: "   " }],
		["2000文字を超えるspeech", { request_id: REQUEST_ID, speech: "あ".repeat(2_001) }],
		["空のactions", { request_id: REQUEST_ID, speech: "はい", actions: [] }],
		[
			"形式に合わない操作",
			{ request_id: REQUEST_ID, speech: "はい", actions: [{ domain: "../x", service: "y" }] },
		],
	])("%sは検証エラーにして何も実行しない", async (_label, input) => {
		const { callService, run } = createHarness();

		const result = await run("assist_respond", input);

		expect(result.isError).toBe(true);
		expect(callService).not.toHaveBeenCalled();
	});

	it("入力スキーマに自分を参照する定義を含めない（Geminiが拒否するため）", () => {
		expect(JSON.stringify(createHarness().parameters)).not.toContain("$ref");
	});
});

describe("assist_announce", () => {
	it("その会話の端末で読み上げる", async () => {
		const { announce, run } = createHarness();

		const result = await run("assist_announce", { speech: "見つかったよ" });

		expect(result.isError).toBe(false);
		expect(announce).toHaveBeenCalledWith("device-1", "見つかったよ", expect.any(AbortSignal));
	});

	it("端末の分からない会話では失敗する", async () => {
		const { announce, run } = createHarness({ key: "home_assistant:assist:conversation:c1" });

		const result = await run("assist_announce", { speech: "見つかったよ" });

		expect(result.isError).toBe(true);
		expect(announce).not.toHaveBeenCalled();
	});
});

function createHarness(options: { home?: boolean; key?: string } = {}) {
	const responses = new AssistResponseRegistry();
	const outcome = responses.register(REQUEST_ID);
	const callService = vi.fn<HomeAssistantRestPort["callService"]>(async () => ({
		changedStates: [],
		serviceResponse: undefined,
	}));
	const announce = vi.fn(
		async (_deviceId: string, _speech: string, _signal: AbortSignal): Promise<void> => {},
	);
	const origin: ToolOrigin = {
		kind: "conversation",
		session: {
			key: options.key ?? "home_assistant:assist:device:device-1",
			source: "home_assistant",
			context: {},
		},
	};
	const tools = createToolSet(
		[
			createAssistToolProvider(
				responses,
				(options.home ?? true) ? { rest: { callService }, speaker: { announce } } : undefined,
			),
		],
		createRecordingLogger(),
	).bind({ ownerId: "owner-1", origin });
	return {
		announce,
		callService,
		names: tools.map((tool) => tool.name),
		outcome,
		parameters: tools.map((tool) => tool.parameters),
		run: async (name: string, input: unknown) => {
			const tool = tools.find((candidate) => candidate.name === name);
			if (tool === undefined) throw new Error(`${name} is missing`);
			return await tool.execute(input, new AbortController().signal);
		},
	};
}
