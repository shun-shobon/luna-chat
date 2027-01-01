import { describe, expect, it, vi } from "vitest";

import { AssistResponseRegistry } from "./assist-response-registry";

describe("AssistResponseRegistry", () => {
	it("respondの時点で応答待ちを解決し、後のcompleteは何もしない", async () => {
		const registry = new AssistResponseRegistry();
		const outcome = registry.register("request-1");

		await registry.respond(
			"request-1",
			{ speech: "消したよ", continueConversation: true },
			async () => {},
		);
		registry.complete("request-1", false);

		await expect(outcome).resolves.toEqual({
			kind: "response",
			speech: "消したよ",
			continueConversation: true,
		});
	});

	it("応答待ちでないリクエストや2回目のrespondは、何も実行せずにエラーにする", async () => {
		const registry = new AssistResponseRegistry();
		void registry.register("request-1");
		const perform = vi.fn(async () => {});
		const answer = { speech: "はい", continueConversation: false };
		const first = Promise.withResolvers<void>();
		const answering = registry.respond("request-1", answer, async () => await first.promise);

		await expect(registry.respond("request-1", answer, perform)).rejects.toThrow(
			"Assist request is not waiting for a response: request-1.",
		);
		first.resolve();
		await answering;
		await expect(registry.respond("request-1", answer, perform)).rejects.toThrow(
			"Assist request is not waiting for a response: request-1.",
		);
		await expect(registry.respond("unknown", answer, perform)).rejects.toThrow(
			"Assist request is not waiting for a response: unknown.",
		);
		expect(perform).not.toHaveBeenCalled();
	});

	it("performが失敗したら応答せず、もう一度応答できる", async () => {
		const registry = new AssistResponseRegistry();
		const outcome = registry.register("request-1");

		await expect(
			registry.respond(
				"request-1",
				{ speech: "つけたよ", continueConversation: false },
				async () => {
					throw new Error("HTTP 500");
				},
			),
		).rejects.toThrow("HTTP 500");
		await registry.respond(
			"request-1",
			{ speech: "つかなかった", continueConversation: false },
			async () => {},
		);

		await expect(outcome).resolves.toMatchObject({ speech: "つかなかった" });
	});

	it.each([
		[true, { kind: "response", speech: null, continueConversation: false }],
		[false, { kind: "failed" }],
	])("respondなしでcomplete(%s)なら%oで解決する", async (succeeded, expected) => {
		const registry = new AssistResponseRegistry();
		const outcome = registry.register("request-1");

		registry.complete("request-1", succeeded);

		await expect(outcome).resolves.toEqual(expected);
	});

	it("failAllで応答待ちをすべて失敗にする", async () => {
		const registry = new AssistResponseRegistry();
		const first = registry.register("request-1");
		const second = registry.register("request-2");

		registry.failAll();

		await expect(first).resolves.toEqual({ kind: "failed" });
		await expect(second).resolves.toEqual({ kind: "failed" });
	});
});
