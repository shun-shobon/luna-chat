import type { Context } from "@deepseek-ai/cordis";
import { describe, expect, it } from "vitest";

import { createLunaContext } from "./context";
import type { LifecycleStages } from "./lifecycle";

describe("LifecycleService", () => {
	it("アプリ全体の終了は、全員の受付停止 → 全員の完了待ち → 全員の後片付けの順に進む", async () => {
		const root = await createContext();
		const calls: string[] = [];
		const firstDrain = Promise.withResolvers<void>();
		root.lifecycle.register(recordingStages("first", calls, { drain: firstDrain.promise }));
		root.lifecycle.register(recordingStages("second", calls));

		const shutdown = root.lifecycle.shutdown({ drain: true });
		await waitForCall(calls, "second.drain");
		const beforeFirstDrained = [...calls];
		firstDrain.resolve();
		const failures = await shutdown;

		expect(beforeFirstDrained).toEqual([
			"first.stopIntake",
			"second.stopIntake",
			"first.drain",
			"second.drain",
		]);
		expect(calls).toEqual([...beforeFirstDrained, "first.close", "second.close"]);
		expect(failures).toEqual([]);
	});

	it("1つの段が失敗しても残りの段と他の登録を進め、失敗を集めて返す", async () => {
		const root = await createContext();
		const calls: string[] = [];
		const stopFailure = new Error("stop failed");
		const closeFailure = new Error("close failed");
		root.lifecycle.register({
			stopIntake: () => {
				throw stopFailure;
			},
			drain: async () => {
				calls.push("failing.drain");
			},
			close: async () => {
				throw closeFailure;
			},
		});
		root.lifecycle.register(recordingStages("other", calls));

		const failures = await root.lifecycle.shutdown({ drain: true });

		expect(failures).toEqual([stopFailure, closeFailure]);
		expect(calls).toEqual(["other.stopIntake", "failing.drain", "other.drain", "other.close"]);
	});

	it("プラグインを外すと、その登録の段だけを順に行い、他の登録には触れない", async () => {
		const root = await createContext();
		const calls: string[] = [];
		const drained = Promise.withResolvers<void>();
		root.lifecycle.register(recordingStages("other", calls));
		const fiber = await root.plugin({
			name: "sample-lifecycle",
			inject: ["lifecycle"],
			apply: (ctx: Context) => {
				ctx.lifecycle.register(recordingStages("plugin", calls, { drain: drained.promise }));
			},
		});

		const disposing = fiber.dispose();
		await waitForCall(calls, "plugin.drain");
		const beforeDrained = [...calls];
		drained.resolve();
		await disposing;

		expect(beforeDrained).toEqual(["plugin.stopIntake", "plugin.drain"]);
		expect(calls).toEqual(["plugin.stopIntake", "plugin.drain", "plugin.close"]);
	});

	it("起動の段は登録した順に1つずつ進め、失敗したら残りを起動しない", async () => {
		const root = await createContext();
		const calls: string[] = [];
		const firstStarted = Promise.withResolvers<void>();
		const failure = new Error("start failed");
		root.lifecycle.register({
			start: async () => {
				calls.push("first.start");
				await firstStarted.promise;
				calls.push("first.started");
			},
		});
		root.lifecycle.register({
			start: () => {
				calls.push("second.start");
				throw failure;
			},
		});
		root.lifecycle.register({
			start: () => {
				calls.push("third.start");
			},
		});

		const starting = root.lifecycle.start();
		await waitForCall(calls, "first.start");
		const beforeFirstStarted = [...calls];
		firstStarted.resolve();

		await expect(starting).rejects.toBe(failure);
		expect(beforeFirstStarted).toEqual(["first.start"]);
		expect(calls).toEqual(["first.start", "first.started", "second.start"]);
	});

	it("起動した後に登録したものは、次に start を呼んだ時に起動し、起動済みのものは起動し直さない", async () => {
		const root = await createContext();
		const calls: string[] = [];
		root.lifecycle.register({ start: () => void calls.push("first.start") });
		await root.lifecycle.start();

		root.lifecycle.register({ start: () => void calls.push("second.start") });
		await root.lifecycle.start();

		expect(calls).toEqual(["first.start", "second.start"]);
	});

	it("中断の合図が来ていたら次の起動へ進まない", async () => {
		const root = await createContext();
		const calls: string[] = [];
		const controller = new AbortController();
		root.lifecycle.register({
			start: () => {
				calls.push("first.start");
				controller.abort(new Error("startup aborted"));
			},
		});
		root.lifecycle.register({ start: () => void calls.push("second.start") });

		await expect(root.lifecycle.start(controller.signal)).rejects.toThrow("startup aborted");
		expect(calls).toEqual(["first.start"]);
	});

	it("完了待ちを飛ばす終了は、受付停止と後片付けだけを行い、後の dispose でも完了待ちをしない", async () => {
		const root = await createContext();
		const calls: string[] = [];
		const fiber = await root.plugin({
			name: "sample-lifecycle",
			inject: ["lifecycle"],
			apply: (ctx: Context) => {
				ctx.lifecycle.register(recordingStages("plugin", calls));
			},
		});

		await root.lifecycle.shutdown({ drain: false });
		await fiber.dispose();

		expect(calls).toEqual(["plugin.stopIntake", "plugin.close"]);
	});

	it("アプリ全体の終了で済んだ段は、後の dispose でやり直さない", async () => {
		const root = await createContext();
		const calls: string[] = [];
		const fiber = await root.plugin({
			name: "sample-lifecycle",
			inject: ["lifecycle"],
			apply: (ctx: Context) => {
				ctx.lifecycle.register(recordingStages("plugin", calls));
			},
		});

		await root.lifecycle.shutdown({ drain: true });
		await fiber.dispose();

		expect(calls).toEqual(["plugin.stopIntake", "plugin.drain", "plugin.close"]);
	});

	it("外した時の段の失敗は、残りの段を行った上で plugin.failed として記録する", async () => {
		const root = await createContext();
		const calls: string[] = [];
		const fiber = await root.plugin({
			name: "failing-lifecycle",
			inject: ["lifecycle"],
			apply: (ctx: Context) => {
				ctx.lifecycle.register({
					stopIntake: () => {
						throw new Error("stop failed");
					},
					close: () => {
						calls.push("close");
					},
				});
			},
		});

		await fiber.dispose();

		expect(calls).toEqual(["close"]);
		expect(root.log.recent()).toContainEqual(
			expect.objectContaining({ level: "error", event: "plugin.failed" }),
		);
	});
});

async function createContext(): Promise<Context> {
	return await createLunaContext({
		log: { level: "info", now: () => new Date(0), destination: { write: () => undefined } },
	});
}

function recordingStages(
	name: string,
	calls: string[],
	waits: Readonly<{ drain?: Promise<void> }> = {},
): LifecycleStages {
	return {
		stopIntake: () => {
			calls.push(`${name}.stopIntake`);
		},
		drain: async () => {
			calls.push(`${name}.drain`);
			await waits.drain;
		},
		close: async () => {
			calls.push(`${name}.close`);
		},
	};
}

async function waitForCall(calls: readonly string[], call: string): Promise<void> {
	await expect.poll(() => calls).toContain(call);
}
