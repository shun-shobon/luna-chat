import { describe, expect, it, vi } from "vitest";

import { settleMicrotasks } from "../../../shared/testing/settle-microtasks";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { TriggerEvent } from "../../trigger/domain/trigger-event";
import type { SourceDefinition, SourceExit } from "../domain/source";
import type { SourceOutput } from "../ports/source-process-port";
import type { SourceStateRecord } from "../ports/source-storage-port";
import { SourceService } from "./source-service";

const START = Date.parse("2026-12-31T00:00:00.000Z");
const MINUTE = 60_000;
const SUCCESS: SourceExit = { failure: null, stderr: "" };
const FAILURE: SourceExit = { failure: "exited with code 1", stderr: "timeout" };
const POLLING = source({ id: "github", intervalSeconds: 60 });
const RESIDENT = source({ id: "chat", intervalSeconds: null });

describe("SourceService", () => {
	describe("出来事", () => {
		it("書かれた行を、プログラムの終了を待たずにtriggerへ渡す", async () => {
			const harness = await createHarness([RESIDENT]);

			harness.write("chat", { event: "message", subject: "a", fields: { author: "x" } });
			await settleMicrotasks();

			expect(harness.published).toMatchObject([
				{ event: { type: "chat.message", source: "source/chat" }, fields: { author: "x" } },
			]);
			expect(harness.saved()?.sources).toMatchObject([
				{
					id: "chat",
					status: "running",
					pid: 1,
					lastEvent: { at: "2026-12-31T00:00:00.000Z", type: "chat.message", subject: "a" },
				},
			]);
		});

		it("不正な行と長すぎる行は捨てて理由を残し、次の行から続ける", async () => {
			const harness = await createHarness([RESIDENT]);

			harness.write("chat", { event: "unknown", subject: "a", fields: {} });
			await settleMicrotasks();
			expect(harness.saved()?.sources[0]?.lastInvalidLine?.reason).toContain("unknown event");
			harness.running("chat").output.onOversizedLine();
			harness.write("chat", { event: "message", subject: "b", fields: {} });
			await settleMicrotasks();

			expect(harness.published.map(({ event }) => event.subject)).toEqual(["b"]);
			expect(harness.saved()?.sources[0]?.lastInvalidLine?.reason).toBe("line is too long");
			expect(harness.events("source.line_invalid")).toHaveLength(2);
		});
	});

	describe("実行し直し", () => {
		it("定期実行は、終わってからinterval_seconds後に実行し直す", async () => {
			const harness = await createHarness([POLLING]);

			await harness.exit("github", SUCCESS);
			expect(harness.service.snapshot().sources).toMatchObject([
				{ status: "waiting", nextRunAt: "2026-12-31T00:01:00.000Z", consecutiveFailures: 0 },
			]);
			harness.advance(MINUTE - 1);
			expect(harness.starts).toHaveLength(1);
			harness.advance(1);

			expect(harness.starts).toHaveLength(2);
			expect(harness.events("source.failed")).toEqual([]);
		});

		it("常駐は、正常に終わっても失敗として10秒後に起動し直す", async () => {
			const harness = await createHarness([RESIDENT]);

			await harness.exit("chat", SUCCESS);

			expect(harness.service.snapshot().sources).toMatchObject([
				{
					nextRunAt: "2026-12-31T00:00:10.000Z",
					consecutiveFailures: 1,
					lastFailure: { reason: expect.stringContaining("no interval_seconds") },
				},
			]);
		});

		it.each([
			["定期実行", POLLING, [60, 120, 240, 480, 600, 600]],
			["常駐", RESIDENT, [10, 20, 40, 80, 160, 320, 600]],
			["600秒より長い定期実行", { ...POLLING, intervalSeconds: 3_600 }, [3_600, 3_600]],
		])("%sの失敗が続くと、間隔を延ばす", async (_label, definition, expected) => {
			const harness = await createHarness([definition]);
			const delays: number[] = [];

			for (const _ of expected) {
				await harness.exit(definition.id, FAILURE);
				const before = harness.now();
				const nextRunAt = Date.parse(harness.service.snapshot().sources[0]?.nextRunAt ?? "");
				delays.push((nextRunAt - before) / 1000);
				harness.advance(nextRunAt - before);
			}

			expect(delays).toEqual(expected);
		});

		it("失敗が5回続いた時に1度だけ知らせ、立て直してから再び続けば知らせる", async () => {
			const harness = await createHarness([POLLING]);
			const fail = async (times: number): Promise<void> => {
				for (let count = 0; count < times; count += 1) {
					await harness.exit("github", FAILURE);
					harness.advance(10 * MINUTE);
				}
			};

			await fail(4);
			expect(harness.published).toEqual([]);
			await fail(3);
			expect(harness.published).toMatchObject([
				{
					event: { type: "luna.source.failed.v1", subject: "github" },
					fields: { source_id: "github" },
				},
			]);
			expect(harness.saved()?.sources).toMatchObject([
				{ consecutiveFailures: 7, lastFailure: { reason: FAILURE.failure, stderr: "timeout" } },
			]);

			await harness.exit("github", SUCCESS);
			harness.advance(MINUTE);
			await fail(5);
			expect(harness.published).toHaveLength(2);
		});

		it("10分間動き続けたら、失敗の数を戻す", async () => {
			const harness = await createHarness([RESIDENT]);
			await harness.exit("chat", FAILURE);
			harness.advance(10_000);

			harness.advance(10 * MINUTE);
			expect(harness.service.snapshot().sources[0]?.consecutiveFailures).toBe(0);
			await harness.exit("chat", FAILURE);

			expect(harness.service.snapshot().sources[0]?.consecutiveFailures).toBe(1);
		});
	});

	describe("読み直し", () => {
		it("変わったものと消えたものを止め、変わっていないものは動かし続ける", async () => {
			const removed = source({ id: "mail" });
			const harness = await createHarness([RESIDENT, POLLING, removed]);
			const changed = { ...POLLING, command: "new" };
			const added = source({ id: "rss" });
			harness.define([RESIDENT, changed, added]);

			harness.notifyChanged();
			harness.notifyChanged();
			harness.advance(250);
			await settleMicrotasks();

			expect(harness.read).toHaveBeenCalledTimes(2);
			expect(harness.stopped).toEqual(["github", "mail"]);
			expect(harness.starts.slice(3)).toEqual(["new", "rss"]);
			expect(harness.saved()?.sources.map(({ id }) => id)).toEqual(["chat", "github", "rss"]);
		});

		it("止めた後に、使えるイベントの種類が変わったことを知らせてから始める", async () => {
			const harness = await createHarness([RESIDENT]);
			harness.define([source({ id: "rss" })]);
			harness.onEventTypesChanged.mockImplementationOnce(async () => {
				expect(harness.service.eventTypes()).toEqual([{ type: "rss.message", fields: ["author"] }]);
				expect(harness.stopped).toEqual(["chat"]);
				expect(harness.starts).toEqual(["chat"]);
			});

			await harness.service.reload();

			expect(harness.onEventTypesChanged).toHaveBeenCalledOnce();
			expect(harness.starts).toEqual(["chat", "rss"]);
		});

		it("不正な内容は反映せず、理由を残して前の内容で動き続ける", async () => {
			const harness = await createHarness([RESIDENT]);
			harness.read.mockRejectedValueOnce(new Error("sources.toml is invalid"));

			await harness.service.reload();
			await settleMicrotasks();
			expect(harness.stopped).toEqual([]);
			expect(harness.saved()).toMatchObject({
				error: "sources.toml is invalid",
				sources: [{ id: "chat", status: "running" }],
			});

			await harness.service.reload();
			await settleMicrotasks();
			expect(harness.saved()).toMatchObject({ error: null });
			expect(harness.onEventTypesChanged).not.toHaveBeenCalled();
		});

		it("起動時に不正なら、何も動かさずに理由を残す", async () => {
			const harness = await createHarness([RESIDENT], new Error("invalid"));

			expect(harness.starts).toEqual([]);
			expect(harness.service.snapshot()).toMatchObject({ error: "invalid", sources: [] });
			expect(harness.events("source.config_invalid")).toHaveLength(1);
		});
	});

	describe("停止", () => {
		it("終わるまでに書かれた行を渡し終えてから解決し、実行し直さない", async () => {
			const harness = await createHarness([RESIDENT, POLLING]);
			await harness.exit("github", SUCCESS);
			const chat = harness.running("chat");
			harness.holdStop();

			let stopped = false;
			const stopping = harness.service.stop().then(() => {
				stopped = true;
			});
			await settleMicrotasks();
			expect(stopped).toBe(false);
			chat.output.onLine(JSON.stringify({ event: "message", subject: "last", fields: {} }));
			chat.finish(SUCCESS);
			await stopping;
			harness.advance(10 * MINUTE);

			expect(harness.published.map(({ event }) => event.subject)).toEqual(["last"]);
			expect(harness.starts).toEqual(["chat", "github"]);
			expect(harness.closeWatcher).toHaveBeenCalledOnce();
		});

		it("読み直しの途中で止めても、新しいものを始めない", async () => {
			const harness = await createHarness([RESIDENT]);
			const chat = harness.running("chat");
			harness.holdStop();
			harness.define([source({ id: "rss" })]);

			const reloading = harness.service.reload();
			await settleMicrotasks();
			const stopping = harness.service.stop();
			chat.finish(SUCCESS);
			await Promise.all([reloading, stopping]);

			expect(harness.starts).toEqual(["chat"]);
		});
	});
});

async function createHarness(initial: readonly SourceDefinition[], readError?: Error) {
	let definitions = initial;
	let nowMs = START;
	let onChange = (): void => undefined;
	let idCount = 0;
	let stopsImmediately = true;
	const timers = new Set<{ at: number; callback: () => void }>();
	const published: TriggerEvent[] = [];
	const saved: SourceStateRecord[] = [];
	const starts: string[] = [];
	const stopped: string[] = [];
	// 動いているプログラムを、コマンドごとに持つ。
	const processes = new Map<string, { output: SourceOutput; finish(exit: SourceExit): void }>();
	const read = vi.fn(async () => definitions);
	if (readError !== undefined) read.mockRejectedValueOnce(readError);
	const onEventTypesChanged = vi.fn(async () => undefined);
	const closeWatcher = vi.fn(async () => undefined);
	const logger = createRecordingLogger();
	const service = new SourceService({
		clock: {
			now: () => new Date(nowMs),
			setTimer: (delayMs, callback) => {
				const timer = { at: nowMs + delayMs, callback };
				timers.add(timer);
				return { cancel: () => timers.delete(timer) };
			},
		},
		createId: () => `id-${String(++idCount)}`,
		definitions: { read },
		logger,
		onEventTypesChanged,
		process: {
			start: (command, output) => {
				starts.push(command);
				const exited = Promise.withResolvers<SourceExit>();
				processes.set(command, { output, finish: (exit) => exited.resolve(exit) });
				return {
					pid: starts.length,
					exited: exited.promise,
					stop: () => {
						stopped.push(command);
						if (stopsImmediately) exited.resolve({ failure: "terminated by SIGTERM", stderr: "" });
					},
				};
			},
		},
		reloadDebounceMs: 250,
		states: {
			save: async (record) => {
				saved.push(record);
			},
		},
		triggers: { publish: (event) => published.push(event) },
		watcher: {
			start: async (input) => {
				onChange = input.onChange;
			},
			close: closeWatcher,
		},
	});
	await service.load();
	await service.start();
	const running = (command: string) => {
		const process = processes.get(command);
		if (process === undefined) throw new Error(`${command} is not running`);
		return process;
	};
	return {
		advance: (ms: number): void => {
			nowMs += ms;
			for (const timer of timers) {
				if (timer.at > nowMs) continue;
				timers.delete(timer);
				timer.callback();
			}
		},
		closeWatcher,
		define: (next: readonly SourceDefinition[]): void => {
			definitions = next;
		},
		events: (name: string) => logger.entries.filter(({ event }) => event === name),
		exit: async (command: string, exit: SourceExit): Promise<void> => {
			running(command).finish(exit);
			await settleMicrotasks();
		},
		holdStop: (): void => {
			stopsImmediately = false;
		},
		notifyChanged: (): void => onChange(),
		now: () => nowMs,
		onEventTypesChanged,
		published,
		read,
		running,
		saved: () => saved.at(-1),
		service,
		starts,
		stopped,
		write: (command: string, line: Readonly<Record<string, unknown>>): void => {
			running(command).output.onLine(JSON.stringify(line));
		},
	};
}

// コマンドはidと同じ名前にして、どの source の実行かを見分ける。
function source(overrides: Partial<SourceDefinition> & Pick<SourceDefinition, "id">) {
	return {
		command: overrides.id,
		intervalSeconds: 60,
		events: { message: ["author"] },
		...overrides,
	};
}
