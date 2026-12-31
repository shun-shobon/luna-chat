import { describe, expect, it, vi } from "vitest";

import type {
	AcceptedConversationEvent,
	ConversationSession,
} from "../../conversation/domain/conversation-session";
import type { ToolOrigin } from "../../tool/domain/tool";
import type { SessionStopped } from "../domain/session-event";
import type { ConversationAddressPort } from "../ports/conversation-address-port";
import type { WorkerMailboxPort } from "../ports/worker-mailbox-port";
import { SessionMessenger } from "./session-messenger";

const NOW = "2026-12-31T00:00:00.000Z";

const channel: ConversationSession = { key: "discord:channel:2", source: "discord", context: null };
const dm: ConversationSession = { key: "discord:dm:3", source: "discord", context: null };
const http: ConversationSession = { key: "http:webhook", source: "http", context: null };

const channelAddress = { kind: "channel", channelId: "2" } as const;
const dmAddress = { kind: "dm_user", userId: "3" } as const;
const workerAddress = { kind: "worker", workerId: "w1" } as const;

const fromConversation = (session: ConversationSession) => ({
	origin: { kind: "conversation", session } as const satisfies ToolOrigin,
	ownerId: "owner-1",
});
const fromWorker = {
	origin: { kind: "worker", workerId: "w1" } as const satisfies ToolOrigin,
	ownerId: "owner-1",
};
const fromHeartbeat = {
	origin: {
		kind: "event",
		eventId: "e1",
		eventType: "system.heartbeat.fired.v1",
		eventSource: "system/heartbeat",
	} as const satisfies ToolOrigin,
	ownerId: "owner-1",
};

describe("SessionMessenger", () => {
	it("会話から会話へ、送り主の宛先を付けて届ける", async () => {
		const harness = createHarness();

		await harness.messenger.send(fromConversation(channel), dmAddress, "確認して");

		expect(harness.accept).toHaveBeenCalledExactlyOnceWith({
			session: dm,
			event: {
				id: "id-1",
				type: "luna.session.message.v1",
				source: "luna/session",
				subject: channel.key,
				occurredAt: NOW,
				data: { from: channelAddress, workerTitle: null, text: "確認して" },
			},
		});
		expect(harness.workers.recordSent).not.toHaveBeenCalled();
	});

	it.each([
		["イベント実行", fromHeartbeat, "system.heartbeat.fired.v1"],
		["宛先で表せない会話", fromConversation(http), "http:webhook"],
	])("%sからのメッセージは、返事を送れない送り主として届ける", async (_label, caller, origin) => {
		const harness = createHarness();

		await harness.messenger.send(caller, dmAddress, "知らせ");

		expect(harness.accept.mock.calls[0]?.[0].event).toMatchObject({
			subject: origin,
			data: { from: { kind: "no_reply", origin } },
		});
	});

	it("作業エージェントから会話へ、タイトルを付けて届け、送ったことを記録する", async () => {
		const harness = createHarness();

		await harness.messenger.send(fromWorker, channelAddress, "終わった");

		expect(harness.accept.mock.calls[0]?.[0]).toMatchObject({
			session: channel,
			event: { subject: "worker:w1", data: { from: workerAddress, workerTitle: "調査" } },
		});
		expect(harness.workers.recordSent).toHaveBeenCalledExactlyOnceWith(
			fromWorker,
			expect.objectContaining({
				text: "終わった",
				to: { label: channel.key, address: channelAddress },
			}),
		);
	});

	it("作業エージェント宛てのメッセージを、その受け口へ渡す", async () => {
		const harness = createHarness();

		await harness.messenger.send(fromConversation(channel), workerAddress, "続けて");

		expect(harness.workers.receive).toHaveBeenCalledExactlyOnceWith("w1", {
			id: "id-1",
			from: { label: channel.key, address: channelAddress },
			workerTitle: null,
			text: "続けて",
			sentAt: NOW,
		});
		expect(harness.accept).not.toHaveBeenCalled();
	});

	it.each([
		["会話", fromConversation(channel), channelAddress],
		["作業エージェント", fromWorker, workerAddress],
	])("%sは自分自身に送れない", async (_label, caller, to) => {
		const harness = createHarness();

		await expect(harness.messenger.send(caller, to, "x")).rejects.toThrow("to itself");
		expect(harness.accept).not.toHaveBeenCalled();
		expect(harness.workers.receive).not.toHaveBeenCalled();
	});

	it("宛先を解決する間に止められた作業エージェントからは届けない", async () => {
		const harness = createHarness();
		harness.workers.titleOfCaller.mockImplementation(() => {
			throw new Error("Worker w1 is not running in this session");
		});

		await expect(harness.messenger.send(fromWorker, dmAddress, "x")).rejects.toThrow("not running");
		expect(harness.accept).not.toHaveBeenCalled();
	});

	it("受付を止めた会話への送信は失敗にし、送ったことにしない", async () => {
		const harness = createHarness();
		harness.accept.mockReturnValue(false);

		await expect(harness.messenger.send(fromWorker, dmAddress, "x")).rejects.toThrow(
			"intake is stopped",
		);
		expect(harness.workers.recordSent).not.toHaveBeenCalled();
	});

	it("宛先の解決の失敗をそのまま返す", async () => {
		const harness = createHarness();
		harness.resolve.mockRejectedValue(new Error("Unknown Channel"));

		await expect(harness.messenger.send(fromConversation(dm), channelAddress, "x")).rejects.toThrow(
			"Unknown Channel",
		);
	});

	it("停止の通知を会話と作業エージェントへ届ける", async () => {
		const harness = createHarness();
		const stopped: SessionStopped = {
			worker: { kind: "worker", workerId: "w9" },
			workerTitle: "調査",
			reason: "finished",
			detail: null,
			lastText: "見つからなかった",
			messages: ["調べて"],
		};
		const worker = { label: "worker:w9", address: { kind: "worker", workerId: "w9" } } as const;

		await harness.messenger.notifyStopped(dmAddress, worker, stopped);
		await harness.messenger.notifyStopped(workerAddress, worker, stopped);

		expect(harness.accept).toHaveBeenCalledExactlyOnceWith({
			session: dm,
			event: {
				id: "id-1",
				type: "luna.session.stopped.v1",
				source: "luna/session",
				subject: "worker:w9",
				occurredAt: NOW,
				data: stopped,
			},
		});
		expect(harness.workers.receiveStopped).toHaveBeenCalledExactlyOnceWith(
			"w1",
			expect.objectContaining({ id: "id-2", data: stopped }),
		);
	});
});

function createHarness() {
	const accept = vi.fn((_input: AcceptedConversationEvent) => true);
	const resolve = vi.fn<ConversationAddressPort["resolve"]>(async (address) =>
		address.kind === "channel" ? channel : dm,
	);
	const workers = {
		titleOfCaller: vi.fn<WorkerMailboxPort["titleOfCaller"]>(() => "調査"),
		receive: vi.fn<WorkerMailboxPort["receive"]>(async () => undefined),
		receiveStopped: vi.fn<WorkerMailboxPort["receiveStopped"]>(),
		recordSent: vi.fn<WorkerMailboxPort["recordSent"]>(),
	};
	let idCount = 0;
	const messenger = new SessionMessenger({
		addresses: {
			resolve,
			addressOf: (session) => {
				if (session.key === channel.key) return channelAddress;
				return session.key === dm.key ? dmAddress : undefined;
			},
		},
		conversation: { accept },
		createId: () => `id-${String(++idCount)}`,
		now: () => new Date(NOW),
		workers,
	});
	return { accept, messenger, resolve, workers };
}
