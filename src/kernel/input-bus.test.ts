import type { Context } from "@deepseek-ai/cordis";
import { describe, expect, it, vi } from "vitest";

import { createLunaContext } from "./context";
import { InputBus } from "./input-bus";
import type { InputSink } from "./input-bus";

describe("InputBus", () => {
	it("入力源へ受け口を渡し、プラグインを dispose すると止め、入れ直すと再び始める", async () => {
		const { root, sink } = await createContext();
		const stop = vi.fn(async () => undefined);
		const start = vi.fn((_sink: InputSink) => stop);
		const plugin = {
			name: "sample-input",
			inject: ["inputs"],
			apply: (ctx: Context) => {
				ctx.inputs.source("sample", start);
			},
		};

		const fiber = await root.plugin(plugin);
		const running = root.inputs.sources();
		await fiber.dispose();
		const stopped = root.inputs.sources();
		await root.plugin(plugin);
		const restarted = root.inputs.sources();

		expect(start).toHaveBeenCalledTimes(2);
		expect(start).toHaveBeenCalledWith(sink);
		expect(stop).toHaveBeenCalledTimes(1);
		expect(running).toEqual(["sample"]);
		expect(stopped).toEqual([]);
		expect(restarted).toEqual(["sample"]);
	});

	it("止める処理の完了を待ってから dispose を終える", async () => {
		const { root } = await createContext();
		const stopped = Promise.withResolvers<void>();
		const stop = vi.fn(async () => await stopped.promise);
		const fiber = await root.plugin({
			name: "slow-input",
			inject: ["inputs"],
			apply: (ctx: Context) => {
				ctx.inputs.source("slow", () => stop);
			},
		});

		let disposed = false;
		const disposing = fiber.dispose().then(() => {
			disposed = true;
		});
		await vi.waitFor(() => expect(stop).toHaveBeenCalled());
		const disposedBeforeStop = disposed;
		stopped.resolve();
		await disposing;

		expect(disposedBeforeStop).toBe(false);
		expect(disposed).toBe(true);
	});

	it("アプリ全体の終了では受付停止の段で入力源を止め、後の dispose では止め直さない", async () => {
		const { root } = await createContext();
		const stop = vi.fn(async () => undefined);
		const fiber = await root.plugin({
			name: "sample-input",
			inject: ["inputs"],
			apply: (ctx: Context) => {
				ctx.inputs.source("sample", () => stop);
			},
		});

		await root.lifecycle.shutdown({ drain: true });
		const afterShutdown = root.inputs.sources();
		await fiber.dispose();

		expect(stop).toHaveBeenCalledTimes(1);
		expect(afterShutdown).toEqual([]);
	});

	it("同じ名前の入力源は始めずに失敗する", async () => {
		const { root } = await createContext();
		root.inputs.source("sample", () => () => undefined);
		const start = vi.fn(() => () => undefined);

		expect(() => root.inputs.source("sample", start)).toThrow("Duplicate input source: sample");
		expect(start).not.toHaveBeenCalled();
	});

	it("入力源を始める処理が失敗したら登録しない", async () => {
		const { root } = await createContext();

		const starting = () =>
			root.inputs.source("broken", () => {
				throw new Error("start failed");
			});

		expect(starting).toThrow("start failed");
		expect(root.inputs.sources()).toEqual([]);
	});
});

async function createContext(): Promise<Readonly<{ root: Context; sink: InputSink }>> {
	const root = await createLunaContext({
		log: { level: "info", now: () => new Date(0), destination: { write: () => undefined } },
	});
	const sink: InputSink = {
		accept: () => true,
		acceptFollowUp: () => undefined,
		execute: async () => ({ status: "completed" }),
	};
	await root.plugin(InputBus, sink);
	return { root, sink };
}
