import { describe, expect, it, vi } from "vitest";

import { createRecordingLogger } from "../../observability/testing/recording-logger";
import { createToolSet } from "../../tool/application/tool-set";
import type { SessionMessenger } from "../application/session-messenger";
import { createSessionMessageToolProvider } from "./session-message-tool-provider";

const origin = {
	kind: "event",
	eventId: "event-1",
	eventType: "test.v1",
	eventSource: "test",
} as const;

describe("createSessionMessageToolProvider", () => {
	it("実行元を添えて送り、受け付けたことを返す", async () => {
		const send = vi.fn<SessionMessenger["send"]>(async () => undefined);

		const result = await execute(send, { to: { kind: "dm_user", userId: "100" }, text: " 相談 " });

		expect(result).toMatchObject({ isError: false, text: JSON.stringify({ accepted: true }) });
		expect(send).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ origin, ownerId: "owner-1" }),
			{ kind: "dm_user", userId: "100" },
			"相談",
		);
	});

	it("送信の失敗を、その内容のままモデルへ返す", async () => {
		const send = vi.fn<SessionMessenger["send"]>(async () => {
			throw new Error("Unknown worker w9");
		});

		await expect(
			execute(send, { to: { kind: "worker", workerId: "w9" }, text: "x" }),
		).resolves.toMatchObject({ isError: true, text: "Unknown worker w9" });
	});

	it.each([
		["空の本文", { to: { kind: "channel", channelId: "2" }, text: "  " }],
		["長すぎる本文", { to: { kind: "channel", channelId: "2" }, text: "x".repeat(20_001) }],
		["宛先のない入力", { text: "x" }],
		["知らない種類の宛先", { to: { kind: "no_reply", origin: "x" }, text: "x" }],
	])("%sを送る前に拒否する", async (_label, input) => {
		const send = vi.fn<SessionMessenger["send"]>();

		await expect(execute(send, input)).resolves.toMatchObject({ isError: true });
		expect(send).not.toHaveBeenCalled();
	});
});

async function execute(send: SessionMessenger["send"], input: unknown) {
	const [tool] = createToolSet(
		[createSessionMessageToolProvider({ send })],
		createRecordingLogger(),
	).bind({ ownerId: "owner-1", origin });
	if (tool === undefined) throw new Error("session_message is missing");
	return await tool.execute(input, new AbortController().signal);
}
