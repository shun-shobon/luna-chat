import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import type {
	AgentInputMessage,
	AgentRunResult,
	AgentSession,
} from "../../agent/ports/outbound/agent-session-port";
import { createFakeBackground } from "../../agent/testing/fake-background";
import type { FakeBackground } from "../../agent/testing/fake-background";
import type { LunaEvent } from "../../event/domain/luna-event";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { ToolOrigin } from "../../tool/domain/tool";
import type {
	OpenAgentSession,
	RestoreAgentSession,
} from "../../tool/ports/agent-session-factory-port";
import type { Task, TaskOrigin, TaskReportKind, TaskSearch, WorkerChoice } from "../domain/task";
import type { TaskDeliveryPort } from "../ports/task-delivery-port";
import { TaskService } from "./task-service";

const channelOrigin = {
	kind: "conversation",
	session: {
		key: "discord:guild_channel:1:2",
		source: "discord/main",
		context: { kind: "guild_channel", guildId: "1", channelId: "2" },
	},
} as const satisfies ToolOrigin;
const dmOrigin = {
	kind: "conversation",
	session: {
		key: "discord:dm:3:4",
		source: "discord/main",
		context: { kind: "dm", channelId: "3", userId: "4" },
	},
} as const satisfies ToolOrigin;
const heartbeatOrigin = {
	kind: "event",
	eventId: "event-1",
	eventType: "system.heartbeat.fired.v1",
	eventSource: "system/heartbeat",
} as const satisfies ToolOrigin;

const STANDARD_WORKER = {
	name: "standard",
	description: "ふだんの作業",
	model: { provider: "openai-codex", model: "gpt-6.2-sol", thinking: "medium" },
} as const satisfies WorkerChoice;
const DEEP_WORKER = {
	name: "deep",
	description: "難しい作業",
	model: { provider: "claude-code", model: "claude-opus-5-5", thinking: "high" },
} as const satisfies WorkerChoice;

const COMPLETED: AgentRunResult = { status: "completed", finalText: null };

describe("TaskService", () => {
	it("作成したtaskを専用セッションで実行し、resultを起点へ配送してセッションを閉じる", async () => {
		const harness = await createHarness();

		const task = await harness.service.create(channelOrigin, {
			title: "調査",
			instructions: "pi の変更点を調べる",
			worker: STANDARD_WORKER,
		});
		expect(task.status).toBe("queued");
		await harness.waitForRuns(1);

		expect(harness.openSession).toHaveBeenCalledWith(
			{ kind: "task", taskId: task.id },
			STANDARD_WORKER.model,
		);
		expect(harness.runs[0]?.messages).toEqual([
			{
				kind: "task_assignment",
				text: JSON.stringify({
					id: task.id,
					title: "調査",
					instructions: "pi の変更点を調べる",
					origin: channelOrigin.session.key,
					created_at: "2026-10-19T00:00:00.000Z",
					attempt: 1,
					previous_reports: [],
					messages: [],
				}),
			},
		]);
		await harness.report(task.id, "result", "まとめた", ["/workspace/report.md"]);
		harness.finishRun(0);

		await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());
		expect(harness.calls).toEqual(["release:owner-1", "close:session-1"]);
		expect(harness.latest(task.id)).toMatchObject({ status: "completed", attempts: 1 });
		expect(harness.delivered).toHaveLength(1);
		expect(harness.delivered[0]?.origin).toEqual(channelOrigin);
		expect(harness.delivered[0]?.event).toMatchObject({
			type: "luna.task.reported.v1",
			source: "luna/task",
			subject: task.id,
			data: {
				task: { id: task.id, status: "completed" },
				instructions: task.instructions,
				report: { kind: "result", summary: "まとめた", artifacts: ["/workspace/report.md"] },
			},
		});
		await vi.waitFor(() => expect(harness.latest(task.id).reports[0]?.deliveredAt).not.toBeNull());
	});

	it("同時実行数を超えるtaskは先行taskの終了まで待ち、ボードに実行枠の使用数を出す", async () => {
		const harness = await createHarness({ maxConcurrent: 1 });
		const first = await harness.service.create(channelOrigin, input("first"));
		const second = await harness.service.create(channelOrigin, input("second"));
		await harness.waitForRuns(1);

		expect(harness.service.snapshot()).toMatchObject({ maxConcurrent: 1, running: 1 });
		expect(harness.latest(second.id).status).toBe("queued");
		await harness.report(first.id, "result", "done");
		harness.finishRun(0);
		await harness.waitForRuns(2);

		expect(harness.latest(first.id).status).toBe("completed");
		expect(taskIdOf(harness.runs[1]?.messages)).toBe(second.id);
		expect(harness.runs[1]?.sessionId).toBe("session-2");
	});

	it("progressは配送せず、milestoneは配送して作業を続ける", async () => {
		const harness = await createHarness();
		const task = await harness.service.create(channelOrigin, input("long", DEEP_WORKER));
		await harness.waitForRuns(1);

		await expect(harness.report(task.id, "progress", "半分")).resolves.toEqual({
			seq: 1,
			status: "running",
		});
		await harness.report(task.id, "milestone", "重要な発見");

		await vi.waitFor(() => expect(harness.delivered).toHaveLength(1));
		expect(harness.delivered[0]?.event.data).toMatchObject({ report: { kind: "milestone" } });
		expect(harness.service.listFor({ kind: "event" })[0]).toMatchObject({
			id: task.id,
			worker: "deep",
			status: "running",
			latest_report: { kind: "milestone", summary: "重要な発見" },
		});
	});

	it("終了の報告なしで実行が終わったら同じセッションで一度だけtask_checkを送り、それでもなければ失敗を配送する", async () => {
		const harness = await createHarness();
		const task = await harness.service.create(channelOrigin, input("silent"));
		await harness.waitForRuns(1);

		harness.finishRun(0);
		await harness.waitForRuns(2);
		expect(harness.runs[1]).toEqual({
			sessionId: "session-1",
			messages: [{ kind: "task_check", text: JSON.stringify({ task_id: task.id }) }],
		});
		harness.finishRun(1);

		await vi.waitFor(() => expect(harness.latest(task.id).status).toBe("failed"));
		expect(harness.latest(task.id).outcome).toBe(
			"Worker ended without a result, question, or failure report.",
		);
		expect(harness.delivered[0]?.event.data).toMatchObject({
			report: {
				kind: "failure",
				summary: "Worker ended without a result, question, or failure report.",
			},
		});
		expect(harness.runs).toHaveLength(2);
		await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());
	});

	describe("バックグラウンド実行", () => {
		async function finishWithBackground(harness: Awaited<ReturnType<typeof createHarness>>) {
			const task = await harness.service.create(channelOrigin, input("build"));
			await harness.waitForRuns(1);
			harness.sessions[0]?.background.start();
			harness.finishRun(0);
			await vi.waitFor(() => expect(harness.sessions[0]?.waitForBackground).toHaveBeenCalledOnce());
			return task;
		}

		it("終了報告がなくても残っていれば、task_checkの前に完了通知を待って同じセッションで続ける", async () => {
			const harness = await createHarness();
			const task = await finishWithBackground(harness);
			expect(harness.service.snapshot().running).toBe(1);
			expect(harness.latest(task.id).status).toBe("running");
			expect(harness.runs).toHaveLength(1);

			harness.sessions[0]?.background.settle(true);
			await harness.waitForRuns(2);
			expect(harness.runs[1]).toEqual({ sessionId: "session-1", messages: [] });
			await harness.report(task.id, "result", "built");
			harness.finishRun(1);

			await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());
			expect(harness.latest(task.id).status).toBe("completed");
			expect(harness.runs).toHaveLength(2);
		});

		it("待っている間に届いたmessageで待ちを解き、task_messageで続ける", async () => {
			const harness = await createHarness();
			const task = await finishWithBackground(harness);

			await expect(harness.service.message(channelOrigin, task.id, "急いで")).resolves.toBe(
				"running",
			);
			await harness.waitForRuns(2);

			expect(harness.runs[1]?.messages.map((message) => message.kind)).toEqual(["task_message"]);
			expect(harness.sessions[0]?.steer).not.toHaveBeenCalled();
		});

		it("通知なしにすべて止まったらtask_checkを送る", async () => {
			const harness = await createHarness();
			const task = await finishWithBackground(harness);

			harness.sessions[0]?.background.settle(false);
			await harness.waitForRuns(2);

			expect(harness.runs[1]?.messages).toEqual([
				{ kind: "task_check", text: JSON.stringify({ task_id: task.id }) },
			]);
		});

		it("待っている間の取消でバックグラウンド実行を止め、以後の実行をせずにセッションを閉じる", async () => {
			const harness = await createHarness();
			const task = await finishWithBackground(harness);

			await harness.service.cancel(channelOrigin, task.id, null);

			await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());
			expect(harness.sessions[0]?.stopBackground).toHaveBeenCalledOnce();
			expect(harness.runs).toHaveLength(1);
			expect(harness.latest(task.id).status).toBe("cancelled");
		});
	});

	it("task_checkの後に終了の報告があれば完了する", async () => {
		const harness = await createHarness();
		const task = await harness.service.create(channelOrigin, input("late"));
		await harness.waitForRuns(1);
		harness.finishRun(0);
		await harness.waitForRuns(2);

		await harness.report(task.id, "result", "done");
		harness.finishRun(1);

		await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());
		expect(harness.latest(task.id).status).toBe("completed");
		expect(harness.runs).toHaveLength(2);
	});

	it("questionで待機したセッションを閉じずに保持して実行枠を空け、返答を同じセッションのtask_messageとして渡す", async () => {
		const harness = await createHarness({ maxConcurrent: 1 });
		const task = await harness.service.create(channelOrigin, input("ask"));
		await harness.waitForRuns(1);
		await expect(harness.report(task.id, "question", "どちらにする？")).resolves.toEqual({
			seq: 1,
			status: "waiting_input",
		});
		harness.finishRun(0);
		await vi.waitFor(() => expect(harness.service.snapshot().running).toBe(0));
		const other = await harness.service.create(channelOrigin, input("other"));
		await harness.waitForRuns(2);
		expect(taskIdOf(harness.runs[1]?.messages)).toBe(other.id);
		await harness.report(other.id, "result", "done");
		harness.finishRun(1);
		await vi.waitFor(() => expect(harness.service.snapshot().running).toBe(0));

		expect(harness.sessions[0]?.close).not.toHaveBeenCalled();
		expect(harness.latest(task.id)).toMatchObject({ status: "waiting_input" });
		await expect(harness.service.message(channelOrigin, task.id, "Aで")).resolves.toBe("running");
		await harness.waitForRuns(3);

		expect(harness.runs[2]?.sessionId).toBe("session-1");
		expect(harness.runs[2]?.messages).toHaveLength(1);
		expect(harness.runs[2]?.messages[0]?.kind).toBe("task_message");
		expect(JSON.parse(harness.runs[2]?.messages[0]?.text ?? "")).toEqual({
			task_id: task.id,
			messages: [{ id: expect.any(String), text: "Aで", received_at: "2026-10-19T00:00:00.000Z" }],
		});
		expect(harness.latest(task.id)).toMatchObject({ status: "running", attempts: 1 });
		expect(harness.openSession).toHaveBeenCalledTimes(2);
	});

	it("実行中のmessageをsteerで渡し、実行が最後まで終わってから配送済みとして記録する", async () => {
		const harness = await createHarness();
		const task = await harness.service.create(channelOrigin, input("steer"));
		await harness.waitForRuns(1);

		await expect(harness.service.message(channelOrigin, task.id, "方針変更")).resolves.toBe(
			"running",
		);

		expect(harness.sessions[0]?.steer).toHaveBeenCalledOnce();
		expect(harness.sessions[0]?.steer.mock.calls[0]?.[0]).toMatchObject({ kind: "task_message" });
		expect(JSON.parse(harness.sessions[0]?.steer.mock.calls[0]?.[0].text ?? "")).toMatchObject({
			task_id: task.id,
			messages: [{ text: "方針変更" }],
		});
		expect(harness.latest(task.id).messages[0]?.deliveredAt).toBeNull();
		await harness.service.message(channelOrigin, task.id, "さらに変更");
		expect(messagesOf(harness.sessions[0]?.steer.mock.calls[1]?.[0])).toMatchObject([
			{ text: "さらに変更" },
		]);
		await harness.report(task.id, "result", "反映した");
		harness.finishRun(0);

		await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());
		expect(harness.runs).toHaveLength(1);
		expect(harness.latest(task.id).messages.map((message) => message.deliveredAt)).toEqual([
			"2026-10-19T00:00:00.000Z",
			"2026-10-19T00:00:00.000Z",
		]);
	});

	it("steerで渡したmessageは、モデルが読む前に止めた実行のものを次の実行で渡し直す", async () => {
		const harness = await createHarness();
		const task = await harness.service.create(channelOrigin, input("steer"));
		await harness.waitForRuns(1);
		await harness.service.message(channelOrigin, task.id, "方針変更");

		harness.service.stopIntake();
		await harness.service.drain();
		const saved = harness.latest(task.id);
		expect(saved.messages[0]?.deliveredAt).toBeNull();
		const restarted = await createHarness({ tasks: [saved] });
		await restarted.waitForRuns(1);

		expect(restarted.runs[0]?.sessionId).toBe("session-1");
		expect(restarted.runs[0]?.messages[0]?.kind).toBe("task_message");
		expect(messagesOf(restarted.runs[0]?.messages[0])).toMatchObject([{ text: "方針変更" }]);
	});

	it("実行の終わり際に届いて渡せなかったmessageは、同じセッションの次の実行で渡す", async () => {
		const harness = await createHarness();
		const task = await harness.service.create(channelOrigin, input("race"));
		await harness.waitForRuns(1);

		harness.finishRun(0);
		// run の finally で実行中フラグが下りた直後、結果を読む前に届く message を再現する。
		await Promise.resolve();
		const messaged = harness.service.message(channelOrigin, task.id, "追加の依頼");
		await harness.waitForRuns(2);
		await messaged;

		expect(harness.sessions[0]?.steer).not.toHaveBeenCalled();
		expect(harness.runs[1]?.sessionId).toBe("session-1");
		expect(harness.runs[1]?.messages[0]?.kind).toBe("task_message");
		expect(JSON.parse(harness.runs[1]?.messages[0]?.text ?? "")).toMatchObject({
			messages: [{ text: "追加の依頼" }],
		});
	});

	it.each<[string, AgentRunResult | Error, string]>([
		[
			"失敗",
			{ status: "failed", reason: "transient_exhausted", message: "overloaded" },
			"transient_exhausted: overloaded",
		],
		["例外", new Error("session crashed"), "session crashed"],
	])("実行の%sはtaskを失敗させて理由を配送する", async (_label, outcome, reason) => {
		const harness = await createHarness();
		const task = await harness.service.create(channelOrigin, input("fail"));
		await harness.waitForRuns(1);

		if (outcome instanceof Error) harness.failRun(0, outcome);
		else harness.finishRun(0, outcome);

		await vi.waitFor(() => expect(harness.latest(task.id).status).toBe("failed"));
		expect(harness.latest(task.id).outcome).toBe(reason);
		expect(harness.delivered[0]?.event.data).toMatchObject({
			report: { kind: "failure", summary: reason },
		});
		await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());
	});

	it("セッションを開けなければtaskを失敗させ、次のtaskへ実行枠を渡す", async () => {
		const harness = await createHarness({ maxConcurrent: 1 });
		harness.openSession.mockRejectedValueOnce(new Error("model unavailable"));
		const broken = await harness.service.create(channelOrigin, input("broken"));
		const next = await harness.service.create(channelOrigin, input("next"));

		await harness.waitForRuns(1);

		expect(harness.latest(broken.id)).toMatchObject({
			status: "failed",
			outcome: "model unavailable",
		});
		expect(taskIdOf(harness.runs[0]?.messages)).toBe(next.id);
		expect(harness.logs).toContainEqual({
			level: "error",
			event: "task.run_failed",
			context: { taskId: broken.id },
			details: { error: expect.any(Error) },
		});
	});

	it("実行中taskの取消でツールを解放して実行を中断し、以後の実行をせずにセッションを閉じる", async () => {
		const harness = await createHarness({ maxConcurrent: 1 });
		const task = await harness.service.create(channelOrigin, input("cancel"));
		const next = await harness.service.create(channelOrigin, input("next"));
		await harness.waitForRuns(1);

		await expect(harness.service.cancel(channelOrigin, task.id, "不要")).resolves.toBe("cancelled");

		expect(harness.releaseTools).toHaveBeenCalledWith("owner-1");
		expect(harness.sessions[0]?.abort).toHaveBeenCalledOnce();
		await harness.waitForRuns(2);
		expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
		expect(taskIdOf(harness.runs[1]?.messages)).toBe(next.id);
		expect(harness.latest(task.id)).toMatchObject({ status: "cancelled", outcome: "不要" });
		expect(harness.delivered).toEqual([]);
		await expect(harness.service.cancel(channelOrigin, task.id, null)).rejects.toThrow(
			"already cancelled",
		);
	});

	it("セッションを開いている間の取消では実行を始めずにセッションを閉じる", async () => {
		const harness = await createHarness();
		const opening = createDeferred<void>();
		harness.openSession.mockImplementationOnce(async (origin) => {
			await opening.promise;
			return harness.createSession(origin);
		});
		const task = await harness.service.create(channelOrigin, input("cancel early"));
		await vi.waitFor(() => expect(harness.openSession).toHaveBeenCalledOnce());

		await harness.service.cancel(channelOrigin, task.id, null);
		opening.resolve();

		await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());
		expect(harness.runs).toEqual([]);
		expect(harness.latest(task.id)).toMatchObject({ status: "cancelled", outcome: null });
	});

	it("質問待ちのtaskの取消で保持していたセッションを閉じる", async () => {
		const harness = await createHarness();
		const task = await harness.service.create(channelOrigin, input("ask"));
		await harness.waitForRuns(1);
		await harness.report(task.id, "question", "どちら？");
		harness.finishRun(0);
		await vi.waitFor(() => expect(harness.service.snapshot().running).toBe(0));

		await harness.service.cancel(channelOrigin, task.id, null);

		await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());
		expect(harness.calls).toEqual(["release:owner-1", "close:session-1"]);
		expect(harness.runs).toHaveLength(1);
	});

	it("停止時に実行中taskをqueueへ戻して実行を中断し、保持中のセッションも閉じてから終える", async () => {
		const harness = await createHarness();
		const running = await harness.service.create(channelOrigin, input("running"));
		const asking = await harness.service.create(channelOrigin, input("asking"));
		await harness.waitForRuns(2);
		await harness.report(asking.id, "question", "どちら？");
		harness.finishRun(1);
		await vi.waitFor(() => expect(harness.service.snapshot().running).toBe(1));

		await harness.service.drain();

		expect(harness.sessions[0]?.abort).toHaveBeenCalledOnce();
		expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
		expect(harness.sessions[1]?.close).toHaveBeenCalledOnce();
		expect(harness.latest(running.id).status).toBe("queued");
		expect(harness.latest(asking.id).status).toBe("waiting_input");
		expect(harness.runs).toHaveLength(2);
		await expect(harness.service.create(channelOrigin, input("late"))).rejects.toThrow(
			"intake is stopped",
		);
	});

	it("起動時に実行中だったtaskを、作成時に選んだワーカーのモデルで次のattemptとして再開し、過去の報告をassignmentへ含める", async () => {
		const harness = await createHarness({
			tasks: [
				storedTask({
					id: "interrupted",
					worker: { name: DEEP_WORKER.name, ...DEEP_WORKER.model },
					status: "running",
					attempts: 1,
					reports: [report(1, "milestone", "前半完了", "2026-10-18T23:00:00.000Z")],
				}),
			],
		});

		await harness.waitForRuns(1);

		expect(harness.openSession).toHaveBeenCalledWith(
			{ kind: "task", taskId: "interrupted" },
			DEEP_WORKER.model,
		);
		expect(JSON.parse(harness.runs[0]?.messages[0]?.text ?? "")).toMatchObject({
			id: "interrupted",
			attempt: 2,
			previous_reports: [{ seq: 1, kind: "milestone", summary: "前半完了" }],
		});
		expect(harness.latest("interrupted")).toMatchObject({ status: "running", attempts: 2 });
	});

	it("中断が上限回数に達したtaskは実行せずに失敗させる", async () => {
		const harness = await createHarness({
			tasks: [storedTask({ id: "flaky", status: "running", attempts: 5 })],
		});

		await vi.waitFor(() => expect(harness.latest("flaky").status).toBe("failed"));

		expect(harness.latest("flaky")).toMatchObject({
			attempts: 6,
			outcome: "Task was interrupted 5 times.",
		});
		expect(harness.openSession).not.toHaveBeenCalled();
		expect(harness.delivered[0]?.event.data).toMatchObject({ report: { kind: "failure" } });
	});

	it("起動時に未配送の通知だけを配送し直し、配送できたら配送済みにする", async () => {
		const harness = await createHarness({
			tasks: [
				storedTask({
					id: "answered",
					status: "completed",
					updatedAt: "2026-10-18T23:00:00.000Z",
					reports: [
						report(1, "progress", "途中", null),
						report(2, "milestone", "配送済み", "2026-10-18T22:00:00.000Z"),
						report(3, "result", "done", null),
					],
				}),
			],
		});

		await vi.waitFor(() =>
			expect(harness.latest("answered").reports[2]?.deliveredAt).not.toBeNull(),
		);

		expect(harness.delivered.map((delivery) => delivery.event.data)).toEqual([
			expect.objectContaining({ report: expect.objectContaining({ seq: 3 }) }),
		]);
		expect(harness.latest("answered").reports[0]?.deliveredAt).toBeNull();
	});

	it("配送を拒否された通知と配送に失敗した通知を未配送のまま残す", async () => {
		const harness = await createHarness();
		harness.deliver
			.mockResolvedValueOnce("rejected")
			.mockRejectedValueOnce(new Error("conversation closed"));
		const task = await harness.service.create(channelOrigin, input("reject"));
		await harness.waitForRuns(1);

		await harness.report(task.id, "milestone", "first");
		await harness.report(task.id, "milestone", "second");

		await vi.waitFor(() =>
			expect(harness.logs).toContainEqual({
				level: "error",
				event: "task.delivery_failed",
				context: { taskId: task.id },
				details: { error: expect.any(Error), reportSeq: 2 },
			}),
		);
		expect(harness.logs).toContainEqual({
			level: "warn",
			event: "task.delivery_rejected",
			context: { taskId: task.id },
			details: { reportSeq: 1 },
		});
		expect(harness.latest(task.id).reports.map((item) => item.deliveredAt)).toEqual([null, null]);
	});

	it("停止で止めた実行からの報告は受け付けない", async () => {
		const harness = await createHarness();
		const task = await harness.service.create(channelOrigin, input("late report"));
		await harness.waitForRuns(1);

		harness.service.stopIntake();
		await expect(harness.report(task.id, "result", "late")).rejects.toThrow(
			"is not running in this session",
		);

		expect(harness.delivered).toEqual([]);
		expect(harness.latest(task.id)).toMatchObject({ status: "queued", reports: [] });
	});

	it("DM起点のtaskは他の会話から見えず操作できないが、eventからは見える", async () => {
		const harness = await createHarness({
			isPrivateSession: (session) => session.key.startsWith("discord:dm:"),
			maxConcurrent: 0,
		});
		const privateTask = await harness.service.create(dmOrigin, input("private"));
		const shared = await harness.service.create(channelOrigin, input("shared"));
		const heartbeatTask = await harness.service.create(heartbeatOrigin, input("heartbeat"));
		// 送信元は区分を決めるためだけの値で、タスクの保存形式には持たせない。
		expect(heartbeatTask.origin).toEqual({
			kind: "event",
			eventId: "event-1",
			eventType: "system.heartbeat.fired.v1",
		});

		const channelView = harness.service
			.listFor({ kind: "conversation", sessionKey: channelOrigin.session.key })
			.map((summary) => summary["id"]);
		expect(channelView).toEqual([shared.id]);
		const dmView = harness.service
			.listFor({ kind: "conversation", sessionKey: dmOrigin.session.key })
			.map((summary) => summary["id"]);
		expect(dmView).toHaveLength(2);
		expect(dmView).toEqual(expect.arrayContaining([privateTask.id, shared.id]));
		expect(harness.service.listFor({ kind: "event" }).map((summary) => summary["id"])).toEqual(
			expect.arrayContaining([privateTask.id, shared.id, heartbeatTask.id]),
		);
		await expect(harness.service.cancel(channelOrigin, privateTask.id, null)).rejects.toThrow(
			"not available here",
		);
		await expect(harness.service.message(channelOrigin, heartbeatTask.id, "x")).rejects.toThrow(
			"not available here",
		);
		await expect(harness.service.cancel(heartbeatOrigin, privateTask.id, null)).resolves.toBe(
			"cancelled",
		);
	});

	it("終了から24時間を過ぎたtaskを一覧とボードから外す", async () => {
		const harness = await createHarness({
			tasks: [
				storedTask({ id: "old", status: "completed", updatedAt: "2026-10-17T23:59:59.000Z" }),
				storedTask({ id: "recent", status: "failed", updatedAt: "2026-10-18T12:00:00.000Z" }),
			],
		});

		expect(harness.service.listFor({ kind: "event" }).map((summary) => summary["id"])).toEqual([
			"recent",
		]);
		expect(harness.service.snapshot().tasks.map((task) => task.id)).toEqual(["recent"]);
	});

	describe("続きの依頼と再開", () => {
		it("完了したtaskへのmessageで前回のセッションを記録から開き直し、task_messageで続けて送った側へ報告する", async () => {
			const harness = await createHarness();
			const task = await harness.service.create(channelOrigin, input("散歩"));
			await harness.waitForRuns(1);
			await harness.report(task.id, "result", "前半");
			harness.finishRun(0);
			await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());

			// 前回のセッションを閉じ終えていれば、その場で実行を始める。
			await expect(harness.service.message(dmOrigin, task.id, "続きを歩いて")).resolves.toBe(
				"running",
			);
			await harness.waitForRuns(2);

			expect(harness.restoreSession).toHaveBeenCalledWith(
				{ kind: "task", taskId: task.id },
				"session-1",
				STANDARD_WORKER.model,
			);
			expect(harness.runs[1]?.sessionId).toBe("session-1");
			expect(harness.runs[1]?.messages).toEqual([
				{
					kind: "task_message",
					text: JSON.stringify({
						task_id: task.id,
						messages: [
							{ id: "id-3", text: "続きを歩いて", received_at: "2026-10-19T00:00:00.000Z" },
						],
					}),
				},
			]);
			expect(harness.latest(task.id)).toMatchObject({
				status: "running",
				attempts: 1,
				outcome: null,
				origin: channelOrigin,
				replyTo: dmOrigin,
				sessionId: "session-1",
			});
			await harness.report(task.id, "result", "後半");
			harness.finishRun(1);

			await vi.waitFor(() => expect(harness.delivered).toHaveLength(2));
			expect(harness.delivered.map(({ origin }) => origin)).toEqual([channelOrigin, dmOrigin]);
			expect(harness.delivered[1]?.event.data).toMatchObject({
				task: { reply_to: dmOrigin.session.key, status: "completed" },
				report: { kind: "result", summary: "後半" },
			});
		});

		it("取消したtaskもmessageで再開し、前回のセッションを閉じ終えるまで次の実行を始めない", async () => {
			const harness = await createHarness();
			const closing = createDeferred<undefined>();
			const task = await harness.service.create(channelOrigin, input("髪色"));
			await harness.waitForRuns(1);
			harness.sessions[0]?.close.mockImplementationOnce(async () => await closing.promise);

			await harness.service.cancel(channelOrigin, task.id, "一旦ストップ");
			await expect(harness.service.message(channelOrigin, task.id, "続けて")).resolves.toBe(
				"queued",
			);
			await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());
			expect(harness.restoreSession).not.toHaveBeenCalled();
			closing.resolve(undefined);
			await harness.waitForRuns(2);

			expect(harness.restoreSession).toHaveBeenCalledOnce();
			expect(harness.runs[1]?.messages[0]?.kind).toBe("task_message");
		});

		it("起動時に実行中だったtaskは前回のセッションを開き直し、未配送のmessageがなければtask_resumeを渡す", async () => {
			const harness = await createHarness({
				tasks: [storedTask({ id: "stored", status: "running", attempts: 1, sessionId: "old" })],
			});
			await harness.waitForRuns(1);

			expect(harness.openSession).not.toHaveBeenCalled();
			expect(harness.runs[0]).toEqual({
				sessionId: "old",
				messages: [{ kind: "task_resume", text: JSON.stringify({ task_id: "stored" }) }],
			});
			expect(harness.latest("stored")).toMatchObject({ status: "running", attempts: 2 });
		});

		const missing: RestoreAgentSession = async () => undefined;
		const unreadable: RestoreAgentSession = async () => {
			throw new Error("Invalid transcript message");
		};
		it.each([
			["記録がない", missing, { reason: "transcript_missing" }],
			["記録が読めない", unreadable, { error: expect.any(Error) }],
		] as const)(
			"%s時は警告を記録し、新しいセッションでtask_assignmentから始める",
			async (_label, restore, details) => {
				const harness = await createHarness({
					restore,
					tasks: [storedTask({ id: "stored", status: "running", attempts: 1, sessionId: "old" })],
				});

				await harness.waitForRuns(1);

				expect(harness.runs[0]?.sessionId).toBe("session-1");
				expect(harness.runs[0]?.messages[0]?.kind).toBe("task_assignment");
				expect(harness.latest("stored").sessionId).toBe("session-1");
				expect(harness.logs).toContainEqual({
					level: "warn",
					event: "task.session_restore_failed",
					context: { taskId: "stored" },
					details: { sessionId: "old", ...details },
				});
			},
		);

		it("質問待ちのtaskを取り消してすぐ続きを頼んでも、保持していたセッションを閉じ終えてから開き直す", async () => {
			const harness = await createHarness();
			const closing = createDeferred<undefined>();
			const task = await harness.service.create(channelOrigin, input("質問"));
			await harness.waitForRuns(1);
			await harness.report(task.id, "question", "どっち？");
			harness.finishRun(0);
			await vi.waitFor(() => expect(harness.service.snapshot().running).toBe(0));
			harness.sessions[0]?.close.mockImplementationOnce(async () => await closing.promise);

			await harness.service.cancel(channelOrigin, task.id, null);
			await expect(harness.service.message(channelOrigin, task.id, "やっぱりA")).resolves.toBe(
				"queued",
			);
			expect(harness.restoreSession).not.toHaveBeenCalled();
			closing.resolve(undefined);
			await harness.waitForRuns(2);

			expect(harness.restoreSession).toHaveBeenCalledWith(
				{ kind: "task", taskId: task.id },
				"session-1",
				STANDARD_WORKER.model,
			);
		});

		it("記録の開き直し中に届いたmessageは、開き直した後の最初の入力で渡す", async () => {
			const restoring = createDeferred<undefined>();
			const harness = await createHarness({
				tasks: [storedTask({ id: "stored", status: "running", attempts: 1, sessionId: "old" })],
				restore: async (origin, sessionId) => {
					await restoring.promise;
					return harness.createSession(origin, sessionId);
				},
			});
			await vi.waitFor(() => expect(harness.restoreSession).toHaveBeenCalledOnce());
			await harness.service.message(channelOrigin, "stored", "ついでにこれも");
			restoring.resolve(undefined);
			await harness.waitForRuns(1);

			expect(harness.runs[0]?.messages[0]?.kind).toBe("task_message");
			expect(messagesOf(harness.runs[0]?.messages[0])).toMatchObject([{ text: "ついでにこれも" }]);
		});

		it("終了報告の後に届いて渡せなかったmessageは、同じセッションで続けて渡す", async () => {
			const harness = await createHarness();
			const task = await harness.service.create(channelOrigin, input("終わり際"));
			await harness.waitForRuns(1);
			await harness.report(task.id, "result", "終えた");
			await harness.service.message(channelOrigin, task.id, "もう一つ");
			harness.finishRun(0);

			await harness.waitForRuns(2);
			expect(harness.runs[1]?.sessionId).toBe("session-1");
			expect(harness.restoreSession).not.toHaveBeenCalled();
			expect(harness.runs[1]?.messages[0]?.kind).toBe("task_message");
			expect(harness.latest(task.id)).toMatchObject({ status: "running" });
		});

		it("開き直しの間に止めたtaskは、入力を作らずセッションIDも保存しない", async () => {
			const restoring = createDeferred<undefined>();
			const harness = await createHarness({
				restore: async (origin, sessionId) => {
					await restoring.promise;
					return harness.createSession(origin, sessionId);
				},
			});
			const task = await harness.service.create(channelOrigin, input("止める"));
			await harness.waitForRuns(1);
			await harness.report(task.id, "result", "前半");
			harness.finishRun(0);
			await vi.waitFor(() => expect(harness.sessions[0]?.close).toHaveBeenCalledOnce());
			await harness.service.message(channelOrigin, task.id, "続き");
			await vi.waitFor(() => expect(harness.restoreSession).toHaveBeenCalledOnce());

			await harness.service.cancel(channelOrigin, task.id, null);
			restoring.resolve(undefined);
			await vi.waitFor(() => expect(harness.sessions[1]?.close).toHaveBeenCalledOnce());

			expect(harness.runs).toHaveLength(1);
			expect(harness.latest(task.id).messages.at(-1)?.deliveredAt).toBeNull();
		});

		it("再開したtaskはattemptsを0から数え直す", async () => {
			const harness = await createHarness({
				tasks: [storedTask({ id: "failed", status: "failed", attempts: 5, sessionId: "old" })],
			});

			await harness.service.message(channelOrigin, "failed", "もう一度");
			await harness.waitForRuns(1);

			expect(harness.latest("failed")).toMatchObject({ status: "running", attempts: 1 });
		});

		it("止めた実行のセッションからの報告を拒否する", async () => {
			const harness = await createHarness();
			const task = await harness.service.create(channelOrigin, input("報告"));
			await harness.waitForRuns(1);
			await harness.service.cancel(channelOrigin, task.id, null);
			await harness.service.message(channelOrigin, task.id, "続けて");
			await harness.waitForRuns(2);

			await expect(
				harness.service.report(
					{ origin: { kind: "task", taskId: task.id }, ownerId: "owner-1" },
					{ kind: "result", summary: "古い結果", artifacts: [] },
				),
			).rejects.toThrow("is not running in this session");
			await expect(harness.report(task.id, "progress", "新しい実行")).resolves.toEqual({
				seq: 1,
				status: "running",
			});
		});

		it("見えないtaskへのmessageと、終了したtaskの取消を拒否する", async () => {
			const harness = await createHarness({
				isPrivateSession: (session) => session.key === dmOrigin.session.key,
				tasks: [storedTask({ id: "done", status: "completed" })],
			});
			const secret = await harness.service.create(dmOrigin, input("秘密"));

			await expect(harness.service.message(channelOrigin, secret.id, "見せて")).rejects.toThrow(
				"is not available here",
			);
			await expect(harness.service.cancel(channelOrigin, "done", null)).rejects.toThrow(
				"already completed",
			);
		});
	});

	describe("検索と閲覧", () => {
		const longAgo = "2026-09-01T00:00:00.000Z";
		const stored = [
			storedTask({
				id: "walk-1",
				title: "ストリートビュー散歩",
				status: "completed",
				createdAt: "2026-09-01T00:00:00.000Z",
				updatedAt: longAgo,
			}),
			storedTask({
				id: "walk-2",
				title: "続き",
				status: "cancelled",
				createdAt: "2026-10-10T00:00:00.000Z",
				updatedAt: "2026-10-10T00:00:00.000Z",
				reports: [report(1, "milestone", "品川の散歩を続けた", longAgo)],
				messages: [{ id: "m-1", text: "続けて", receivedAt: longAgo, deliveredAt: longAgo }],
			}),
			storedTask({
				id: "secret",
				title: "散歩の秘密",
				status: "completed",
				origin: dmOrigin,
				replyTo: dmOrigin,
				private: true,
				updatedAt: longAgo,
			}),
			storedTask({ id: "other", title: "新聞", status: "failed", updatedAt: longAgo }),
		];
		const all: TaskSearch = {
			query: undefined,
			statuses: undefined,
			since: undefined,
			until: undefined,
			limit: 20,
		};

		it("終了から24時間を過ぎたtaskも、見えるものだけを更新の新しい順に探す", async () => {
			const harness = await createHarness({ tasks: stored });
			const ids = (origin: ToolOrigin, search: Partial<TaskSearch>) =>
				harness.service.search(origin, { ...all, ...search }).map((task) => task["id"]);

			expect(ids(channelOrigin, {})).toEqual(["walk-2", "walk-1", "other"]);
			expect(ids(channelOrigin, { query: "散歩" })).toEqual(["walk-2", "walk-1"]);
			expect(ids(dmOrigin, { query: "散歩" })).toEqual(["walk-2", "walk-1", "secret"]);
			expect(ids(heartbeatOrigin, { query: "ストリート" })).toEqual(["walk-1"]);
			expect(ids(channelOrigin, { statuses: ["cancelled", "failed"] })).toEqual([
				"walk-2",
				"other",
			]);
			expect(
				ids(channelOrigin, {
					since: "2026-09-01T00:00:00.000Z",
					until: "2026-10-01T00:00:00.000Z",
				}),
			).toEqual(["walk-1"]);
			expect(ids(channelOrigin, { limit: 1 })).toEqual(["walk-2"]);
		});

		it("見えるtaskの指示・報告・メッセージをすべて返し、見えないtaskは拒否する", async () => {
			const harness = await createHarness({ tasks: stored });

			expect(harness.service.show(channelOrigin, "walk-2")).toEqual({
				task: expect.objectContaining({ id: "walk-2", status: "cancelled" }),
				instructions: "stored",
				reports: [
					{
						seq: 1,
						kind: "milestone",
						summary: "品川の散歩を続けた",
						artifacts: [],
						reported_at: "2026-10-18T21:00:00.000Z",
					},
				],
				messages: [{ id: "m-1", text: "続けて", received_at: longAgo }],
			});
			expect(() => harness.service.show(channelOrigin, "secret")).toThrow("is not available here");
			expect(() => harness.service.show({ kind: "task", taskId: "walk-1" }, "walk-2")).toThrow(
				"cannot see other tasks",
			);
		});
	});

	it("worker以外からの報告、実行していないtaskへの報告、workerからのtask作成を拒否する", async () => {
		const harness = await createHarness({
			tasks: [storedTask({ id: "done", status: "completed" })],
		});

		await expect(
			harness.service.report(
				{ origin: channelOrigin, ownerId: "owner-1" },
				{ kind: "result", summary: "x", artifacts: [] },
			),
		).rejects.toThrow("Only a task worker can report");
		await expect(harness.report("done", "result", "again")).rejects.toThrow(
			"is not running in this session",
		);
		await expect(
			harness.service.create({ kind: "task", taskId: "done" }, input("nested")),
		).rejects.toThrow("cannot create a task");
	});

	it("保存の失敗を記録し、taskの処理は続ける", async () => {
		const harness = await createHarness();
		harness.save.mockRejectedValue(new Error("disk full"));

		const task = await harness.service.create(channelOrigin, input("unsaved"));
		await harness.waitForRuns(1);

		expect(harness.logs).toContainEqual({
			level: "error",
			event: "task.save_failed",
			context: { taskId: task.id },
			details: { error: expect.any(Error) },
		});
		expect(harness.service.snapshot().tasks[0]).toMatchObject({ id: task.id, status: "running" });
	});
});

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
	close: Mock<AgentSession["close"]>;
	status: Mock<AgentSession["status"]>;
	background: FakeBackground;
};

async function createHarness(
	options: {
		isPrivateSession?: (
			session: Extract<TaskOrigin, { kind: "conversation" }>["session"],
		) => boolean;
		maxConcurrent?: number;
		restore?: RestoreAgentSession;
		tasks?: Task[];
	} = {},
) {
	const calls: string[] = [];
	const runs: RecordedRun[] = [];
	const settlers: Array<{ resolve(result: AgentRunResult): void; reject(error: unknown): void }> =
		[];
	const sessions: FakeSession[] = [];
	// 報告は今の実行のセッションからだけ受け付けるため、タスクごとに最後に開いたセッションの ownerId を覚える。
	const owners = new Map<string, string>();
	let idCount = 0;

	function createSession(
		origin: ToolOrigin,
		sessionId?: string,
	): { ownerId: string; session: FakeSession } {
		const index = sessions.length + 1;
		const id = sessionId ?? `session-${String(index)}`;
		const background = createFakeBackground();
		const session: FakeSession = {
			id,
			background,
			hasBackground: background.hasBackground,
			waitForBackground: background.waitForBackground,
			stopBackground: background.stopBackground,
			// 実行の終わり際の割り込みを再現できるよう、async関数で包まず生のPromiseを返す。
			run: vi.fn<AgentSession["run"]>((messages) => {
				background.consume();
				runs.push({ sessionId: id, messages });
				return new Promise<AgentRunResult>((resolve, reject) => {
					settlers.push({ resolve, reject });
				});
			}),
			steer: vi.fn<AgentSession["steer"]>(),
			abort: vi.fn<AgentSession["abort"]>(async () => {
				const runIndex = runs.findLastIndex((run) => run.sessionId === id);
				settlers[runIndex]?.resolve({ status: "aborted" });
			}),
			setModel: vi.fn<AgentSession["setModel"]>(),
			close: vi.fn<AgentSession["close"]>(async () => {
				calls.push(`close:${id}`);
			}),
			status: vi.fn<AgentSession["status"]>(),
		};
		sessions.push(session);
		const ownerId = `owner-${String(index)}`;
		if (origin.kind === "task") owners.set(origin.taskId, ownerId);
		return { ownerId, session };
	}

	const openSession = vi.fn<OpenAgentSession>(async (origin) => createSession(origin));
	const restoreSession = vi.fn<RestoreAgentSession>(
		options.restore ?? (async (origin, sessionId) => createSession(origin, sessionId)),
	);
	const releaseTools = vi.fn(async (ownerId: string) => {
		calls.push(`release:${ownerId}`);
	});
	const delivered: Array<{ origin: TaskOrigin; event: LunaEvent }> = [];
	const deliver = vi.fn<TaskDeliveryPort["deliver"]>(async () => "accepted");
	const saved = new Map<string, Task>();
	const save = vi.fn(async (task: Task) => {
		saved.set(task.id, task);
	});
	const logger = createRecordingLogger();
	const service = new TaskService({
		createId: () => `id-${String(++idCount)}`,
		delivery: {
			deliver: async (origin, event) => {
				delivered.push({ origin, event });
				return await deliver(origin, event);
			},
		},
		isPrivateSession: options.isPrivateSession ?? (() => false),
		logger,
		maxConcurrent: options.maxConcurrent ?? 2,
		now: () => new Date("2026-10-19T00:00:00.000Z"),
		openSession,
		releaseTools,
		restoreSession,
		store: { loadAll: async () => options.tasks ?? [], save },
	});
	await service.start();

	return {
		calls,
		createSession,
		deliver,
		delivered,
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
		latest: (taskId: string): Task => {
			const task = saved.get(taskId);
			if (task === undefined) throw new Error(`task ${taskId} was not saved`);
			return task;
		},
		logs: logger.entries,
		openSession,
		releaseTools,
		report: async (
			taskId: string,
			kind: TaskReportKind,
			summary: string,
			artifacts: string[] = [],
		) =>
			await service.report(
				{ origin: { kind: "task", taskId }, ownerId: owners.get(taskId) ?? "none" },
				{ kind, summary, artifacts },
			),
		restoreSession,
		runs,
		save,
		service,
		sessions,
		waitForRuns: async (count: number) => {
			await vi.waitFor(() => expect(runs).toHaveLength(count));
		},
	};
}

function taskIdOf(messages: readonly AgentInputMessage[] | undefined): unknown {
	const text = messages?.[0]?.text;
	if (text === undefined) return undefined;
	const value: unknown = JSON.parse(text);
	return typeof value === "object" && value != null && "id" in value ? value.id : undefined;
}

function messagesOf(message: AgentInputMessage | undefined): unknown {
	const value: unknown = JSON.parse(message?.text ?? "");
	return typeof value === "object" && value != null && "messages" in value
		? value.messages
		: undefined;
}

function input(
	title: string,
	worker: WorkerChoice = STANDARD_WORKER,
): { title: string; instructions: string; worker: WorkerChoice } {
	return { title, instructions: `${title}の指示`, worker };
}

function report(
	seq: number,
	kind: TaskReportKind,
	summary: string,
	deliveredAt: string | null,
): Task["reports"][number] {
	return {
		seq,
		kind,
		summary,
		artifacts: [],
		reportedAt: "2026-10-18T21:00:00.000Z",
		deliveredAt,
	};
}

function storedTask(overrides: Partial<Task> & Pick<Task, "id">): Task {
	return {
		version: 3,
		title: overrides.id,
		instructions: "stored",
		worker: { name: STANDARD_WORKER.name, ...STANDARD_WORKER.model },
		origin: channelOrigin,
		replyTo: channelOrigin,
		private: false,
		status: "queued",
		attempts: 0,
		createdAt: "2026-10-18T00:00:00.000Z",
		updatedAt: "2026-10-18T00:00:00.000Z",
		reports: [],
		messages: [],
		outcome: null,
		sessionId: null,
		...overrides,
	};
}

function createDeferred<Value>(): { promise: Promise<Value>; resolve: (value: Value) => void } {
	let resolve!: (value: Value) => void;
	const promise = new Promise<Value>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}
