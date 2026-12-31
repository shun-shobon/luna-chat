import { describe, expect, it, vi } from "vitest";

import { settleMicrotasks } from "../../../shared/testing/settle-microtasks";
import type { AcceptedConversationEvent } from "../../conversation/domain/conversation-session";
import type { LunaEvent } from "../../event/domain/luna-event";
import type { SessionAddress } from "../../messaging/domain/session-address";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { FieldCondition, Trigger, TriggerState } from "../domain/trigger";
import type { TriggerEvent, TriggerEventType } from "../domain/trigger-event";
import type { TriggerStateRecord } from "../ports/trigger-storage-port";
import { TriggerService } from "./trigger-service";

const START = Date.parse("2026-12-31T00:00:00.000Z");
const HOUR = 3_600_000;
const HOME_CHANGED = {
	type: "home.changed.v1",
	fields: ["entity_id", "new_state", "friendly_name"],
};
const DM = { kind: "dm_user", userId: "1" } as const;
const WORKER = { kind: "worker", workerId: "w1" } as const;
const RECEIVER = { key: "discord:dm:9:1", source: "discord", context: null };

describe("TriggerService", () => {
	describe("発火", () => {
		it("条件に合うイベントを、memoと元のイベントを分けて届け先へ渡す", async () => {
			const harness = await createHarness([trigger({ id: "home", to: DM, memo: "続きを話す" })]);

			harness.publish(changed("home"));
			harness.publish(changed("away"));
			await settleMicrotasks();

			expect(harness.delivered).toEqual([
				{
					to: DM,
					event: {
						id: "id-1",
						type: "luna.trigger.fired.v1",
						source: "luna/trigger",
						subject: "home",
						occurredAt: "2026-12-31T00:00:00.000Z",
						data: {
							reason: "fired",
							triggers: [{ id: "home", memo: "続きを話す", once: false, expiresAt: null }],
							event: changed("home").event,
						},
					},
				},
			]);
		});

		it("同じイベントに当たった同じ届け先のtriggerを1件にまとめ、違う届け先には別に渡す", async () => {
			const harness = await createHarness([
				trigger({ id: "a", to: DM }),
				trigger({ id: "b", to: WORKER }),
				trigger({ id: "c", to: DM }),
			]);

			harness.publish(changed("home"));
			await settleMicrotasks();

			expect(harness.delivered.map(({ to, event }) => [to, event.subject])).toEqual([
				[DM, "a, c"],
				[WORKER, "b"],
			]);
		});

		it("届け先がnewなら新しい実行として渡す", async () => {
			const harness = await createHarness([trigger({ id: "a", to: { kind: "new" } })]);

			harness.publish(changed("home"));
			await settleMicrotasks();

			expect(harness.execute).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ type: "luna.trigger.fired.v1" }),
			);
		});

		it("届け先がなければ、イベントを受け付けた会話へすぐに渡す", async () => {
			const harness = await createHarness([trigger({ id: "a", to: undefined })]);

			harness.publish(changed("home"));
			harness.publish({ ...changed("home"), receiver: RECEIVER });

			// 会話への受け渡しは、次の投稿が来る前に終わっている必要がある。
			expect(harness.accept).toHaveBeenCalledExactlyOnceWith({
				session: RECEIVER,
				event: expect.objectContaining({ subject: "a" }),
			});
		});

		it("Discordの時計が進んでいても、きっかけのイベントより後の時刻にする", async () => {
			const harness = await createHarness([trigger({ id: "a", to: DM })]);
			const event = changed("home", "2026-12-31T00:00:05.000Z");

			harness.publish(event);
			await settleMicrotasks();

			expect(harness.delivered[0]?.event.occurredAt).toBe("2026-12-31T00:00:05.001Z");
		});

		it("unlessにすべて合うイベントと、値のない項目の条件では発火しない", async () => {
			const harness = await createHarness([
				trigger({ id: "a", to: DM, unless: { entity_id: equals("person.owner") } }),
				trigger({ id: "b", to: DM, where: { friendly_name: equals("持ち主") } }),
			]);

			harness.publish(changed("home"));
			await settleMicrotasks();

			expect(harness.delivered).toEqual([]);
		});

		it("cooldownは対象ごとに数える", async () => {
			const harness = await createHarness([trigger({ id: "a", to: DM, cooldownSeconds: 30 })]);
			const other = changed("home", undefined, "person.guest");

			harness.publish(changed("home"));
			harness.publish(changed("home"));
			harness.publish(other);
			harness.advance(30_000);
			harness.publish(changed("home"));
			await settleMicrotasks();

			expect(harness.delivered.map(({ event }) => subjectOfSource(event))).toEqual([
				"person.owner",
				"person.guest",
				"person.owner",
			]);
		});
	});

	describe("once", () => {
		const once = trigger({
			id: "a",
			to: DM,
			once: true,
			cooldownSeconds: 0,
			expiresAt: "2027-01-01T00:00:00.000Z",
		});

		it("一度渡したら終わり、状態を保存する", async () => {
			const harness = await createHarness([once]);

			harness.publish(changed("home"));
			harness.publish(changed("home"));
			await settleMicrotasks();

			expect(harness.delivered).toHaveLength(1);
			expect(harness.saved()?.triggers).toMatchObject([
				{ id: "a", status: "done", fires: 1, lastFiredAt: "2026-12-31T00:00:00.000Z" },
			]);
		});

		it("渡せなければ発火しなかったものとして、次のイベントで渡す", async () => {
			const harness = await createHarness([once]);
			harness.deliverEvent.mockRejectedValueOnce(new Error("Unknown worker w1"));

			harness.publish(changed("home"));
			await settleMicrotasks();
			expect(harness.saved()?.triggers).toMatchObject([
				{ status: "waiting", fires: 0, lastFiredAt: null, lastFiredBySubject: {} },
			]);
			expect(harness.logs).toContainEqual(
				expect.objectContaining({ event: "trigger.delivery_failed", level: "warn" }),
			);

			harness.publish(changed("home"));
			await settleMicrotasks();
			expect(harness.saved()?.triggers).toMatchObject([{ status: "done", fires: 1 }]);
		});

		it("渡している間に読み直しても、渡せなければ待機に戻す", async () => {
			const harness = await createHarness([once]);
			const delivering = Promise.withResolvers<void>();
			harness.deliverEvent.mockReturnValueOnce(delivering.promise);
			harness.publish(changed("home"));

			await harness.service.reload();
			delivering.reject(new Error("Unknown Channel"));
			await settleMicrotasks();

			expect(harness.service.snapshot().triggers).toMatchObject([{ status: "waiting", fires: 0 }]);
		});

		it("再起動しても終わったままで、書き直すと待ち直す", async () => {
			const done: TriggerState = {
				id: "a",
				status: "done",
				fires: 1,
				lastFiredAt: "2026-12-30T00:00:00.000Z",
				lastFiredBySubject: {},
				definition: once.definition,
			};
			const harness = await createHarness([once], [done]);
			harness.publish(changed("home"));
			await settleMicrotasks();
			expect(harness.delivered).toEqual([]);

			harness.define([{ ...once, memo: "別の話", definition: { id: "a", memo: "別の話" } }]);
			await harness.service.reload();
			harness.publish(changed("home"));
			await settleMicrotasks();
			expect(harness.delivered).toHaveLength(1);
		});
	});

	describe("期限", () => {
		const waiting = trigger({
			id: "a",
			to: DM,
			expiresAt: "2026-12-31T01:00:00.000Z",
			onExpire: "来なかった",
		});

		it("一度も発火しないまま期限が来たら、on_expireを渡して終わる", async () => {
			const harness = await createHarness([waiting]);

			harness.advance(HOUR);
			await settleMicrotasks();
			harness.publish(changed("home"));
			await settleMicrotasks();

			expect(harness.delivered).toHaveLength(1);
			expect(harness.delivered[0]?.event.data).toEqual({
				reason: "expired",
				triggers: [
					{ id: "a", memo: "来なかった", once: false, expiresAt: "2026-12-31T01:00:00.000Z" },
				],
				event: null,
			});
			expect(harness.saved()?.triggers).toMatchObject([{ status: "expired" }]);
		});

		it("一度でも発火していれば、期限が来ても知らせない", async () => {
			const harness = await createHarness([waiting]);
			harness.publish(changed("home"));
			await settleMicrotasks();

			harness.advance(HOUR);
			await settleMicrotasks();

			expect(harness.delivered.map(({ event }) => event.data)).toEqual([
				expect.objectContaining({ reason: "fired" }),
			]);
		});

		it("停止中に来た期限を、起動した時に扱う", async () => {
			const harness = await createHarness([
				trigger({ ...waiting, expiresAt: "2026-12-30T00:00:00.000Z" }),
			]);
			await settleMicrotasks();

			expect(harness.delivered[0]?.event.data).toMatchObject({ reason: "expired" });
		});

		it("タイマーの上限より遠い期限も、途中で数え直して扱う", async () => {
			const harness = await createHarness([
				trigger({ ...waiting, expiresAt: "2027-01-30T00:00:00.000Z" }),
			]);

			harness.advance(20 * 24 * HOUR);
			await settleMicrotasks();
			expect(harness.delivered).toEqual([]);
			harness.advance(10 * 24 * HOUR);
			await settleMicrotasks();
			expect(harness.delivered).toHaveLength(1);
		});
	});

	describe("読み直し", () => {
		it("変更の通知をまとめて読み直し、消えたtriggerの状態を消す", async () => {
			const harness = await createHarness([trigger({ id: "a", to: DM })]);
			harness.define([trigger({ id: "b", to: DM })]);

			harness.notifyChanged();
			harness.notifyChanged();
			harness.advance(250);
			await settleMicrotasks();

			expect(harness.read).toHaveBeenCalledTimes(2);
			expect(harness.saved()?.triggers.map(({ id }) => id)).toEqual(["b"]);
		});

		it("不正な内容は反映せず、理由を残して前の内容で動き続ける", async () => {
			const harness = await createHarness([trigger({ id: "a", to: DM })]);
			harness.read.mockRejectedValueOnce(new Error("triggers.toml is invalid at a"));

			await harness.service.reload();
			harness.publish(changed("home"));
			await settleMicrotasks();

			expect(harness.delivered).toHaveLength(1);
			expect(harness.saved()).toMatchObject({
				error: "triggers.toml is invalid at a",
				triggers: [{ id: "a", fires: 1 }],
			});

			await harness.service.reload();
			await settleMicrotasks();
			expect(harness.saved()).toMatchObject({ error: null, triggers: [{ fires: 1 }] });
		});

		it("起動時に不正でも、前の状態を失わない", async () => {
			const state = { ...stateOf(trigger({ id: "a", to: DM })), fires: 3 };
			const harness = await createHarness([], [state], new Error("invalid"));
			await settleMicrotasks();

			expect(harness.service.snapshot()).toMatchObject({ error: "invalid", triggers: [] });
			expect(harness.saved()?.triggers).toEqual([{ ...state, problem: null }]);
		});

		it("保存した状態が壊れていたら記録し、待機から始める", async () => {
			const harness = await createHarness([trigger({ id: "a", to: DM })], new Error("broken"));

			expect(harness.logs).toContainEqual(
				expect.objectContaining({ event: "trigger.state_invalid", level: "error" }),
			);
			expect(harness.service.snapshot().triggers).toMatchObject([{ status: "waiting" }]);
		});
	});

	describe("使えないtrigger", () => {
		it("種類や項目のないtriggerだけを止め、理由を残して他は動かし続ける", async () => {
			const harness = await createHarness([
				trigger({ id: "type", to: DM, on: "github.notification" }),
				trigger({ id: "where", to: DM, where: { state: equals("home") } }),
				trigger({ id: "unless", to: DM, unless: { state: equals("away") } }),
				trigger({ id: "ok", to: DM }),
			]);

			harness.publish(changed("home"));
			await settleMicrotasks();

			expect(harness.delivered.map(({ event }) => event.subject)).toEqual(["ok"]);
			expect(harness.saved()?.triggers).toMatchObject([
				{ id: "type", status: "waiting", problem: expect.stringContaining("home.changed.v1") },
				{ id: "where", problem: expect.stringContaining("unknown field state") },
				{ id: "unless", problem: expect.stringContaining("unknown field state") },
				{ id: "ok", problem: null, fires: 1 },
			]);
			expect(harness.saved()?.error).toBeNull();
		});

		it("種類がそろうと、発火の記録を引き継いで再び待つ", async () => {
			const harness = await createHarness([trigger({ id: "a", to: DM })]);
			harness.publish(changed("home"));
			harness.defineEventTypes([]);
			await harness.service.reload();
			await harness.service.reload();
			harness.publish(changed("home"));

			harness.defineEventTypes([HOME_CHANGED]);
			await harness.service.reload();
			harness.publish(changed("home"));
			await settleMicrotasks();

			expect(harness.saved()?.triggers).toMatchObject([{ problem: null, fires: 2 }]);
			// 同じ理由は、読み直すたびに記録しない。
			expect(harness.logs.filter(({ event }) => event === "trigger.unavailable")).toHaveLength(1);
		});

		it("止まっている間に期限が来ても、on_expireを渡す", async () => {
			const harness = await createHarness([
				trigger({
					id: "a",
					to: DM,
					on: "github.notification",
					expiresAt: "2026-12-31T01:00:00.000Z",
					onExpire: "来なかった",
				}),
			]);

			harness.advance(HOUR);
			await settleMicrotasks();

			expect(harness.delivered[0]?.event.data).toMatchObject({ reason: "expired" });
		});
	});

	it("newで始めた実行の終わりを待たずに、届け先への受け渡しの完了を知らせる", async () => {
		const harness = await createHarness([
			trigger({ id: "a", to: DM }),
			trigger({ id: "b", to: { kind: "new" } }),
		]);
		const delivering = Promise.withResolvers<void>();
		const executing = Promise.withResolvers<{ status: "completed" }>();
		harness.deliverEvent.mockReturnValueOnce(delivering.promise);
		harness.execute.mockReturnValueOnce(executing.promise);
		harness.publish(changed("home"));

		let settled = false;
		const settling = harness.service.settleDeliveries().then(() => {
			settled = true;
		});
		await settleMicrotasks();
		expect(settled).toBe(false);

		delivering.resolve();
		await settling;
		executing.resolve({ status: "completed" });
	});

	it("停止した後はイベントも期限も扱わず、渡している途中のものを待つ", async () => {
		const harness = await createHarness([
			trigger({ id: "a", to: DM, expiresAt: "2026-12-31T01:00:00.000Z", onExpire: "x" }),
		]);
		const delivering = Promise.withResolvers<void>();
		harness.deliverEvent.mockReturnValueOnce(delivering.promise);
		harness.publish(changed("home"));

		let drained = false;
		const draining = harness.service.drain().then(() => {
			drained = true;
		});
		harness.publish(changed("home", undefined, "person.guest"));
		harness.advance(HOUR);
		await settleMicrotasks();
		expect(drained).toBe(false);

		delivering.resolve();
		await draining;
		expect(harness.deliverEvent).toHaveBeenCalledOnce();
		expect(harness.closeWatcher).toHaveBeenCalledOnce();
	});
});

async function createHarness(
	initial: readonly Trigger[],
	savedStates: readonly TriggerState[] | Error = [],
	readError?: Error,
) {
	let triggers = initial;
	let eventTypes: readonly TriggerEventType[] = [HOME_CHANGED];
	let nowMs = START;
	let idCount = 0;
	let onChange = (): void => undefined;
	const timers = new Set<{ at: number; callback: () => void }>();
	const saved: TriggerStateRecord[] = [];
	const delivered: Array<{ to: SessionAddress; event: LunaEvent }> = [];
	const deliverEvent = vi.fn<(to: SessionAddress, event: LunaEvent) => Promise<void>>(
		async () => undefined,
	);
	const accept = vi.fn((_input: AcceptedConversationEvent) => true);
	const execute = vi.fn(async (_event: LunaEvent) => ({ status: "completed" }) as const);
	const read = vi.fn(async () => triggers);
	if (readError !== undefined) read.mockRejectedValueOnce(readError);
	const closeWatcher = vi.fn(async () => undefined);
	const logger = createRecordingLogger();
	const service = new TriggerService({
		clock: {
			now: () => new Date(nowMs),
			setTimer: (delayMs, callback) => {
				const timer = { at: nowMs + delayMs, callback };
				timers.add(timer);
				return { cancel: () => timers.delete(timer) };
			},
		},
		conversation: { accept },
		createId: () => `id-${String(++idCount)}`,
		definitions: { read },
		eventTypes: () => eventTypes,
		executor: { execute },
		logger,
		reloadDebounceMs: 250,
		sessions: {
			deliverEvent: async (to, event) => {
				delivered.push({ to, event });
				await deliverEvent(to, event);
			},
		},
		states: {
			load: async () => {
				if (savedStates instanceof Error) throw savedStates;
				return savedStates;
			},
			save: async (record) => {
				saved.push(record);
			},
		},
		watcher: {
			start: async (input) => {
				onChange = input.onChange;
			},
			close: closeWatcher,
		},
	});
	await service.start();
	return {
		accept,
		advance: (ms: number): void => {
			nowMs += ms;
			for (const timer of timers) {
				if (timer.at > nowMs) continue;
				timers.delete(timer);
				timer.callback();
			}
		},
		closeWatcher,
		define: (next: readonly Trigger[]): void => {
			triggers = next;
		},
		defineEventTypes: (next: readonly TriggerEventType[]): void => {
			eventTypes = next;
		},
		deliverEvent,
		delivered,
		execute,
		logs: logger.entries,
		notifyChanged: (): void => onChange(),
		publish: (event: TriggerEvent): void => service.publish(event),
		read,
		saved: () => saved.at(-1),
		service,
	};
}

function equals(value: string): FieldCondition {
	return { kind: "equals", values: [value] };
}

function trigger(overrides: Partial<Trigger> & Pick<Trigger, "id" | "to">): Trigger {
	return {
		on: "home.changed.v1",
		where: { new_state: equals("home") },
		unless: undefined,
		memo: "memo",
		cooldownSeconds: 0,
		once: false,
		expiresAt: null,
		onExpire: null,
		definition: { id: overrides.id },
		...overrides,
	};
}

function stateOf(source: Trigger): TriggerState {
	return {
		id: source.id,
		status: "waiting",
		fires: 0,
		lastFiredAt: null,
		lastFiredBySubject: {},
		definition: source.definition,
	};
}

function changed(
	newState: string,
	occurredAt = "2026-12-30T23:59:59.000Z",
	entityId = "person.owner",
): TriggerEvent {
	const fields = { entity_id: entityId, new_state: newState, friendly_name: null };
	return {
		event: {
			id: `source-${entityId}`,
			type: "home.changed.v1",
			source: "home",
			subject: entityId,
			occurredAt,
			data: fields,
		},
		fields,
	};
}

function subjectOfSource(event: LunaEvent): unknown {
	const { data } = event;
	if (typeof data !== "object" || data == null || !("event" in data)) return undefined;
	const source = data["event"];
	return typeof source === "object" && source != null && "subject" in source
		? source["subject"]
		: undefined;
}
