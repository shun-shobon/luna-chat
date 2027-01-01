import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import { settleMicrotasks } from "../../../shared/testing/settle-microtasks";
import type {
	AgentInputMessage,
	AgentRunResult,
	AgentSession,
	AgentSessionActivity,
} from "../../agent/ports/outbound/agent-session-port";
import { createFakeBackground } from "../../agent/testing/fake-background";
import type { FakeBackground } from "../../agent/testing/fake-background";
import { noReplyParty, workerParty } from "../../messaging/domain/session-address";
import type { SessionParty } from "../../messaging/domain/session-address";
import { createSessionStoppedEvent } from "../../messaging/domain/session-event";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { ToolOrigin } from "../../tool/domain/tool";
import type {
	OpenAgentSession,
	RestoreAgentSession,
} from "../../tool/ports/agent-session-factory-port";
import type { Worker, WorkerChoice } from "../domain/worker";
import type { WorkerStopNotifierPort } from "../ports/worker-stop-notifier-port";
import { WorkerService } from "./worker-service";

const NOW = "2026-12-31T00:00:00.000Z";
const YESTERDAY = "2026-12-29T00:00:00.000Z";

const DM: SessionParty = { label: "discord:dm:3:4", address: { kind: "dm_user", userId: "4" } };
const CHANNEL: SessionParty = {
	label: "discord:guild_channel:1:2",
	address: { kind: "channel", channelId: "2" },
};
const HEARTBEAT = noReplyParty("system.heartbeat.fired.v1");

const HEARTBEAT_CALLER = {
	origin: {
		kind: "event",
		eventId: "event-1",
		eventType: "system.heartbeat.fired.v1",
		eventSource: "system/heartbeat",
	} as const satisfies ToolOrigin,
	ownerId: "event-owner",
};

const STANDARD: WorkerChoice = {
	name: "standard",
	description: "ふだんの作業",
	model: { provider: "openai-codex", model: "gpt-6.2-sol", thinking: "medium" },
};

describe("WorkerService", () => {
	describe("開始と停止", () => {
		it("依頼と一覧を渡して専用のセッションで実行し、終わったら閉じて停止する", async () => {
			const harness = await createHarness();

			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);

			expect(harness.openSession).toHaveBeenCalledExactlyOnceWith(
				{ kind: "worker", workerId: worker.id },
				STANDARD.model,
			);
			expect(harness.runs[0]?.inputs).toEqual([
				{
					kind: "worker_assignment",
					text: JSON.stringify({
						workerId: worker.id,
						title: "調査",
						instructions: "調査の依頼",
						from: DM.address,
						createdAt: NOW,
						resume: null,
						messages: [],
					}),
				},
				{ kind: "worker_board", text: "[]" },
			]);
			expect(harness.service.snapshot().running).toBe(1);

			harness.finishRun(0, "調べた");
			await settleMicrotasks();

			expect(harness.calls).toEqual(["release:owner-1", "close:session-1"]);
			expect(harness.latest(worker.id)).toMatchObject({
				running: false,
				sessionId: "session-1",
				lastStop: { reason: "finished", lastText: "調べた", by: null },
			});
			expect(harness.service.snapshot().running).toBe(0);
		});

		it("先に動いているものを待たずに始め、一覧に自分以外を載せる", async () => {
			const harness = await createHarness();
			const first = await harness.begin("first", DM);
			await harness.begin("second", CHANNEL);
			await harness.waitForRuns(2);

			expect(boardIds(harness.runs[1]?.inputs)).toEqual([first.id]);
		});

		it("セッションを開けなければ失敗として停止し、ほかの作業は続ける", async () => {
			const harness = await createHarness();
			harness.openSession.mockRejectedValueOnce(new Error("no model"));

			const broken = await harness.begin("broken", DM);
			await harness.begin("fine", DM);
			await harness.waitForRuns(1);

			expect(harness.latest(broken.id).lastStop).toMatchObject({
				reason: "run_failed",
				detail: "no model",
			});
			expect(harness.stopped).toMatchObject([
				{ to: DM.address, stopped: { reason: "run_failed", messages: ["brokenの依頼"] } },
			]);
		});

		it("保存の失敗を記録し、作業は続ける", async () => {
			const harness = await createHarness();
			harness.save.mockRejectedValue(new Error("disk full"));

			await harness.begin("調査", DM);
			await harness.waitForRuns(1);

			expect(harness.logs).toContainEqual(
				expect.objectContaining({ event: "worker.save_failed", level: "error" }),
			);
		});
	});

	describe("停止の通知", () => {
		it("何も送らずに終わったら、最後の発言と受け取った依頼を付けて知らせる", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);
			await harness.receive(worker.id, CHANNEL, "ついでにこれも");

			harness.finishRun(0, "原因は設定だった");
			await settleMicrotasks();

			const common = {
				worker: { kind: "worker", workerId: worker.id },
				workerTitle: "調査",
				reason: "finished",
				detail: null,
				lastText: "原因は設定だった",
			};
			expect(harness.stopped).toEqual([
				{
					to: DM.address,
					worker: workerParty(worker.id),
					stopped: { ...common, messages: ["調査の依頼"] },
				},
				{
					to: CHANNEL.address,
					worker: workerParty(worker.id),
					stopped: { ...common, messages: ["ついでにこれも"] },
				},
			]);
		});

		it("報告してからほかの作業をせずに終わった相手には知らせない", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);
			await harness.receive(worker.id, CHANNEL, "結果を教えて");
			harness.act(0, { kind: "tool_call", toolName: "exec_command" });
			harness.act(0, { kind: "tool_call", toolName: "session_message" });
			harness.sendFrom(worker.id, DM, "終わった");
			harness.act(0, { kind: "tool_call", toolName: "session_message" });
			harness.sendFrom(worker.id, CHANNEL, "終わった");

			harness.finishRun(0);
			await settleMicrotasks();

			expect(harness.stopped).toEqual([]);
		});

		it.each<[string, (harness: Harness, workerId: string) => Promise<void> | void]>([
			[
				"ほかのツールを使った",
				(harness) => harness.act(0, { kind: "tool_call", toolName: "write" }),
			],
			["バックグラウンド実行が終わった", (harness) => harness.act(0, { kind: "background_exit" })],
			[
				"新しいメッセージを受け取った",
				async (harness, workerId) => await harness.receive(workerId, DM, "まだ？"),
			],
		])("途中経過を送った後に%sなら、終わった時に知らせる", async (_label, work) => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);
			harness.sendFrom(worker.id, DM, "始めます");
			await work(harness, worker.id);

			harness.finishRun(0);
			await settleMicrotasks();

			expect(harness.stopped.map(({ to }) => to)).toEqual([DM.address]);
		});

		it("実行が失敗したら、報告を終えた相手にも知らせる", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);
			harness.sendFrom(worker.id, DM, "終わった");

			harness.settleRun(0, { status: "failed", reason: "usage_limit", message: "limit" });
			await settleMicrotasks();

			expect(harness.stopped).toMatchObject([
				{ to: DM.address, stopped: { reason: "run_failed", detail: "usage_limit: limit" } },
			]);
		});

		it("返事を送れない相手には届けず、一覧に理由と発言を残す", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("整理", HEARTBEAT);
			await harness.waitForRuns(1);

			harness.finishRun(0, "済んだ");
			await settleMicrotasks();

			expect(harness.stopped).toEqual([]);
			expect(harness.service.show(worker.id)).toMatchObject({
				worker: { lastStop: { reason: "finished", lastText: "済んだ", at: NOW } },
			});
		});

		it("前に止まるまでに受け取った相手には、次に止まった時は知らせない", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);
			harness.finishRun(0);
			await settleMicrotasks();
			harness.stopped.length = 0;

			await harness.receive(worker.id, CHANNEL, "続き");
			await harness.waitForRuns(2);
			harness.finishRun(1);
			await settleMicrotasks();

			expect(harness.stopped.map(({ to }) => to)).toEqual([CHANNEL.address]);
		});

		it("通知の失敗を記録し、ほかの相手には知らせる", async () => {
			const harness = await createHarness();
			harness.notify.mockRejectedValueOnce(new Error("Unknown Channel"));
			const worker = await harness.begin("調査", CHANNEL);
			await harness.waitForRuns(1);
			await harness.receive(worker.id, DM, "これも");

			harness.finishRun(0);
			await settleMicrotasks();

			expect(harness.stopped).toHaveLength(2);
			expect(harness.logs).toContainEqual(
				expect.objectContaining({ event: "worker.stop_notice_failed" }),
			);
		});
	});

	describe("メッセージの受け取り", () => {
		it("実行中なら割り込みで渡し、実行が最後まで終わってから配送済みにする", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);

			await harness.receive(worker.id, CHANNEL, "方針変更");

			const steered = harness.sessions[0]?.steer.mock.calls[0]?.[0];
			expect(steered?.kind).toBe("session_message");
			expect(parse(steered)).toMatchObject({
				type: "luna.session.message.v1",
				subject: CHANNEL.label,
				data: { from: CHANNEL.address, workerTitle: null, text: "方針変更" },
			});
			expect(harness.latest(worker.id).messages[0]?.deliveredAt).toBeNull();

			harness.finishRun(0);
			await settleMicrotasks();

			expect(harness.runs).toHaveLength(1);
			expect(harness.latest(worker.id).messages[0]?.deliveredAt).toBe(NOW);
		});

		it("実行の終わり際に届いて渡せなかったメッセージは、同じセッションで続けて渡す", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);

			harness.finishRun(0);
			// 実行のPromiseが解決した後、続きの判断が走る前に届いた状況を作る。
			await Promise.resolve();
			await harness.receive(worker.id, DM, "間に合った？");
			await harness.waitForRuns(2);

			const delivered = [
				...(harness.sessions[0]?.steer.mock.calls.map(([steered]) => steered) ?? []),
				...(harness.runs[1]?.inputs ?? []),
			];
			expect(kinds(delivered)).toEqual(["session_message"]);
			expect(harness.runs[1]?.sessionId).toBe("session-1");
		});

		it("停止中なら前回のセッションを開き直し、メッセージと一覧を渡す", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);
			harness.finishRun(0);
			await settleMicrotasks();

			await harness.receive(worker.id, CHANNEL, "続きを");
			await harness.waitForRuns(2);

			expect(harness.restoreSession).toHaveBeenCalledExactlyOnceWith(
				{ kind: "worker", workerId: worker.id },
				"session-1",
				STANDARD.model,
			);
			expect(kinds(harness.runs[1]?.inputs)).toEqual(["session_message", "worker_board"]);
			expect(harness.latest(worker.id).running).toBe(true);
		});

		it("記録を開き直せなければ、これまでのメッセージを含む依頼から始め直す", async () => {
			const harness = await createHarness({ restore: async () => undefined });
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);
			harness.finishRun(0);
			await settleMicrotasks();

			await harness.receive(worker.id, DM, "続きを");
			await harness.waitForRuns(2);

			expect(kinds(harness.runs[1]?.inputs)).toEqual(["worker_assignment", "worker_board"]);
			expect(parse(harness.runs[1]?.inputs[0])).toMatchObject({
				resume: null,
				messages: [{ from: DM.label, to: `worker:${worker.id}`, text: "続きを" }],
			});
			expect(harness.latest(worker.id).messages[0]?.deliveredAt).toBe(NOW);
			expect(harness.logs).toContainEqual(
				expect.objectContaining({ event: "worker.session_restore_failed", level: "warn" }),
			);
		});

		it("作業エージェントからのメッセージには、送り主のタイトルを付ける", async () => {
			const harness = await createHarness();
			const sender = await harness.begin("設計", DM);
			const receiver = await harness.begin("実装", DM);
			await harness.waitForRuns(2);

			await harness.receive(receiver.id, workerParty(sender.id), "この形で");

			expect(parse(harness.sessions[1]?.steer.mock.calls[0]?.[0])).toMatchObject({
				data: { workerTitle: "設計" },
			});
		});

		it("別の作業エージェントの停止の通知で動き出し、それで止まっても通知は続かない", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);
			harness.finishRun(0);
			await settleMicrotasks();
			harness.stopped.length = 0;

			harness.service.receiveEvent(worker.id, stoppedEvent());
			await harness.waitForRuns(2);
			expect(kinds(harness.runs[1]?.inputs)).toEqual(["session_stopped", "worker_board"]);

			harness.finishRun(1);
			await settleMicrotasks();
			expect(harness.stopped).toEqual([]);
		});

		it("知らない作業エージェントへのメッセージを拒否する", async () => {
			const harness = await createHarness();

			await expect(harness.receive("missing", DM, "x")).rejects.toThrow("Unknown worker missing");
		});
	});

	describe("バックグラウンド実行", () => {
		async function finishWithBackground(harness: Harness) {
			const worker = await harness.begin("build", DM);
			await harness.waitForRuns(1);
			harness.sessions[0]?.background.start();
			harness.finishRun(0);
			await settleMicrotasks();
			return worker;
		}

		it("残っていれば止まらずに待ち、完了通知で同じセッションを続ける", async () => {
			const harness = await createHarness();
			const worker = await finishWithBackground(harness);
			expect(harness.latest(worker.id).running).toBe(true);

			harness.sessions[0]?.background.settle(true);
			await harness.waitForRuns(2);

			expect(harness.runs[1]).toEqual({ sessionId: "session-1", inputs: [] });
		});

		it("待っている間に届いたメッセージで続ける", async () => {
			const harness = await createHarness();
			const worker = await finishWithBackground(harness);

			await harness.receive(worker.id, DM, "急いで");
			await harness.waitForRuns(2);

			expect(kinds(harness.runs[1]?.inputs)).toEqual(["session_message"]);
			expect(harness.sessions[0]?.steer).not.toHaveBeenCalled();
		});

		it("通知なしにすべて止まったら停止する", async () => {
			const harness = await createHarness();
			const worker = await finishWithBackground(harness);

			harness.sessions[0]?.background.settle(false);
			await settleMicrotasks();

			expect(harness.runs).toHaveLength(1);
			expect(harness.latest(worker.id).running).toBe(false);
		});

		it("待っている間に止めると、バックグラウンド実行も止めてセッションを閉じる", async () => {
			const harness = await createHarness();
			const worker = await finishWithBackground(harness);

			await harness.stop(worker.id, DM);
			await settleMicrotasks();

			expect(harness.sessions[0]?.stopBackground).toHaveBeenCalledOnce();
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(harness.runs).toHaveLength(1);
		});
	});

	describe("session_stop", () => {
		it("実行を中断し、止めた相手以外に知らせる", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);

			await harness.stop(worker.id, CHANNEL, "不要になった");
			await settleMicrotasks();

			expect(harness.sessions[0]?.abort).toHaveBeenCalledOnce();
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(harness.stopped).toMatchObject([
				{ to: DM.address, stopped: { reason: "stopped", detail: "不要になった" } },
			]);
			expect(harness.stopped).toHaveLength(1);
			expect(harness.latest(worker.id).lastStop).toMatchObject({
				reason: "stopped",
				by: CHANNEL.label,
			});
		});

		it("止めた後のメッセージで再開し、止められた事情を最初に伝える", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);
			await harness.receive(worker.id, DM, "読まれなかった依頼");
			await harness.stop(worker.id, DM, "方針を変える");

			// 前のセッションを閉じ終える前に届いても、閉じてから開き直す。
			await harness.receive(worker.id, DM, "新しい方針で");
			await harness.waitForRuns(2);

			expect(harness.calls.slice(-1)).toEqual(["close:session-1"]);
			const inputs = harness.runs[1]?.inputs;
			expect(kinds(inputs)).toEqual([
				"worker_resume",
				"session_message",
				"session_message",
				"worker_board",
			]);
			expect(parse(inputs?.[0])).toEqual({
				cause: "stopped",
				by: DM.label,
				reason: "方針を変える",
			});
			expect(parse(inputs?.[1])).toMatchObject({ data: { text: "読まれなかった依頼" } });
		});

		it("セッションを開いている間に止めると、入力を作らずに閉じる", async () => {
			const opening = Promise.withResolvers<void>();
			const harness = await createHarness();
			harness.openSession.mockImplementationOnce(async (origin) => {
				await opening.promise;
				return harness.createSession(origin);
			});
			const worker = await harness.begin("調査", DM);

			await harness.stop(worker.id, DM);
			opening.resolve();
			await settleMicrotasks();

			expect(harness.runs).toEqual([]);
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(harness.latest(worker.id).sessionId).toBeNull();
		});

		it("停止中のものと自分自身は止められない", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);

			await expect(
				harness.service.stop(harness.callerOf(worker.id), workerParty(worker.id), worker.id, null),
			).rejects.toThrow("cannot stop itself");
			harness.finishRun(0);
			await settleMicrotasks();
			await expect(harness.stop(worker.id, DM)).rejects.toThrow("is not running");
		});
	});

	it("止めた実行からの送信・開始・停止を受け付けない", async () => {
		const harness = await createHarness();
		const worker = await harness.begin("調査", DM);
		const other = await harness.begin("別の作業", DM);
		await harness.waitForRuns(2);
		const caller = harness.callerOf(worker.id);
		expect(harness.service.titleOfCaller(caller)).toBe("調査");

		await harness.stop(worker.id, DM);

		expect(() => harness.service.titleOfCaller(caller)).toThrow("is not running in this session");
		await expect(
			harness.service.begin(caller, workerParty(worker.id), input("続き")),
		).rejects.toThrow("is not running in this session");
		await expect(
			harness.service.stop(caller, workerParty(worker.id), other.id, null),
		).rejects.toThrow("is not running in this session");
	});

	it("作業エージェントが別の作業エージェントを始め、止まった知らせを受け取れる", async () => {
		const harness = await createHarness();
		const parent = await harness.begin("全体", DM);
		await harness.waitForRuns(1);

		const child = await harness.service.begin(
			harness.callerOf(parent.id),
			workerParty(parent.id),
			input("部分"),
		);
		await harness.waitForRuns(2);
		harness.finishRun(1, "部分ができた");
		await settleMicrotasks();

		expect(harness.stopped).toMatchObject([
			{
				to: { kind: "worker", workerId: parent.id },
				stopped: { worker: { workerId: child.id }, lastText: "部分ができた" },
			},
		]);
	});

	describe("再起動", () => {
		it("シャットダウンで実行を中断し、動作中の印を残して閉じ終える", async () => {
			const harness = await createHarness();
			const worker = await harness.begin("調査", DM);
			await harness.waitForRuns(1);

			await harness.service.drain();

			expect(harness.sessions[0]?.abort).toHaveBeenCalled();
			expect(harness.sessions[0]?.close).toHaveBeenCalledOnce();
			expect(harness.latest(worker.id)).toMatchObject({ running: true, lastStop: null });
			expect(harness.stopped).toEqual([]);
			await expect(harness.receive(worker.id, DM, "x")).rejects.toThrow("intake is stopped");
		});

		it("起動時に動作中だったものだけを、中断したと伝えて再開する", async () => {
			const harness = await createHarness({
				workers: [
					stored({ id: "running", running: true, sessionId: "session-old" }),
					stored({ id: "stopped" }),
				],
			});
			await harness.waitForRuns(1);

			expect(harness.restoreSession).toHaveBeenCalledExactlyOnceWith(
				{ kind: "worker", workerId: "running" },
				"session-old",
				STANDARD.model,
			);
			expect(kinds(harness.runs[0]?.inputs)).toEqual(["worker_resume", "worker_board"]);
			expect(parse(harness.runs[0]?.inputs[0])).toEqual({ cause: "interrupted" });
			expect(harness.latest("running").interruptions).toBe(1);

			harness.finishRun(0);
			await settleMicrotasks();
			expect(harness.latest("running").interruptions).toBe(0);
		});

		it("中断が5回続いたものは再開せずに停止し、待っている相手へ知らせる", async () => {
			const harness = await createHarness({
				workers: [stored({ id: "w", running: true, interruptions: 4, startedBy: DM })],
			});
			await settleMicrotasks();

			expect(harness.runs).toEqual([]);
			expect(harness.latest("w")).toMatchObject({
				running: false,
				lastStop: { reason: "interrupted" },
			});
			expect(harness.stopped).toMatchObject([
				{ to: DM.address, stopped: { reason: "interrupted", messages: ["w の依頼"] } },
			]);
		});
	});

	describe("一覧と検索", () => {
		it("一覧には動作中のものと24時間以内に動いたものの状態だけを、開始の新しい順に載せる", async () => {
			const harness = await createHarness({
				workers: [
					stored({ id: "old", updatedAt: YESTERDAY }),
					stored({ id: "first", createdAt: YESTERDAY, updatedAt: NOW, lastStop: STOP }),
					stored({
						id: "second",
						createdAt: NOW,
						updatedAt: NOW,
						running: true,
						messages: [message({ id: "m1", text: "途中の報告" })],
						lastStop: { ...STOP, reason: "run_failed" },
					}),
				],
			});

			expect(harness.service.recent()).toEqual([
				{ workerId: "second", title: "second", running: true, stopReason: null },
				{ workerId: "first", title: "first", running: false, stopReason: "finished" },
			]);
		});

		it("検索の結果では長い本文を切り詰め、1件の閲覧では全文を返す", async () => {
			const harness = await createHarness({
				workers: [
					stored({
						id: "recent",
						updatedAt: NOW,
						messages: [message({ id: "m1", text: "あ".repeat(1001) })],
						lastStop: { ...STOP, lastText: "い".repeat(1000) },
					}),
				],
			});

			expect(harness.service.search(ANY)).toMatchObject([
				{
					workerId: "recent",
					lastMessage: { text: "あ".repeat(1000), truncated: true },
					lastStop: { lastText: "い".repeat(1000), truncated: false },
				},
			]);
			expect(harness.service.show("recent")).toMatchObject({
				worker: { lastMessage: { text: "あ".repeat(1001), truncated: false } },
				messages: [{ from: DM.label, to: "worker:recent" }],
			});
		});

		it.each([
			["本文の語", { query: "かぎ" }, ["a"]],
			["停止中", { running: false }, ["b", "a"]],
			["開始日時の範囲", { since: "2026-12-30T00:00:00.000Z" }, ["b"]],
			["件数", { limit: 1 }, ["b"]],
		])("古いものも含めて%sで絞り、更新の新しい順に返す", async (_label, search, expected) => {
			const harness = await createHarness({
				workers: [
					stored({
						id: "a",
						createdAt: YESTERDAY,
						updatedAt: YESTERDAY,
						messages: [message({ id: "m1", text: "探すかぎ" })],
					}),
					stored({ id: "b", createdAt: NOW, updatedAt: NOW }),
				],
			});

			const found = harness.service.search({ ...ANY, ...search });

			expect(found.map((worker) => worker["workerId"])).toEqual(expected);
		});
	});
});

type FakeSession = {
	id: string;
	background: FakeBackground;
	hasBackground: FakeBackground["hasBackground"];
	waitForBackground: FakeBackground["waitForBackground"];
	stopBackground: FakeBackground["stopBackground"];
	run: Mock<AgentSession["run"]>;
	steer: Mock<AgentSession["steer"]>;
	abort: Mock<AgentSession["abort"]>;
	observe: Mock<AgentSession["observe"]>;
	setModel: Mock<AgentSession["setModel"]>;
	prepare: Mock<AgentSession["prepare"]>;
	close: Mock<AgentSession["close"]>;
	status: Mock<AgentSession["status"]>;
};

type Harness = Awaited<ReturnType<typeof createHarness>>;

const ANY = {
	query: undefined,
	running: undefined,
	since: undefined,
	until: undefined,
	limit: 20,
};

const STOP = {
	at: YESTERDAY,
	reason: "finished",
	detail: null,
	lastText: null,
	by: null,
	messageCount: 0,
} as const;

async function createHarness(
	options: Readonly<{ restore?: RestoreAgentSession; workers?: readonly Worker[] }> = {},
) {
	const calls: string[] = [];
	const runs: Array<{ sessionId: string; inputs: readonly AgentInputMessage[] }> = [];
	const settlers: Array<(result: AgentRunResult) => void> = [];
	const sessions: FakeSession[] = [];
	const owners = new Map<string, string>();
	let idCount = 0;

	function createSession(origin: ToolOrigin, sessionId?: string) {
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
			run: vi.fn<AgentSession["run"]>((inputs) => {
				background.consume();
				runs.push({ sessionId: id, inputs });
				return new Promise<AgentRunResult>((resolve) => {
					settlers.push(resolve);
				});
			}),
			steer: vi.fn<AgentSession["steer"]>(),
			abort: vi.fn<AgentSession["abort"]>(async () => {
				settlers[runs.findLastIndex((run) => run.sessionId === id)]?.({ status: "aborted" });
			}),
			observe: vi.fn<AgentSession["observe"]>(),
			setModel: vi.fn<AgentSession["setModel"]>(),
			prepare: vi.fn<AgentSession["prepare"]>(),
			close: vi.fn<AgentSession["close"]>(async () => {
				calls.push(`close:${id}`);
			}),
			status: vi.fn<AgentSession["status"]>(),
		};
		sessions.push(session);
		const ownerId = `owner-${String(index)}`;
		if (origin.kind === "worker") owners.set(origin.workerId, ownerId);
		return { ownerId, session };
	}

	const openSession = vi.fn<OpenAgentSession>(async (origin) => createSession(origin));
	const restoreSession = vi.fn<RestoreAgentSession>(
		options.restore ?? (async (origin, sessionId) => createSession(origin, sessionId)),
	);
	const stopped: Array<{
		to: Parameters<WorkerStopNotifierPort["notifyStopped"]>[0];
		worker: SessionParty;
		stopped: Parameters<WorkerStopNotifierPort["notifyStopped"]>[2];
	}> = [];
	const notify = vi.fn(async () => undefined);
	const saved = new Map<string, Worker>();
	const save = vi.fn(async (worker: Worker) => {
		saved.set(worker.id, worker);
	});
	const logger = createRecordingLogger();
	const service = new WorkerService({
		createId: () => `id-${String(++idCount)}`,
		logger,
		notifier: {
			notifyStopped: async (to, worker, content) => {
				stopped.push({ to, worker, stopped: content });
				await notify();
			},
		},
		now: () => new Date(NOW),
		openSession,
		releaseTools: async (ownerId) => {
			calls.push(`release:${ownerId}`);
		},
		restoreSession,
		store: { loadAll: async () => options.workers ?? [], save },
	});
	await service.start();

	const settleRun = (index: number, result: AgentRunResult): void => {
		const settle = settlers[index];
		if (settle === undefined) throw new Error(`run ${String(index)} is missing`);
		settle(result);
	};
	const callerOf = (workerId: string) => ({
		origin: { kind: "worker", workerId } as const,
		ownerId: owners.get(workerId) ?? "none",
	});
	return {
		// 実行 index のセッションで、モデルの発言以外の動きが起きたことにする。
		act: (index: number, activity: AgentSessionActivity): void => {
			const session = sessions.find(({ id }) => id === runs[index]?.sessionId);
			session?.observe.mock.calls.forEach(([listener]) => listener(activity));
		},
		begin: async (title: string, startedBy: SessionParty) =>
			await service.begin(HEARTBEAT_CALLER, startedBy, input(title)),
		callerOf,
		calls,
		createSession,
		finishRun: (index: number, finalText: string | null = null): void =>
			settleRun(index, { status: "completed", finalText }),
		latest: (workerId: string): Worker => {
			const worker = saved.get(workerId);
			if (worker === undefined) throw new Error(`worker ${workerId} was not saved`);
			return worker;
		},
		logs: logger.entries,
		notify,
		openSession,
		receive: async (workerId: string, from: SessionParty, text: string) =>
			await service.receive(workerId, {
				id: `mail-${String(++idCount)}`,
				from,
				workerTitle: null,
				text,
				sentAt: NOW,
			}),
		restoreSession,
		runs,
		save,
		sendFrom: (workerId: string, to: SessionParty, text: string): void =>
			service.recordSent(callerOf(workerId), {
				id: `mail-${String(++idCount)}`,
				from: workerParty(workerId),
				to,
				workerTitle: null,
				text,
				sentAt: NOW,
			}),
		service,
		sessions,
		settleRun,
		stop: async (workerId: string, by: SessionParty, reason: string | null = null) =>
			await service.stop(HEARTBEAT_CALLER, by, workerId, reason),
		stopped,
		waitForRuns: async (count: number) => {
			await settleMicrotasks();
			expect(runs).toHaveLength(count);
		},
	};
}

function input(title: string) {
	return { title, instructions: `${title}の依頼`, worker: STANDARD };
}

function kinds(inputs: readonly AgentInputMessage[] | undefined): readonly string[] {
	return inputs?.map((item) => item.kind) ?? [];
}

function parse(item: AgentInputMessage | undefined): unknown {
	return JSON.parse(item?.text ?? "null");
}

function boardIds(inputs: readonly AgentInputMessage[] | undefined): unknown {
	const board = parse(inputs?.find((item) => item.kind === "worker_board"));
	return Array.isArray(board)
		? board.map((worker: unknown) =>
				typeof worker === "object" && worker != null && "workerId" in worker
					? worker.workerId
					: undefined,
			)
		: undefined;
}

function stoppedEvent() {
	return createSessionStoppedEvent({
		id: "stopped-1",
		from: workerParty("w9"),
		stopped: {
			worker: { kind: "worker", workerId: "w9" },
			workerTitle: "別の作業",
			reason: "finished",
			detail: null,
			lastText: null,
			messages: [],
		},
		occurredAt: NOW,
	});
}

function message(overrides: Pick<Worker["messages"][number], "id" | "text">) {
	return {
		from: DM,
		to: workerParty("recent"),
		sentAt: YESTERDAY,
		deliveredAt: YESTERDAY,
		...overrides,
	};
}

function stored(overrides: Partial<Worker> & Pick<Worker, "id">): Worker {
	return {
		version: 1,
		title: overrides.id,
		instructions: `${overrides.id} の依頼`,
		worker: { name: STANDARD.name, ...STANDARD.model },
		startedBy: HEARTBEAT,
		running: false,
		interruptions: 0,
		createdAt: YESTERDAY,
		updatedAt: YESTERDAY,
		messages: [],
		lastStop: null,
		sessionId: null,
		...overrides,
	};
}
