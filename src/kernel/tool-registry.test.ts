import type { Context } from "@deepseek-ai/cordis";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createActivityTable } from "../modules/tool/application/activity-table";
import type { ToolExecution, ToolOrigin } from "../modules/tool/domain/tool";
import { defineTool } from "../modules/tool/ports/tool-provider";
import type { ToolDefinition, ToolProvider } from "../modules/tool/ports/tool-provider";
import { createLunaContext } from "./context";
import type { ToolProfile } from "./tool-profile";

const origin: ToolOrigin = { kind: "event", eventId: "event-1", eventType: "test.v1" };
const execution = { ownerId: "owner-1", origin, activities: createActivityTable() };

describe("ToolRegistry", () => {
	it("プラグインが登録したツールは、そのプラグインを dispose すると消え、入れ直すと戻る", async () => {
		const root = await createContext();
		const plugin = toolPlugin(provider([echoTool("echo")]), ["conversation"]);
		const bound = root.tools.bind("conversation", execution);

		const fiber = await root.plugin(plugin);
		const loaded = names(bound.current().tools);
		await fiber.dispose();
		const disposed = names(bound.current().tools);
		await root.plugin(plugin);
		const reloaded = names(bound.current().tools);

		expect(loaded).toEqual(["echo"]);
		expect(disposed).toEqual([]);
		expect(reloaded).toEqual(["echo"]);
	});

	it("登録の順が違っても、名前順に並べた同じバイト列の一覧を返す", async () => {
		const first = await createContext();
		const second = await createContext();
		const alpha = provider([echoTool("alpha"), echoTool("delta")]);
		const beta = provider([echoTool("charlie"), echoTool("bravo")]);

		first.tools.register(alpha, { profiles: ["event"] });
		first.tools.register(beta, { profiles: ["event"] });
		second.tools.register(beta, { profiles: ["event"] });
		second.tools.register(alpha, { profiles: ["event"] });
		const firstJson = JSON.stringify(first.tools.bind("event", execution).current().tools);
		const secondJson = JSON.stringify(second.tools.bind("event", execution).current().tools);

		expect(firstJson).toBe(secondJson);
		expect(names(first.tools.bind("event", execution).current().tools)).toEqual([
			"alpha",
			"bravo",
			"charlie",
			"delta",
		]);
	});

	it.each<[string, ToolProfile[], ToolProfile[], ToolProfile]>([
		["同じプロファイル", ["conversation"], ["conversation"], "conversation"],
		["worker と worker:X", ["worker"], ["worker:minecraft"], "worker:minecraft"],
		["worker:X と worker", ["worker:minecraft"], ["worker"], "worker:minecraft"],
	])("%s で名前が重なる register は失敗する", async (_label, existing, added, session) => {
		const root = await createContext();
		root.tools.register(provider([echoTool("echo")]), { profiles: existing });

		expect(() => root.tools.register(provider([echoTool("echo")]), { profiles: added })).toThrow(
			"Duplicate tool name: echo",
		);
		expect(names(root.tools.bind(session, execution).current().tools)).toEqual(["echo"]);
	});

	it.each<[string, ToolProfile[], ToolProfile[]]>([
		["会話と作業エージェント", ["conversation", "event"], ["worker"]],
		["別の作業エージェント", ["worker:minecraft"], ["worker:codex"]],
	])("%s のように重ならないプロファイルなら同じ名前を登録できる", async (_label, left, right) => {
		const root = await createContext();

		root.tools.register(provider([echoTool("echo")]), { profiles: left });
		const registering = () =>
			root.tools.register(provider([echoTool("echo")]), { profiles: right });

		expect(registering).not.toThrow();
	});

	it("1つのプロバイダーの中で名前が重なれば register は失敗し、何も登録しない", async () => {
		const root = await createContext();
		const versionBefore = root.tools.version;

		expect(() =>
			root.tools.register(provider([echoTool("echo"), echoTool("echo")]), {
				profiles: ["event"],
			}),
		).toThrow("Duplicate tool name: echo");
		expect(root.tools.version).toBe(versionBefore);
		expect(root.tools.bind("event", execution).current().tools).toEqual([]);
	});

	it("プラグインの起動中に重複した register が失敗すると、プラグインの読み込みが失敗する", async () => {
		const root = await createContext();
		root.tools.register(provider([echoTool("echo")]), { profiles: ["event"] });

		const loading = root.plugin(toolPlugin(provider([echoTool("echo")]), ["event"]));

		await expect(loading).rejects.toThrow("Duplicate tool name: echo");
	});

	it("worker:X のセッションは worker と worker:X の登録を受け取り、他の作業エージェントの登録は受け取らない", async () => {
		const root = await createContext();
		root.tools.register(provider([echoTool("shared")]), { profiles: ["worker"] });
		root.tools.register(provider([echoTool("mine")]), { profiles: ["worker:minecraft"] });
		root.tools.register(provider([echoTool("other")]), { profiles: ["worker:codex"] });
		root.tools.register(provider([echoTool("talk")]), { profiles: ["conversation"] });

		const minecraft = names(root.tools.bind("worker:minecraft", execution).current().tools);
		const worker = names(root.tools.bind("worker", execution).current().tools);

		expect(minecraft).toEqual(["mine", "shared"]);
		expect(worker).toEqual(["shared"]);
	});

	it("遅延ツールは deferred に分けて返す", async () => {
		const root = await createContext();
		root.tools.register(provider([echoTool("eager")]), { profiles: ["event"] });
		root.tools.register(provider([echoTool("lazy")]), { profiles: ["event"], deferred: true });

		const list = root.tools.bind("event", execution).current();

		expect(names(list.tools)).toEqual(["eager"]);
		expect(names(list.deferred)).toEqual(["lazy"]);
	});

	it("version が変わらない限り current は同じオブジェクトを返し、登録が変わると新しい一覧を返す", async () => {
		const root = await createContext();
		root.tools.register(provider([echoTool("first")]), { profiles: ["event"] });
		const bound = root.tools.bind("event", execution);
		const versionBefore = root.tools.version;

		const before = bound.current();
		const again = bound.current();
		const dispose = root.tools.register(provider([echoTool("second")]), { profiles: ["event"] });
		const added = bound.current();
		await dispose();
		const removed = bound.current();

		expect(again).toBe(before);
		expect(added).not.toBe(before);
		expect(names(added.tools)).toEqual(["first", "second"]);
		expect(names(removed.tools)).toEqual(["first"]);
		expect(root.tools.version).toBe(versionBefore + 2);
	});

	it("実行元と signal を渡して実行し、成功を記録する", async () => {
		const root = await createContext();
		const execute = vi.fn(async (input: { value: string }, _execution: ToolExecution) => ({
			echoed: input.value,
		}));
		root.tools.register(provider([echoTool("echo", execute)]), { profiles: ["event"] });
		const [tool] = root.tools.bind("event", execution).current().tools;

		const result = await tool?.execute({ value: "hi" }, new AbortController().signal);

		expect(result).toEqual({ text: JSON.stringify({ echoed: "hi" }), images: [], isError: false });
		expect(execute).toHaveBeenCalledWith(
			{ value: "hi" },
			expect.objectContaining({ ownerId: "owner-1", origin }),
		);
		expect(root.log.recent()).toContainEqual(
			expect.objectContaining({ level: "info", event: "tool.succeeded" }),
		);
	});

	it("外された後に古い一覧から呼ばれたら、実行せずにエラー結果を返して記録する", async () => {
		const root = await createContext();
		const execute = vi.fn(async () => null);
		const fiber = await root.plugin(toolPlugin(provider([echoTool("echo", execute)]), ["event"]));
		const [stale] = root.tools.bind("event", execution).current().tools;

		await fiber.dispose();
		const result = await stale?.execute({ value: "hi" }, new AbortController().signal);

		expect(result).toEqual({
			text: "Tool echo is no longer available.",
			images: [],
			isError: true,
		});
		expect(execute).not.toHaveBeenCalled();
		expect(root.log.recent()).toContainEqual(
			expect.objectContaining({
				level: "warn",
				event: "tool.failed",
				details: JSON.stringify({
					error: "Tool echo is no longer available.",
					ownerId: "owner-1",
					toolName: "echo",
				}),
			}),
		);
	});

	it("外す時は実行中の呼び出しを中断し、その終了を待ってから dispose を終える", async () => {
		const root = await createContext();
		const started = Promise.withResolvers<AbortSignal>();
		const finished = Promise.withResolvers<void>();
		const execute = async (_input: { value: string }, toolExecution: ToolExecution) => {
			started.resolve(toolExecution.signal);
			await new Promise<void>((resolve) => {
				toolExecution.signal.addEventListener("abort", () => resolve(), { once: true });
			});
			await finished.promise;
			throw new Error("aborted");
		};
		const fiber = await root.plugin(toolPlugin(provider([echoTool("slow", execute)]), ["event"]));
		const [tool] = root.tools.bind("event", execution).current().tools;
		const call = tool?.execute({ value: "hi" }, new AbortController().signal);
		const signal = await started.promise;

		let disposed = false;
		const disposing = fiber.dispose().then(() => {
			disposed = true;
		});
		await vi.waitFor(() => expect(signal.aborted).toBe(true));
		const disposedBeforeSettle = disposed;
		finished.resolve();
		await disposing;

		expect(disposedBeforeSettle).toBe(false);
		await expect(call).resolves.toEqual({ text: "aborted", images: [], isError: true });
	});

	it("release は今登録されているプロバイダーへ一度ずつ渡し、失敗を記録して残りも解放する", async () => {
		const root = await createContext();
		const failure = new Error("release failed");
		const failingRelease = vi.fn(async () => {
			throw failure;
		});
		const sharedRelease = vi.fn(async () => undefined);
		const failing: ToolProvider = { definitions: [echoTool("first")], release: failingRelease };
		const shared: ToolProvider = { definitions: [echoTool("second")], release: sharedRelease };
		root.tools.register(failing, { profiles: ["conversation"] });
		root.tools.register(shared, { profiles: ["conversation"] });
		root.tools.register(shared, { profiles: ["worker"] });

		await root.tools.release("owner-1");

		expect(failingRelease).toHaveBeenCalledWith("owner-1");
		expect(sharedRelease).toHaveBeenCalledTimes(1);
		expect(root.log.recent()).toContainEqual(
			expect.objectContaining({ level: "warn", event: "tool.provider_release_failed" }),
		);
	});
});

async function createContext(): Promise<Context> {
	return await createLunaContext({
		log: { level: "info", now: () => new Date(0), destination: { write: () => undefined } },
	});
}

function toolPlugin(toolProvider: ToolProvider, profiles: readonly ToolProfile[]) {
	return {
		name: "sample-tools",
		inject: ["tools"],
		apply: (ctx: Context) => {
			ctx.tools.register(toolProvider, { profiles });
		},
	};
}

function echoTool(
	name: string,
	execute: (input: { value: string }, execution: ToolExecution) => Promise<unknown> = async () =>
		null,
): ToolDefinition {
	return defineTool({
		name,
		description: `Echo by ${name}.`,
		inputSchema: z.strictObject({ value: z.string().min(1) }),
		parseInput: (input) => input,
		execute,
		describeTarget: (input) => ({ value: input.value }),
	});
}

function provider(definitions: readonly ToolDefinition[]): ToolProvider {
	return { definitions, release: async () => {} };
}

function names(tools: readonly Readonly<{ name: string }>[]): readonly string[] {
	return tools.map((tool) => tool.name);
}
