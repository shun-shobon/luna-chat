import type { Context } from "@deepseek-ai/cordis";
import { describe, expect, it } from "vitest";

import { createLunaContext } from "./context";

describe("LogService", () => {
	it("LoggerPort への出力を出力先へ書き、直近ログにも残す", async () => {
		const { root, lines } = await createContext();

		root.log.logger.info("sample.happened", { value: 1 });
		await root.log.flush();

		expect(lines.map((line) => parseLine(line))).toContainEqual(
			expect.objectContaining({ level: "info", event: "sample.happened", details: { value: 1 } }),
		);
		expect(root.log.recent()).toContainEqual(
			expect.objectContaining({ level: "info", event: "sample.happened" }),
		);
	});

	it("プラグインの起動の失敗を plugin.failed として記録する", async () => {
		const { root } = await createContext();

		const loading = root.plugin({
			name: "broken-plugin",
			apply: () => {
				throw new Error("apply failed");
			},
		});

		await expect(loading).rejects.toThrow("apply failed");
		expect(root.log.recent()).toContainEqual(
			expect.objectContaining({
				level: "error",
				event: "plugin.failed",
				details: expect.stringContaining('"plugin":"broken-plugin"'),
			}),
		);
	});

	it("後片付けの失敗を plugin.failed として記録する", async () => {
		const { root } = await createContext();
		const fiber = await root.plugin({
			name: "broken-cleanup",
			apply: (ctx: Context) => {
				ctx.effect(() => () => {
					throw new Error("dispose failed");
				});
			},
		});

		await fiber.dispose();

		expect(root.log.recent()).toContainEqual(
			expect.objectContaining({
				level: "error",
				event: "plugin.failed",
				details: expect.stringContaining("dispose failed"),
			}),
		);
	});

	it("Cordis の warn を plugin.warned として記録し、info は記録しない", async () => {
		const { root } = await createContext();

		root.logger("sample").warn("careful");
		root.logger("sample").info("loaded");

		const events = root.log.recent().map((record) => record.event);
		expect(events).toContain("plugin.warned");
		expect(events).toHaveLength(1);
	});
});

async function createContext(): Promise<Readonly<{ root: Context; lines: string[] }>> {
	const lines: string[] = [];
	const root = await createLunaContext({
		log: {
			level: "info",
			now: () => new Date(0),
			destination: { write: (line: string) => void lines.push(line) },
		},
	});
	return { root, lines };
}

function parseLine(line: string): unknown {
	return JSON.parse(line);
}
