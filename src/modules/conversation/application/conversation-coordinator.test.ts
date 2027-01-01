import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import { formatLocalDate } from "../../../shared/local-date";
import type {
	AgentInputMessage,
	AgentRunResult,
	AgentSession,
	AgentSessionPhase,
	ModelSelection,
} from "../../agent/ports/outbound/agent-session-port";
import { createFakeBackground } from "../../agent/testing/fake-background";
import type { FakeBackground } from "../../agent/testing/fake-background";
import type { LunaEvent } from "../../event/domain/luna-event";
import { toEventMessage } from "../../event/ports/event-message";
import type { LogEntry, LoggerPort } from "../../observability/ports/logger-port";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type {
	OpenAgentSession,
	RestoreAgentSession,
} from "../../tool/ports/agent-session-factory-port";
import type { ConversationSession } from "../domain/conversation-session";
import type { MemoryFileChange } from "../domain/memory-file-change";
import type { UserNotes } from "../domain/user-notes";
import type { ConversationHistoryPort } from "../ports/conversation-history-port";
import type { OpenConversation, StoppedConversations } from "../ports/conversation-state-port";
import type { ConversationWorkerBoardPort } from "../ports/conversation-worker-board-port";
import { ConversationCoordinator } from "./conversation-coordinator";

const session: ConversationSession = {
	key: "discord:guild_channel:300:200",
	source: "discord/main",
	context: { kind: "guild_channel", guildId: "300", channelId: "200" },
};
const otherSession: ConversationSession = {
	key: "discord:guild_channel:300:201",
	source: "discord/main",
	context: { kind: "guild_channel", guildId: "300", channelId: "201" },
};
const COMPLETED: AgentRunResult = { status: "completed", finalText: null };
const SOL: ModelSelection = { provider: "openai-codex", model: "gpt-6-sol", thinking: "medium" };
const ASTRA: ModelSelection = { provider: "openai-codex", model: "gpt-6-astra", thinking: "high" };

afterEach(() => {
	vi.useRealTimers();
});

describe("ConversationCoordinator", () => {
	describe("声の短いやり取りなど、軽い会話", () => {
		it("集約を待たずに実行し、作業一覧と記憶の変化を添えず、記憶を保存せずに閉じる", async () => {
			const harness = createHarness({ isLightweight: true, sessionMemoryEnabled: true });
			harness.memoryChanges.push({ file: "MEMORY.md", added: ["a"], removed: [] });

			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(0);
			expect(harness.runs[0]?.messages.map((message) => message.kind)).toEqual(["discord_message"]);
			harness.finishRun(0);
			await harness.flush();
			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(0);
			expect(harness.runs[1]?.messages.map((message) => message.kind)).toEqual(["discord_message"]);
			harness.finishRun(1);
			await harness.advance(1_000);

			expect(harness.runs).toHaveLength(2);
			expect(harness.calls).toContain("close:session-1");
		});
	});

	describe("入力より先の用意", () => {
		it("セッションを開いて次の実行を用意し、届いた入力をそのセッションで実行する", async () => {
			const harness = createHarness({ isLightweight: true });

			harness.coordinator.prepare(session);
			await harness.flush();
			expect(harness.runs).toHaveLength(0);
			expect(harness.sessions[0]?.prepare).toHaveBeenCalledOnce();
			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(0);

			expect(harness.openSession).toHaveBeenCalledOnce();
			expect(harness.runs.map((run) => run.sessionId)).toEqual(["session-1"]);
		});

		it("開いている途中に届いた入力は、開き終えたらすぐに実行する", async () => {
			const harness = createHarness({ isLightweight: true });
			const opening = Promise.withResolvers<undefined>();
			harness.openSession.mockImplementationOnce(async (origin) => {
				await opening.promise;
				return harness.createSession(origin);
			});

			harness.coordinator.prepare(session);
			await harness.flush();
			harness.accept("100", "2026-07-23T00:00:00.000Z");
			harness.coordinator.prepare(session);
			await harness.flush();
			opening.resolve(undefined);
			await harness.flush();

			expect(harness.openSession).toHaveBeenCalledOnce();
			expect(harness.runs).toHaveLength(1);
		});

		it("入力が届かなければ、用意したセッションを短い期限で閉じる", async () => {
			const harness = createHarness({ isLightweight: true, sessionMemoryEnabled: true });

			harness.coordinator.prepare(session);
			await harness.advance(499);
			expect(harness.calls).not.toContain("close:session-1");
			await harness.advance(1);

			expect(harness.calls).toContain("close:session-1");
			expect(harness.runs).toHaveLength(0);
			expect(harness.coordinator.hasSession(session.key)).toBe(false);
		});

		it("待機中のセッションには用意だけを頼み、実行中なら何もしない", async () => {
			const harness = createHarness({ isLightweight: true });
			await harness.startFirstRun("100");

			harness.coordinator.prepare(session);
			await harness.flush();
			expect(harness.sessions[0]?.prepare).not.toHaveBeenCalled();
			harness.finishRun(0);
			await harness.flush();
			harness.coordinator.prepare(session);
			await harness.flush();

			expect(harness.sessions[0]?.prepare).toHaveBeenCalledOnce();
			expect(harness.openSession).toHaveBeenCalledOnce();
		});

		it("開けなければ記録し、次の入力で開き直す", async () => {
			const harness = createHarness({ isLightweight: true });
			harness.openSession.mockRejectedValueOnce(new Error("HA is down"));

			harness.coordinator.prepare(session);
			await harness.flush();
			expect(harness.logs).toContainEqual(operationFailed("session/prepare"));
			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(0);

			expect(harness.runs).toHaveLength(1);
		});

		it("開いている途中や用意した後に停止しても、実行せずに閉じ終える", async () => {
			const harness = createHarness({ isLightweight: true });
			const opening = Promise.withResolvers<undefined>();
			harness.openSession.mockImplementationOnce(async (origin) => {
				await opening.promise;
				return harness.createSession(origin);
			});
			harness.coordinator.prepare(session);
			harness.coordinator.prepare(otherSession);
			await harness.flush();

			const draining = harness.coordinator.drain();
			await harness.flush();
			opening.resolve(undefined);
			await draining;
			harness.coordinator.prepare(session);
			await harness.flush();

			expect(harness.calls.filter((call) => call.startsWith("close:"))).toHaveLength(2);
			expect(harness.openSession).toHaveBeenCalledTimes(2);
			expect(harness.runs).toHaveLength(0);
		});
	});

	describe("受付", () => {
		it("受理した入力にtrue、intake停止後の入力と操作にfalseを返す", async () => {
			const harness = createHarness();

			expect(harness.accept("100", "2026-07-23T00:00:00.000Z")).toBe(true);
			harness.coordinator.stopIntake();

			expect(harness.accept("101", "2026-07-23T00:00:01.000Z")).toBe(false);
			expect(harness.coordinator.configure(session, SOL)).toBe(false);
			expect(harness.coordinator.endSession(session.key)).toBe(false);
		});

		it("すぐに渡す入力は、debounceを待たずに実行を始める", async () => {
			const isImmediate = vi.fn((input: LunaEvent) => input.id === "100");
			const harness = createHarness({ isImmediate });

			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(0);

			expect(isImmediate).toHaveBeenCalledWith(event("100", "2026-07-23T00:00:00.000Z"));
			expect(harness.openSession).toHaveBeenCalledOnce();
		});

		it("debounce中にすぐに渡す入力が届いたら、待っていた入力とまとめてすぐに実行する", async () => {
			const harness = createHarness({ isImmediate: (input) => input.id === "101" });

			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(50);
			expect(harness.openSession).not.toHaveBeenCalled();
			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(0);

			expect(harness.openSession).toHaveBeenCalledOnce();
			expect(harness.runs[0]?.messages.map((message) => message.kind)).toEqual([
				"discord_message",
				"discord_message",
				"worker_board",
			]);
		});

		it("設定が変わると、動いている待機は始めた時の長さで終え、次の待機から新しい長さを使う", async () => {
			const harness = createHarness();

			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(0);
			harness.settings.debounceMs = 300;
			await harness.advance(100);
			expect(harness.openSession).toHaveBeenCalledOnce();
			harness.finishRun(0);
			await harness.flush();

			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(299);
			expect(harness.runs).toHaveLength(1);
			await harness.advance(1);
			expect(harness.runs).toHaveLength(2);
		});

		it("すぐに渡す入力は、誰かの入力中でも待たずに実行を始める", async () => {
			const harness = createHarness({ isImmediate: () => true });

			harness.coordinator.typing(session, "400");
			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(0);

			expect(harness.openSession).toHaveBeenCalledOnce();
		});

		it("受け付けた入力・初回コンテキスト・記憶したIDに関する入力だけを、新着と同じく実行へ渡す", async () => {
			const fetchBefore = vi.fn<ConversationHistoryPort["fetchBefore"]>(async () => [
				event("90", "2026-07-22T23:59:00.000Z"),
			]);
			const harness = createHarness({ history: { fetchBefore } });
			await harness.startFirstRun("100");
			harness.coordinator.remember(session.key, "110");
			harness.finishRun(0);
			await harness.flush();

			for (const [id, targetId] of [
				["f-1", "100"],
				["f-2", "90"],
				["f-3", "110"],
				["f-4", "999"],
			] as const) {
				harness.coordinator.acceptFollowUp({ session, event: followUp(id) }, targetId);
			}
			harness.coordinator.acceptFollowUp({ session: otherSession, event: followUp("f-5") }, "100");
			harness.coordinator.remember(otherSession.key, "100");
			await harness.advance(100);

			expect(harness.runs[1]?.messages).toEqual([
				toEventMessage(followUp("f-1")),
				toEventMessage(followUp("f-2")),
				toEventMessage(followUp("f-3")),
			]);
			expect(harness.coordinator.hasSession(otherSession.key)).toBe(false);
			expect(harness.openSession).toHaveBeenCalledOnce();
		});

		it("終了処理中のセッションには関連する入力を渡さず、閉じたセッションのIDは次のセッションへ引き継がない", async () => {
			const harness = createHarness({ sessionMemoryEnabled: true });
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();
			await harness.advance(1_000);

			harness.accept("101", "2026-07-23T00:00:01.000Z");
			harness.coordinator.acceptFollowUp({ session, event: followUp("f-1") }, "100");
			harness.finishRun(1);
			await harness.flush();
			expect(harness.runs[2]?.messages).toEqual([
				eventMessage(event("101", "2026-07-23T00:00:01.000Z")),
				{ kind: "worker_board", text: JSON.stringify([{ id: "worker-1", status: "running" }]) },
			]);
			harness.finishRun(2);
			await harness.flush();

			harness.coordinator.acceptFollowUp({ session, event: followUp("f-2") }, "100");
			harness.coordinator.acceptFollowUp({ session, event: followUp("f-3") }, "101");
			await harness.advance(100);

			expect(harness.runs).toHaveLength(4);
			expect(harness.runs[3]?.messages[0]).toEqual(toEventMessage(followUp("f-3")));
		});

		it("debounce後にhistoryとoccurredAt・id順のbatch、作業エージェントの一覧を新しいセッションへ渡す", async () => {
			const historyEvent = event("90", "2026-07-23T00:00:00.000Z");
			const fetchBefore = vi.fn<ConversationHistoryPort["fetchBefore"]>(async () => [
				event("101", "2026-07-23T00:00:02.000Z"),
				historyEvent,
			]);
			const harness = createHarness({ history: { fetchBefore } });

			harness.accept("102", "2026-07-23T09:00:01.000+09:00");
			harness.accept("101", "2026-07-23T00:00:02.000Z");
			harness.accept("100", "2026-07-23T09:00:02.000+09:00");
			await harness.advance(99);
			expect(harness.openSession).not.toHaveBeenCalled();
			await harness.advance(1);

			expect(harness.openSession).toHaveBeenCalledExactlyOnceWith(
				{ kind: "conversation", session },
				undefined,
			);
			expect(fetchBefore).toHaveBeenCalledWith(
				session,
				event("102", "2026-07-23T09:00:01.000+09:00"),
				20,
			);
			expect(harness.recent).toHaveBeenCalledOnce();
			expect(harness.runs[0]?.messages).toEqual([
				{ kind: "history", text: JSON.stringify([historyEvent]) },
				eventMessage(event("102", "2026-07-23T09:00:01.000+09:00")),
				eventMessage(event("100", "2026-07-23T09:00:02.000+09:00")),
				eventMessage(event("101", "2026-07-23T00:00:02.000Z")),
				{ kind: "worker_board", text: JSON.stringify([{ id: "worker-1", status: "running" }]) },
			]);
		});

		it("一覧は初回と作業の開始・更新・停止・除外の時だけ全件を渡す", async () => {
			const harness = createHarness();
			const started = { workerId: "w", running: true, lastMessage: null };
			const updated = { ...started, lastMessage: { text: "中間報告" } };
			const stopped = { ...updated, running: false };
			const other = { workerId: "other", running: true };
			const boards = [
				[],
				[],
				[started, other],
				[{ ...started }, other],
				[updated, other],
				[stopped, other],
				[],
				[],
			];
			for (const [index, board] of boards.entries()) {
				harness.recent.mockReturnValue(board);
				harness.accept(String(100 + index), "2026-07-23T00:00:00.000Z");
				await harness.advance(100);
				harness.finishRun(index);
				await harness.flush();
			}

			expect(
				harness.runs.map(
					({ messages }) => messages.find(({ kind }) => kind === "worker_board")?.text,
				),
			).toEqual([
				"[]",
				undefined,
				JSON.stringify([started, other]),
				undefined,
				JSON.stringify([updated, other]),
				JSON.stringify([stopped, other]),
				"[]",
				undefined,
			]);
		});

		it("debounce中の新着でdebounceを延長する", async () => {
			const harness = createHarness();

			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(80);
			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(99);
			expect(harness.openSession).not.toHaveBeenCalled();
			await harness.advance(1);

			expect(
				harness.runs[0]?.messages.filter((message) => message.kind === "discord_message"),
			).toHaveLength(2);
		});

		it("初回履歴が空ならhistory入力を省き、取得に失敗したら記録して履歴なしで始める", async () => {
			const failure = new Error("history failed");
			const history: ConversationHistoryPort = {
				fetchBefore: vi.fn<ConversationHistoryPort["fetchBefore"]>(async () => {
					throw failure;
				}),
			};
			const harness = createHarness({ history });

			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(100);

			expect(harness.runs[0]?.messages.map((message) => message.kind)).toEqual([
				"discord_message",
				"worker_board",
			]);
			expect(harness.logs).toContainEqual(operationFailed("history/fetch", failure));
		});

		it("最初のイベントより前に始まったtypingが途切れるまでbatchを待つ", async () => {
			const harness = createHarness();

			harness.coordinator.typing(session, "400");
			expect(harness.coordinator.hasSession(session.key)).toBe(false);
			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(80);
			harness.coordinator.typing(session, "400");
			await harness.advance(20);
			expect(harness.openSession).not.toHaveBeenCalled();
			await harness.advance(30);

			expect(harness.openSession).toHaveBeenCalledOnce();
		});

		it("typingだけでイベントが来なければセッションを作らずに片付ける", async () => {
			const harness = createHarness();

			harness.coordinator.typing(session, "400");
			await harness.advance(50);

			expect(harness.coordinator.snapshot()).toEqual([]);
			expect(vi.getTimerCount()).toBe(0);
			expect(harness.openSession).not.toHaveBeenCalled();
		});
	});

	describe("実行中の新着", () => {
		it("実行中の投稿を受信順に一件ずつsteerし、完了時にbatchと合わせて成功を通知する", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");

			harness.accept("101", "2026-07-23T00:00:01.000Z");
			harness.accept("102", "2026-07-23T00:00:02.000Z");
			await harness.flush();

			expect(harness.sessions[0]?.steer.mock.calls).toEqual([
				[eventMessage(event("101", "2026-07-23T00:00:01.000Z"))],
				[eventMessage(event("102", "2026-07-23T00:00:02.000Z"))],
			]);
			expect(harness.onBatchSettled).not.toHaveBeenCalled();
			harness.finishRun(0);
			await harness.flush();

			expect(harness.onBatchSettled).toHaveBeenCalledExactlyOnceWith(["100", "101", "102"], true);
			expect(harness.runs).toHaveLength(1);
		});

		it("セッションを開いている間の新着は、最初の実行の完了後に同じセッションで続けて実行する", async () => {
			const harness = createHarness();
			const opening = createDeferred<void>();
			harness.openSession.mockImplementationOnce(async (origin, model) => {
				await opening.promise;
				return harness.createSession(origin, model);
			});
			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(100);

			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.flush();
			expect(harness.coordinator.snapshot()).toMatchObject([{ phase: "opening", queuedEvents: 2 }]);
			opening.resolve();
			await harness.flush();
			expect(harness.runs).toHaveLength(1);
			harness.finishRun(0);
			await harness.flush();

			expect(harness.runs[1]).toEqual({
				sessionId: "session-1",
				messages: [eventMessage(event("101", "2026-07-23T00:00:01.000Z"))],
			});
			expect(harness.openSession).toHaveBeenCalledOnce();
		});

		it("実行の完了ごとにツールを解放し、セッションは開いたままidleにする", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");

			harness.finishRun(0);
			await harness.flush();

			expect(harness.releaseTools).toHaveBeenCalledWith("owner-1");
			expect(harness.sessions[0]?.close).not.toHaveBeenCalled();
			expect(harness.coordinator.snapshot()).toMatchObject([{ phase: "idle" }]);
		});
	});

	describe("バックグラウンド実行", () => {
		it("残っている間はidle期限を数えず、完了通知を受けたら一覧に変化がなくても同じセッションで実行する", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");
			harness.sessions[0]?.background.start();
			harness.finishRun(0);
			await harness.flush();

			await harness.advance(5_000);
			expect(harness.sessions[0]?.close).not.toHaveBeenCalled();
			expect(harness.coordinator.snapshot()).toMatchObject([
				{ phase: "idle", idleDeadlineAt: null },
			]);

			harness.sessions[0]?.background.settle(true);
			await harness.flush();
			expect(harness.runs[1]).toEqual({ sessionId: "session-1", messages: [] });
			harness.finishRun(1);
			await harness.flush();

			await harness.advance(999);
			expect(harness.sessions[0]?.close).not.toHaveBeenCalled();
			await harness.advance(1);
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
		});

		it("通知なしにすべて止まったらidle期限を数え始める", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");
			harness.sessions[0]?.background.start();
			harness.finishRun(0);
			await harness.flush();

			harness.sessions[0]?.background.settle(false);
			await harness.flush();
			await harness.advance(999);
			expect(harness.sessions[0]?.close).not.toHaveBeenCalled();
			await harness.advance(1);

			expect(harness.runs).toHaveLength(1);
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
		});

		it("待っている間の新着を先に処理し、その実行中に届いた通知は実行の完了後に続けて渡す", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");
			harness.sessions[0]?.background.start();
			harness.finishRun(0);
			await harness.flush();

			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(100);
			expect(harness.runs[1]?.messages[0]?.kind).toBe("discord_message");
			harness.sessions[0]?.background.settle(true);
			await harness.flush();
			expect(harness.runs).toHaveLength(2);

			harness.recent.mockReturnValue([]);
			harness.finishRun(1);
			await harness.flush();
			expect(harness.runs[2]).toEqual({
				sessionId: "session-1",
				messages: [{ kind: "worker_board", text: "[]" }],
			});
		});

		it("終了要求では記憶保存の前に止める", async () => {
			const harness = createHarness({ sessionMemoryEnabled: true });
			await harness.startFirstRun("100");
			harness.sessions[0]?.background.start();
			harness.finishRun(0);
			await harness.flush();

			expect(harness.coordinator.endSession(session.key)).toBe(true);
			await harness.flush();

			expect(harness.sessions[0]?.stopBackground).toHaveBeenCalledOnce();
			expect(harness.runs[1]?.messages[0]?.kind).toBe("session_end");
			harness.finishRun(1);
			await harness.flush();
			expect(harness.runs).toHaveLength(2);
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
		});
	});

	describe("アイドル終了と記憶保存", () => {
		it("idle期限で同じセッションに記憶保存を実行し、完了後に閉じて一覧から外す", async () => {
			const harness = createHarness({ sessionMemoryEnabled: true });
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();

			await harness.advance(999);
			expect(harness.runs).toHaveLength(1);
			await harness.advance(1);

			expect(harness.runs[1]).toEqual({
				sessionId: "session-1",
				messages: [
					{
						kind: "session_end",
						text: JSON.stringify({ date: formatLocalDate(new Date()), sessionId: "session-1" }),
					},
				],
			});
			expect(harness.coordinator.snapshot()).toMatchObject([
				{ phase: "running", purpose: "session_memory" },
			]);
			harness.finishRun(1);
			await harness.flush();

			expect(harness.calls).toEqual([
				"release:owner-1",
				"release:owner-1",
				"release:owner-1",
				"close:session-1",
			]);
			expect(harness.coordinator.snapshot()).toEqual([]);
			expect(harness.coordinator.hasSession(session.key)).toBe(false);
		});

		it("記憶保存が無効ならidle期限で記憶保存せずに閉じる", async () => {
			const harness = createHarness({ sessionMemoryEnabled: false });
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();

			await harness.advance(1_000);

			expect(harness.runs).toHaveLength(1);
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(harness.coordinator.snapshot()).toEqual([]);
		});

		it("idle中の新着でidle期限を取り消し、次の実行の完了後から待ち直す", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();

			await harness.advance(900);
			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(100);
			expect(harness.runs).toHaveLength(2);
			expect(harness.runs[1]?.sessionId).toBe("session-1");
			await harness.advance(5_000);
			expect(harness.sessions[0]?.close).not.toHaveBeenCalled();
			harness.finishRun(1);
			await harness.flush();

			await harness.advance(999);
			expect(harness.sessions[0]?.close).not.toHaveBeenCalled();
			await harness.advance(1);
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
		});

		it("記憶保存の実行中の新着を、閉じた後の新しいセッションへ渡す", async () => {
			const harness = createHarness({ sessionMemoryEnabled: true });
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();
			await harness.advance(1_000);

			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.flush();
			expect(harness.sessions[0]?.steer).not.toHaveBeenCalled();
			expect(harness.coordinator.configure(session, SOL)).toBe(false);
			harness.finishRun(1);
			await harness.flush();

			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(harness.openSession).toHaveBeenCalledTimes(2);
			expect(harness.runs[2]?.sessionId).toBe("session-2");
			expect(harness.runs[2]?.messages[0]).toEqual(
				eventMessage(event("101", "2026-07-23T00:00:01.000Z")),
			);
		});

		it("記憶保存の失敗を記録して閉じる", async () => {
			const harness = createHarness({ sessionMemoryEnabled: true });
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();
			await harness.advance(1_000);

			harness.finishRun(1, { status: "failed", reason: "fatal", message: "boom" });
			await harness.flush();

			expect(harness.logs).toContainEqual(operationFailed("session/run"));
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(harness.coordinator.snapshot()).toEqual([]);
		});
	});

	describe("途中の記憶の保存", () => {
		const checkpoint = (sessionId: string): AgentInputMessage => ({
			kind: "memory_checkpoint",
			text: JSON.stringify({ date: formatLocalDate(new Date()), sessionId }),
		});

		it("前回の保存から間隔が経ち、アイドルが続いたら保存し、アイドルの期限は延ばさない", async () => {
			const harness = createHarness({
				sessionMemoryEnabled: true,
				memoryCheckpoint: { intervalMs: 500, idleMs: 300 },
			});
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();

			await harness.advance(499);
			expect(harness.runs).toHaveLength(1);
			await harness.advance(1);
			expect(harness.runs[1]).toEqual({
				sessionId: "session-1",
				messages: [checkpoint("session-1")],
			});
			expect(harness.coordinator.snapshot()).toMatchObject([
				{ phase: "running", purpose: "memory_checkpoint" },
			]);

			harness.finishRun(1);
			await harness.flush();
			expect(harness.coordinator.snapshot()).toMatchObject([
				{ phase: "idle", idleDeadlineAt: "2026-07-23T00:00:01.100Z" },
			]);
			await harness.advance(500);

			// 保存の後に会話がないため、閉じる時の保存はしない。
			expect(harness.runs).toHaveLength(2);
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(harness.memory.forget).toHaveBeenCalledExactlyOnceWith("session-1");
		});

		it("アイドルが続く前に新着が来たら保存せず、会話が止んでから保存する", async () => {
			const harness = createHarness({
				sessionMemoryEnabled: true,
				memoryCheckpoint: { intervalMs: 0, idleMs: 300 },
			});
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();

			await harness.advance(200);
			harness.accept("101", "2026-07-23T00:00:00.300Z");
			await harness.advance(100);
			expect(harness.runs[1]?.messages[0]?.kind).toBe("discord_message");
			harness.finishRun(1);
			await harness.flush();

			await harness.advance(299);
			expect(harness.runs).toHaveLength(2);
			await harness.advance(1);
			expect(harness.runs[2]?.messages).toEqual([checkpoint("session-1")]);
		});

		it("保存中の新着は保存の後で会話として渡し、閉じる時にはその後の分を保存する", async () => {
			const harness = createHarness({
				sessionMemoryEnabled: true,
				memoryCheckpoint: { intervalMs: 0, idleMs: 300 },
			});
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();
			await harness.advance(300);
			expect(harness.runs[1]?.messages).toEqual([checkpoint("session-1")]);

			harness.accept("101", "2026-07-23T00:00:00.500Z");
			await harness.flush();
			expect(harness.sessions[0]?.steer).not.toHaveBeenCalled();
			harness.finishRun(1);
			await harness.flush();
			expect(harness.runs[2]?.messages[0]).toEqual(
				eventMessage(event("101", "2026-07-23T00:00:00.500Z")),
			);

			harness.finishRun(2);
			await harness.flush();
			expect(harness.coordinator.endSession(session.key)).toBe(true);
			await harness.flush();
			expect(harness.runs[3]?.messages[0]?.kind).toBe("session_end");
		});

		it("保存を終えた後の新着は、アイドルの期限を待たずに同じセッションで会話として渡す", async () => {
			const harness = createHarness({
				sessionMemoryEnabled: true,
				memoryCheckpoint: { intervalMs: 0, idleMs: 300 },
			});
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();
			await harness.advance(300);
			harness.finishRun(1);
			await harness.flush();

			harness.accept("101", "2026-07-23T00:00:00.500Z");
			await harness.advance(100);

			expect(harness.runs[2]).toEqual({
				sessionId: "session-1",
				messages: expect.arrayContaining([eventMessage(event("101", "2026-07-23T00:00:00.500Z"))]),
			});
			expect(harness.coordinator.snapshot()).toMatchObject([
				{ phase: "running", purpose: "conversation" },
			]);
		});

		it("アイドルの期限までに間隔が経たなければ、閉じる時の保存に任せる", async () => {
			const harness = createHarness({
				sessionMemoryEnabled: true,
				memoryCheckpoint: { intervalMs: 2_000, idleMs: 300 },
			});
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();

			await harness.advance(1_000);

			expect(harness.runs.map((run) => run.messages[0]?.kind)).toEqual([
				"discord_message",
				"session_end",
			]);
		});

		it("記憶保存が無効なら途中でも保存しない", async () => {
			const harness = createHarness({
				sessionMemoryEnabled: false,
				memoryCheckpoint: { intervalMs: 0, idleMs: 300 },
			});
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();

			await harness.advance(1_000);

			expect(harness.runs).toHaveLength(1);
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
		});
	});

	describe("記憶ファイルの変化", () => {
		const change: MemoryFileChange = { file: "MEMORY.md", added: ["- 新しい"], removed: [] };
		const changed: AgentInputMessage = {
			kind: "memory_changed",
			text: JSON.stringify({ files: [change] }),
		};

		it("開いているセッションへの次の入力の前に、変わった分を添える", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");
			expect(harness.memory.changesFor).not.toHaveBeenCalled();
			harness.finishRun(0);
			await harness.flush();

			harness.memoryChanges.push(change);
			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(100);

			expect(harness.memory.changesFor).toHaveBeenCalledWith("session-1");
			expect(harness.runs[1]?.messages.slice(0, 2)).toEqual([
				changed,
				eventMessage(event("101", "2026-07-23T00:00:01.000Z")),
			]);
		});

		it("実行中の新着では、新着の前にsteerする", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");

			harness.memoryChanges.push(change);
			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.flush();

			expect(harness.sessions[0]?.steer.mock.calls).toEqual([
				[changed],
				[eventMessage(event("101", "2026-07-23T00:00:01.000Z"))],
			]);
		});

		it("変わっていなければ何も添えない", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();

			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(100);

			expect(harness.runs[1]?.messages[0]).toEqual(
				eventMessage(event("101", "2026-07-23T00:00:01.000Z")),
			);
		});

		it("読めなければ記録して、添えずに続ける", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();
			harness.memory.changesFor.mockImplementationOnce(() => {
				throw new Error("EACCES");
			});

			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(100);

			expect(harness.runs[1]?.messages[0]?.kind).toBe("discord_message");
			expect(harness.logs).toContainEqual(
				expect.objectContaining({
					event: "conversation.operation_failed",
					details: expect.objectContaining({ operation: "memory/read" }),
				}),
			);
		});
	});

	describe("話している人のメモ", () => {
		const notes: UserNotes = { userId: "by-100", file: "users/by-100.md", content: "- 猫が好き" };
		const notesMessage: AgentInputMessage = {
			kind: "user_notes",
			text: JSON.stringify({ notes: [notes] }),
		};

		it("新しいセッションでは、履歴の後、投稿の前に渡す", async () => {
			const harness = createHarness({
				history: { fetchBefore: vi.fn(async () => [event("90", "2026-07-22T23:59:00.000Z")]) },
			});
			harness.memory.notesFor.mockReturnValueOnce([notes]);

			harness.accept("100", "2026-07-23T00:00:00.000Z");
			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(100);

			// 履歴に出てくるだけの人の分は求めない。
			expect(harness.memory.notesFor).toHaveBeenCalledExactlyOnceWith("session-1", [
				"by-100",
				"by-101",
			]);
			expect(harness.runs[0]?.messages.map(({ kind }) => kind)).toEqual([
				"history",
				"user_notes",
				"discord_message",
				"discord_message",
				"worker_board",
			]);
			expect(harness.runs[0]?.messages[1]).toEqual(notesMessage);
		});

		it("開いているセッションの次の実行と、実行中の投稿では、記憶の変化の後に渡す", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");
			const change: MemoryFileChange = { file: "MEMORY.md", added: ["新しい行"], removed: [] };

			harness.memoryChanges.push(change);
			harness.memory.notesFor.mockReturnValueOnce([notes]);
			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.flush();
			expect(harness.sessions[0]?.steer.mock.calls.map(([message]) => message.kind)).toEqual([
				"memory_changed",
				"user_notes",
				"discord_message",
			]);

			harness.finishRun(0);
			await harness.flush();
			harness.memoryChanges.push(change);
			harness.memory.notesFor.mockReturnValueOnce([notes]);
			harness.accept("102", "2026-07-23T00:00:02.000Z");
			await harness.advance(100);
			expect(harness.runs[1]?.messages.map(({ kind }) => kind)).toEqual([
				"memory_changed",
				"user_notes",
				"discord_message",
			]);
		});

		it("読めなければ記録して、添えずに続ける", async () => {
			const harness = createHarness();
			const failure = new Error("EACCES");
			harness.memory.notesFor.mockImplementationOnce(() => {
				throw failure;
			});

			await harness.startFirstRun("100");

			expect(harness.runs[0]?.messages.map(({ kind }) => kind)).toEqual([
				"discord_message",
				"worker_board",
			]);
			expect(harness.logs).toContainEqual(operationFailed("memory/read_notes", failure));
		});
	});

	describe("/luna end", () => {
		it("セッションがなければ終了を受け付けない", () => {
			const harness = createHarness();

			expect(harness.coordinator.endSession(session.key)).toBe(false);
		});

		it("idle中の終了要求ですぐに記憶保存して閉じる", async () => {
			const harness = createHarness({ sessionMemoryEnabled: true });
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();

			expect(harness.coordinator.endSession(session.key)).toBe(true);
			await harness.flush();
			expect(harness.runs[1]?.messages[0]?.kind).toBe("session_end");
			harness.finishRun(1);
			await harness.flush();

			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(harness.coordinator.hasSession(session.key)).toBe(false);
		});

		it("実行中の終了要求は実行を中断せず、完了後に記憶保存し、新着は次のセッションへ渡す", async () => {
			const harness = createHarness({ sessionMemoryEnabled: true });
			await harness.startFirstRun("100");

			expect(harness.coordinator.endSession(session.key)).toBe(true);
			expect(harness.coordinator.configure(session, SOL)).toBe(false);
			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.flush();
			expect(harness.sessions[0]?.abort).not.toHaveBeenCalled();
			expect(harness.sessions[0]?.steer).not.toHaveBeenCalled();

			harness.finishRun(0);
			await harness.flush();
			expect(harness.runs[1]?.messages[0]?.kind).toBe("session_end");
			harness.finishRun(1);
			await harness.flush();

			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(harness.runs[2]?.sessionId).toBe("session-2");
			expect(harness.runs[2]?.messages[0]).toEqual(
				eventMessage(event("101", "2026-07-23T00:00:01.000Z")),
			);
			expect(harness.coordinator.configure(session, SOL)).toBe(true);
		});

		it("debounce中の終了要求でモデル設定を破棄し、待っていたbatchは既定のモデルで開いたセッションで処理する", async () => {
			const harness = createHarness();
			harness.coordinator.configure(session, SOL);
			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.flush();

			expect(harness.coordinator.endSession(session.key)).toBe(true);
			await harness.flush();

			expect(harness.openSession).toHaveBeenCalledExactlyOnceWith(
				{ kind: "conversation", session },
				undefined,
			);
			expect(harness.runs[0]?.messages[0]).toEqual(
				eventMessage(event("100", "2026-07-23T00:00:00.000Z")),
			);
		});
	});

	describe("停止", () => {
		it("drainは実行中の実行を待ち、記憶保存して閉じてから返る", async () => {
			const harness = createHarness({ sessionMemoryEnabled: true });
			await harness.startFirstRun("100");

			let drained = false;
			const draining = harness.coordinator.drain().then(() => {
				drained = true;
			});
			await harness.flush();
			expect(harness.accept("101", "2026-07-23T00:00:01.000Z")).toBe(false);
			harness.finishRun(0);
			await harness.flush();
			expect(harness.runs[1]?.messages[0]?.kind).toBe("session_end");
			expect(drained).toBe(false);
			harness.finishRun(1);
			await draining;

			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(harness.sessions[0]?.abort).not.toHaveBeenCalled();
			expect(harness.coordinator.snapshot()).toEqual([]);
		});

		it("drainはidle期限前のセッションを記憶保存してから閉じる", async () => {
			const harness = createHarness({ sessionMemoryEnabled: true });
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();

			const draining = harness.coordinator.drain();
			await harness.flush();
			harness.finishRun(1);
			await draining;

			expect(harness.runs[1]?.messages[0]?.kind).toBe("session_end");
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
		});

		it("drainはdebounce中とtyping待ちのbatchもすぐ処理してから閉じる", async () => {
			const harness = createHarness({ sessionMemoryEnabled: false });
			harness.coordinator.typing(session, "400");
			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.flush();

			const draining = harness.coordinator.drain();
			await harness.flush();
			expect(harness.runs).toHaveLength(1);
			harness.finishRun(0);
			await draining;

			expect(harness.onBatchSettled).toHaveBeenCalledWith(["100"], true);
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(vi.getTimerCount()).toBe(0);
		});
	});

	describe("再起動をまたぐ会話", () => {
		const left: OpenConversation = {
			session,
			sessionId: "before",
			modelSettings: null,
			knownIds: ["90"],
		};
		const resumed = {
			kind: "conversation_resumed",
			text: JSON.stringify({
				id: "resumed-1",
				type: "luna.conversation.resumed.v1",
				source: "luna/conversation",
				subject: session.key,
				occurredAt: "2026-07-23T00:00:00.000Z",
				data: { stoppedAt: "2026-07-22T23:59:30.000Z" },
			}),
		};
		const resume = (harness: Harness, conversation: Partial<OpenConversation> = {}): void => {
			harness.coordinator.resume({
				stoppedAt: "2026-07-22T23:59:30.000Z",
				conversations: [{ ...left, ...conversation }],
			});
		};

		it("止める時は、待機中でも実行中でも、記憶を保存せずにすぐ閉じて会話を残す", async () => {
			const harness = createHarness({ isResumable: true, sessionMemoryEnabled: true });
			await harness.startFirstRun("100");
			harness.coordinator.configure(session, ASTRA);
			harness.coordinator.accept({
				session: otherSession,
				event: event("200", "2026-07-23T00:00:00Z"),
			});
			await harness.advance(100);
			harness.finishRun(1);
			await harness.flush();

			await harness.coordinator.drain();

			expect(harness.runs).toHaveLength(2);
			expect(harness.calls).toEqual(
				expect.arrayContaining(["release:owner-1", "close:session-1", "close:session-2"]),
			);
			expect(harness.saveStopped).toHaveBeenCalledExactlyOnceWith({
				stoppedAt: "2026-07-23T00:00:00.200Z",
				conversations: [
					{ session, sessionId: "session-1", modelSettings: ASTRA, knownIds: ["100"] },
					{ session: otherSession, sessionId: "session-2", modelSettings: null, knownIds: ["200"] },
				],
			});
			expect(harness.coordinator.snapshot()).toEqual([]);
			expect(vi.getTimerCount()).toBe(0);
		});

		it("入力を集めている間とセッションを開いている間に止めたら、セッションのない会話として残す", async () => {
			const harness = createHarness({ isResumable: true });
			const opening = createDeferred<void>();
			harness.openSession.mockImplementationOnce(async (origin, model) => {
				await opening.promise;
				return harness.createSession(origin, model);
			});
			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(100);
			harness.coordinator.accept({
				session: otherSession,
				event: event("200", "2026-07-23T00:00:00Z"),
			});

			await harness.coordinator.drain();
			opening.resolve();
			await harness.flush();

			expect(harness.saveStopped.mock.calls[0]?.[0].conversations).toEqual([
				{ session, sessionId: null, modelSettings: null, knownIds: ["100"] },
				{ session: otherSession, sessionId: null, modelSettings: null, knownIds: ["200"] },
			]);
			expect(harness.runs).toEqual([]);
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
		});

		it("閉じている途中の会話は、次へ渡す入力が待っている時だけ残す", async () => {
			const harness = createHarness({ isResumable: true });
			for (const [index, target] of [session, otherSession].entries()) {
				harness.coordinator.accept({
					session: target,
					event: event(String(index), "2026-07-23T00:00:00.000Z"),
				});
			}
			await harness.advance(100);
			const closing = createDeferred<void>();
			for (const opened of harness.sessions) {
				opened.close.mockImplementationOnce(async () => await closing.promise);
			}
			harness.finishRun(0);
			harness.finishRun(1);
			await harness.flush();
			await harness.advance(1_000);
			harness.accept("101", "2026-07-23T00:00:02.000Z");

			const draining = harness.coordinator.drain();
			closing.resolve();
			await draining;

			expect(harness.saveStopped.mock.calls[0]?.[0].conversations).toEqual([
				{ session, sessionId: null, modelSettings: null, knownIds: [] },
			]);
		});

		it("typingだけの会話と、再開できない会話は残さない", async () => {
			const typing = createHarness({ isResumable: true });
			typing.coordinator.typing(session, "400");
			await typing.coordinator.drain();
			expect(typing.saveStopped.mock.calls[0]?.[0].conversations).toEqual([]);

			const http = createHarness();
			await http.startFirstRun("100");
			const draining = http.coordinator.drain();
			await http.flush();
			http.finishRun(0);
			await draining;
			expect(http.saveStopped.mock.calls[0]?.[0].conversations).toEqual([]);
		});

		it("起動すると、同じセッションを開き直して再開を伝え、以後の入力も同じ会話として扱う", async () => {
			const harness = createHarness({ isResumable: true });

			resume(harness, { modelSettings: ASTRA });
			expect(harness.coordinator.hasSession(session.key)).toBe(true);
			await harness.flush();

			expect(harness.restoreSession).toHaveBeenCalledExactlyOnceWith(
				{ kind: "conversation", session },
				"before",
				ASTRA,
			);
			expect(harness.openSession).not.toHaveBeenCalled();
			expect(harness.runs).toEqual([
				{
					sessionId: "before",
					messages: [
						resumed,
						{ kind: "worker_board", text: JSON.stringify([{ id: "worker-1", status: "running" }]) },
					],
				},
			]);

			harness.coordinator.acceptFollowUp({ session, event: followUp("f-1") }, "90");
			await harness.flush();
			expect(harness.sessions[0]?.steer).toHaveBeenCalledWith(toEventMessage(followUp("f-1")));
		});

		it("セッションのなかった会話は、新しいセッションに初回履歴と再開を渡す", async () => {
			const previous = event("90", "2026-07-22T23:59:00.000Z");
			const harness = createHarness({
				isResumable: true,
				history: { fetchBefore: vi.fn(async () => [previous]) },
			});

			resume(harness, { sessionId: null });
			await harness.flush();

			expect(harness.restoreSession).not.toHaveBeenCalled();
			expect(harness.runs[0]?.messages.slice(0, 2)).toEqual([
				{ kind: "history", text: JSON.stringify([previous]) },
				resumed,
			]);
		});

		it.each([
			["記録がない", async () => undefined],
			[
				"記録が読めない",
				async () => {
					throw new Error("broken");
				},
			],
		])("%s時は記録し、新しいセッションで再開する", async (_label, restore) => {
			const harness = createHarness({ isResumable: true });
			harness.restoreSession.mockImplementationOnce(restore);

			resume(harness);
			await harness.flush();

			expect(harness.runs).toMatchObject([{ sessionId: "session-1" }]);
			expect(harness.logs).toContainEqual(
				expect.objectContaining({ event: "conversation.session_restore_failed", level: "warn" }),
			);
		});

		it("再開した会話が終わったら、次は新しいセッションを開く", async () => {
			const harness = createHarness({ isResumable: true });
			resume(harness);
			await harness.flush();
			harness.finishRun(0);
			await harness.flush();
			await harness.advance(1_000);

			harness.accept("100", "2026-07-23T00:00:02.000Z");
			await harness.advance(100);

			expect(harness.restoreSession).toHaveBeenCalledOnce();
			expect(harness.openSession).toHaveBeenCalledOnce();
		});

		it("開き直す前にまた止まっても、同じセッションを残す", async () => {
			const harness = createHarness({ isResumable: true });
			resume(harness);

			await harness.coordinator.drain();

			expect(harness.saveStopped.mock.calls[0]?.[0].conversations).toEqual([left]);
		});
	});

	describe("失敗", () => {
		it("セッションを開けなければ記録して失敗を通知し、次の新着で開き直す", async () => {
			const failure = new Error("model unavailable");
			const harness = createHarness();
			harness.openSession.mockRejectedValueOnce(failure);

			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(100);

			expect(harness.logs).toContainEqual(operationFailed("session/open", failure));
			expect(harness.onBatchSettled).toHaveBeenCalledExactlyOnceWith(["100"], false);
			expect(harness.coordinator.snapshot()).toEqual([]);
			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(100);
			expect(harness.runs).toHaveLength(1);
		});

		it.each<[string, (harness: Harness) => void]>([
			[
				"失敗",
				(harness) =>
					harness.finishRun(0, { status: "failed", reason: "usage_limit", message: "limit" }),
			],
			["例外", (harness) => harness.failRun(0, new Error("session crashed"))],
		])(
			"実行の%sを記録し、steerした新着も含めて失敗を通知してセッションを閉じる",
			async (_label, fail) => {
				const harness = createHarness({ sessionMemoryEnabled: true });
				await harness.startFirstRun("100");
				harness.accept("101", "2026-07-23T00:00:01.000Z");
				await harness.flush();

				fail(harness);
				await harness.flush();

				expect(harness.logs).toContainEqual(operationFailed("session/run"));
				expect(harness.onBatchSettled).toHaveBeenCalledExactlyOnceWith(["100", "101"], false);
				expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
				expect(harness.runs.filter((run) => run.sessionId === "session-1")).toHaveLength(1);
			},
		);

		it("実行の失敗後に受理した新着を新しいセッションで処理する", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");
			harness.finishRun(0, { status: "failed", reason: "fatal", message: "boom" });
			await harness.flush();

			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(100);

			expect(harness.runs[1]?.sessionId).toBe("session-2");
		});

		it("ツール解放とcloseの失敗を記録しても閉じる処理を続ける", async () => {
			const harness = createHarness();
			await harness.startFirstRun("100");
			harness.releaseTools.mockRejectedValue(new Error("release failed"));
			harness.sessions[0]?.close.mockRejectedValueOnce(new Error("close failed"));
			harness.finishRun(0);
			await harness.flush();

			await harness.advance(1_000);

			expect(harness.logs).toContainEqual(operationFailed("tools/release"));
			expect(harness.logs).toContainEqual(operationFailed("session/close"));
			expect(harness.coordinator.snapshot()).toEqual([]);
		});

		it("コマンド処理の例外を記録し、会話を閉じる", async () => {
			const failure = new Error("handler failed");
			const harness = createHarness({
				wrapLogger: (logger) => failingLogger(logger, "conversation.session_opened", failure),
			});

			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.advance(100);

			expect(harness.logs).toContainEqual(operationFailed("actor/mailbox", failure));
			expect(harness.coordinator.hasSession(session.key)).toBe(false);
			expect(harness.onBatchSettled).toHaveBeenCalledExactlyOnceWith(["100"], false);
		});
	});

	describe("モデル設定", () => {
		it("設定コマンドでセッションを作り、投稿がなければidle期限でセッションを開かずに閉じる", async () => {
			const harness = createHarness({ sessionMemoryEnabled: true });

			expect(harness.coordinator.configure(session, SOL)).toBe(true);
			await harness.flush();
			expect(harness.coordinator.hasSession(session.key)).toBe(true);
			expect(harness.coordinator.snapshot()).toMatchObject([{ phase: "idle", modelSettings: SOL }]);
			await harness.advance(999);
			expect(harness.coordinator.hasSession(session.key)).toBe(true);
			await harness.advance(1);

			expect(harness.coordinator.hasSession(session.key)).toBe(false);
			expect(harness.openSession).not.toHaveBeenCalled();
		});

		it("設定したモデルでセッションを開き、開いた後の設定はセッションへ即時適用する", async () => {
			const harness = createHarness();

			harness.coordinator.configure(session, SOL);
			await harness.startFirstRun("100");
			expect(harness.openSession).toHaveBeenCalledWith({ kind: "conversation", session }, SOL);

			harness.coordinator.configure(session, ASTRA);
			await harness.flush();

			expect(harness.sessions[0]?.setModel).toHaveBeenCalledExactlyOnceWith(ASTRA);
			expect(harness.coordinator.snapshot()).toMatchObject([{ modelSettings: ASTRA }]);
		});

		it("セッションを閉じたら設定を破棄し、次のセッションは既定のモデルで開く", async () => {
			const harness = createHarness();
			harness.coordinator.configure(session, SOL);
			await harness.startFirstRun("100");
			harness.finishRun(0);
			await harness.flush();
			await harness.advance(1_000);

			harness.accept("101", "2026-07-23T00:00:01.000Z");
			await harness.advance(100);

			expect(harness.openSession).toHaveBeenLastCalledWith(
				{ kind: "conversation", session },
				undefined,
			);
		});
	});

	describe("一覧", () => {
		it("フェーズと開始時刻、待機件数、セッションID、idle期限を一覧し、閉じたら外す", async () => {
			const harness = createHarness();

			harness.accept("100", "2026-07-23T00:00:00.000Z");
			await harness.flush();
			expect(harness.coordinator.snapshot()).toEqual([
				{
					context: session.context,
					idleDeadlineAt: null,
					key: session.key,
					modelSettings: null,
					phase: "collecting",
					phaseSince: "2026-07-23T00:00:00.000Z",
					purpose: null,
					queuedEvents: 1,
					retries: 0,
					sessionId: null,
					source: session.source,
				},
			]);

			await harness.advance(100);
			expect(harness.coordinator.snapshot()).toMatchObject([
				{
					phase: "running",
					phaseSince: "2026-07-23T00:00:00.100Z",
					purpose: "conversation",
					queuedEvents: 0,
					sessionId: "session-1",
				},
			]);
			harness.sessions[0]?.setPhase("retry_wait", 2);
			expect(harness.coordinator.snapshot()).toMatchObject([{ phase: "retry_wait", retries: 2 }]);
			harness.sessions[0]?.setPhase("compacting", 2);
			expect(harness.coordinator.snapshot()).toMatchObject([{ phase: "compacting" }]);

			harness.finishRun(0);
			await harness.flush();
			expect(harness.coordinator.snapshot()).toMatchObject([
				{ phase: "idle", idleDeadlineAt: "2026-07-23T00:00:01.100Z", sessionId: "session-1" },
			]);

			await harness.advance(1_000);
			expect(harness.coordinator.snapshot()).toEqual([]);
		});
	});
});

type Harness = ReturnType<typeof createHarness>;
type RecordedRun = { sessionId: string; messages: readonly AgentInputMessage[] };
type FakeSession = {
	readonly id: string;
	run: Mock<AgentSession["run"]>;
	steer: Mock<AgentSession["steer"]>;
	abort: Mock<AgentSession["abort"]>;
	hasBackground: Mock<AgentSession["hasBackground"]>;
	waitForBackground: Mock<AgentSession["waitForBackground"]>;
	stopBackground: Mock<AgentSession["stopBackground"]>;
	setModel: Mock<AgentSession["setModel"]>;
	prepare: Mock<AgentSession["prepare"]>;
	observe: Mock<AgentSession["observe"]>;
	close: Mock<AgentSession["close"]>;
	status: Mock<AgentSession["status"]>;
	setPhase(phase: AgentSessionPhase, retries: number): void;
	background: FakeBackground;
};

function createHarness(
	options: {
		history?: ConversationHistoryPort;
		wrapLogger?: (logger: LoggerPort) => LoggerPort;
		sessionMemoryEnabled?: boolean;
		memoryCheckpoint?: { intervalMs: number; idleMs: number };
		isImmediate?: (event: LunaEvent) => boolean;
		isResumable?: boolean;
		isLightweight?: boolean;
	} = {},
) {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-07-23T00:00:00.000Z"));
	const calls: string[] = [];
	const runs: RecordedRun[] = [];
	const settlers: Array<{ resolve(result: AgentRunResult): void; reject(error: unknown): void }> =
		[];
	const sessions: FakeSession[] = [];

	function createSession(
		_origin: Parameters<OpenAgentSession>[0],
		model?: ModelSelection,
		restoredId?: string,
	): { ownerId: string; session: FakeSession } {
		const index = sessions.length + 1;
		const id = restoredId ?? `session-${String(index)}`;
		const state: { phase: AgentSessionPhase; retries: number } = { phase: "idle", retries: 0 };
		const background = createFakeBackground();
		const fake: FakeSession = {
			id,
			setPhase: (phase: AgentSessionPhase, retries: number): void => {
				state.phase = phase;
				state.retries = retries;
			},
			background,
			run: vi.fn<AgentSession["run"]>(
				async (messages) =>
					await new Promise<AgentRunResult>((resolve, reject) => {
						background.consume();
						runs.push({ sessionId: id, messages });
						settlers.push({ resolve, reject });
					}),
			),
			hasBackground: background.hasBackground,
			waitForBackground: background.waitForBackground,
			stopBackground: background.stopBackground,
			steer: vi.fn<AgentSession["steer"]>(),
			abort: vi.fn<AgentSession["abort"]>(async () => {
				const runIndex = runs.findLastIndex((run) => run.sessionId === id);
				settlers[runIndex]?.resolve({ status: "aborted" });
			}),
			setModel: vi.fn<AgentSession["setModel"]>(),
			prepare: vi.fn<AgentSession["prepare"]>(),
			observe: vi.fn<AgentSession["observe"]>(),
			close: vi.fn<AgentSession["close"]>(async () => {
				calls.push(`close:${id}`);
			}),
			status: vi.fn<AgentSession["status"]>(() => ({
				id,
				kind: "conversation",
				label: session.key,
				model: model ?? SOL,
				phase: state.phase,
				phaseSince: "2026-07-23T00:00:00.000Z",
				retries: state.retries,
			})),
		};
		sessions.push(fake);
		return { ownerId: `owner-${String(index)}`, session: fake };
	}

	const openSession: Mock<OpenAgentSession> = vi.fn(async (origin, model) =>
		createSession(origin, model),
	);
	const restoreSession = vi.fn<RestoreAgentSession>(async (origin, sessionId, model) =>
		createSession(origin, model, sessionId),
	);
	const saveStopped = vi.fn<(stopped: StoppedConversations) => Promise<void>>(
		async () => undefined,
	);
	const releaseTools = vi.fn(async (ownerId: string) => {
		calls.push(`release:${ownerId}`);
	});
	const logger = createRecordingLogger();
	const onBatchSettled = vi.fn<(eventIds: readonly string[], succeeded: boolean) => void>();
	const recent = vi.fn<ConversationWorkerBoardPort["recent"]>(() => [
		{ id: "worker-1", status: "running" },
	]);
	const memoryChanges: MemoryFileChange[] = [];
	const memory = {
		changesFor: vi.fn((_sessionId: string) => memoryChanges.splice(0)),
		notesFor: vi.fn((_sessionId: string, _userIds: readonly string[]): readonly UserNotes[] => []),
		forget: vi.fn<(sessionId: string) => void>(),
	};
	const settings = {
		debounceMs: 100,
		initialHistoryLimit: 20,
		sessionIdleMs: 1_000,
		sessionMemoryEnabled: options.sessionMemoryEnabled ?? false,
		typingIdleMs: 50,
	};
	const coordinator = new ConversationCoordinator(
		{
			createId: () => "resumed-1",
			history: options.history ?? { fetchBefore: vi.fn(async () => []) },
			logger: options.wrapLogger?.(logger) ?? logger,
			memory,
			now: () => new Date(),
			onBatchSettled,
			openSession,
			releaseTools,
			restoreSession,
			speakersOf: (input) =>
				input.type === "discord.message.created.v1" ? [`by-${input.id}`] : [],
			states: { save: saveStopped },
			workers: { recent },
		},
		{
			isImmediate: options.isImmediate ?? (() => false),
			isLightweight: () => options.isLightweight ?? false,
			isResumable: () => options.isResumable ?? false,
			preparedIdleMs: 500,
			// 既定ではアイドルの期限より後にして、途中の記憶の保存を起こさない。
			memoryCheckpointIntervalMs: options.memoryCheckpoint?.intervalMs ?? 10_000,
			memoryCheckpointIdleMs: options.memoryCheckpoint?.idleMs ?? 10_000,
			settings: () => settings,
		},
	);

	const flush = async (): Promise<void> => {
		for (let index = 0; index < 5; index += 1) await vi.advanceTimersByTimeAsync(0);
	};
	const harness = {
		accept: (id: string, occurredAt: string): boolean =>
			coordinator.accept({ session, event: event(id, occurredAt) }),
		advance: async (milliseconds: number): Promise<void> => {
			await vi.advanceTimersByTimeAsync(milliseconds);
			await flush();
		},
		calls,
		coordinator,
		createSession,
		failRun: (index: number, error: Error): void => {
			const settler = settlers[index];
			if (settler === undefined) throw new Error(`run ${String(index)} is missing`);
			settler.reject(error);
		},
		finishRun: (index: number, result: AgentRunResult = COMPLETED): void => {
			const settler = settlers[index];
			if (settler === undefined) throw new Error(`run ${String(index)} is missing`);
			settler.resolve(result);
		},
		flush,
		recent,
		logs: logger.entries,
		memory,
		memoryChanges,
		onBatchSettled,
		openSession,
		releaseTools,
		restoreSession,
		runs,
		saveStopped,
		sessions,
		settings,
		startFirstRun: async (id: string): Promise<void> => {
			harness.accept(id, "2026-07-23T00:00:00.000Z");
			await harness.advance(100);
			expect(runs).toHaveLength(1);
		},
	};
	return harness;
}

function event(id: string, occurredAt: string): LunaEvent {
	return {
		id,
		type: "discord.message.created.v1",
		source: session.source,
		subject: session.key,
		occurredAt,
		data: { value: id },
	};
}

function followUp(id: string): LunaEvent {
	return {
		id,
		type: "discord.reaction.added.v1",
		source: session.source,
		subject: session.key,
		occurredAt: "2026-07-23T00:00:05.000Z",
		data: { value: id },
	};
}

function eventMessage(input: LunaEvent): AgentInputMessage {
	return { kind: "discord_message", text: JSON.stringify(input) };
}

function operationFailed(operation: string, error: unknown = expect.any(Error)): LogEntry {
	return {
		level: "error",
		event: "conversation.operation_failed",
		context: { conversationSession: session.key },
		details: { error, operation },
	};
}

function failingLogger(logger: LoggerPort, failingEvent: string, error: Error): LoggerPort {
	const guard =
		(method: LoggerPort["info"]): LoggerPort["info"] =>
		(name, details, payload) => {
			if (name === failingEvent) throw error;
			method(name, details, payload);
		};
	return {
		child: (context) => failingLogger(logger.child(context), failingEvent, error),
		info: guard(logger.info),
		warn: guard(logger.warn),
		error: guard(logger.error),
	};
}

function createDeferred<Value>(): { promise: Promise<Value>; resolve: (value: Value) => void } {
	let resolve!: (value: Value) => void;
	const promise = new Promise<Value>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}
