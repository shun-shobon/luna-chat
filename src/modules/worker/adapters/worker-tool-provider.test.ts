import { describe, expect, it, vi } from "vitest";

import type { JsonValue } from "../../../shared/json";
import type { AgentTool } from "../../agent/ports/outbound/agent-session-port";
import { noReplyParty } from "../../messaging/domain/session-address";
import { createRecordingLogger } from "../../observability/testing/recording-logger";
import { createToolSet } from "../../tool/application/tool-set";
import type { ToolOrigin } from "../../tool/domain/tool";
import type { WorkerCatalog } from "../domain/worker";
import { createWorkerToolProvider } from "./worker-tool-provider";

const origin: ToolOrigin = {
	kind: "event",
	eventId: "event-1",
	eventType: "system.heartbeat.fired.v1",
	eventSource: "system/heartbeat",
};
const party = noReplyParty("system.heartbeat.fired.v1");
const execution = expect.objectContaining({ origin, ownerId: "owner-1" });
const catalog = {
	defaultName: "standard",
	choices: [
		{
			name: "standard",
			description: "Everyday research and production.",
			model: { provider: "openai-codex", model: "gpt-6.2-sol", thinking: "medium" },
		},
		{
			name: "deep",
			description: "Hard implementation and long reasoning.",
			model: { provider: "claude-code", model: "claude-opus-5-5", thinking: "high" },
		},
	],
} as const satisfies WorkerCatalog;

type WorkerTools = Parameters<typeof createWorkerToolProvider>[0]["tools"];

describe("createWorkerToolProvider", () => {
	it("session_startは実行元の相手を添えて開始し、宛先を返す", async () => {
		const service = createService();
		const tools = bind(service);

		const started = await call(tools, "session_start", { title: " 調査 ", instructions: "調べる" });
		await call(tools, "session_start", { title: "実装", instructions: "作る", worker: "deep" });

		expect(started).toEqual({
			address: { kind: "worker", workerId: "worker-1" },
			worker: "standard",
		});
		expect(service.begin.mock.calls).toEqual([
			[execution, party, { title: "調査", instructions: "調べる", worker: catalog.choices[0] }],
			[execution, party, { title: "実装", instructions: "作る", worker: catalog.choices[1] }],
		]);
	});

	it("session_startの説明に選択肢の名前と説明を並べ、既定を示す", () => {
		const description = tool(bind(createService()), "session_start").description;

		expect(description).toContain("- standard (default): Everyday research and production.");
		expect(description).toContain("- deep: Hard implementation and long reasoning.");
	});

	it("選択肢が変わると、次に束ねたツールから新しい選択肢を使う", async () => {
		const service = createService();
		let current: WorkerCatalog = catalog;
		const toolSet = createToolSet(
			[createWorkerToolProvider({ tools: service, partyOf: () => party, catalog: () => current })],
			createRecordingLogger(),
		);
		const before = toolSet.bind({ ownerId: "owner-1", origin });
		current = { defaultName: "standard", choices: [catalog.choices[0]] };
		const after = toolSet.bind({ ownerId: "owner-2", origin });
		const input = { title: "実装", instructions: "作る", worker: "deep" };

		await call(before, "session_start", input);
		const rejected = await tool(after, "session_start").execute(
			input,
			new AbortController().signal,
		);

		expect(service.begin).toHaveBeenCalledOnce();
		expect(rejected.isError).toBe(true);
	});

	it("session_stopは理由の省略をnullとして渡す", async () => {
		const service = createService();
		const tools = bind(service);

		await expect(call(tools, "session_stop", { workerId: "worker-1" })).resolves.toEqual({
			workerId: "worker-1",
			running: false,
		});
		await call(tools, "session_stop", { workerId: "worker-1", reason: "不要" });

		expect(service.stop.mock.calls).toEqual([
			[execution, party, "worker-1", null],
			[execution, party, "worker-1", "不要"],
		]);
	});

	it("session_listの省略した条件を未指定として渡し、件数は20件にする", async () => {
		const service = createService();
		const tools = bind(service);

		await expect(call(tools, "session_list", {})).resolves.toEqual({
			workers: [{ workerId: "worker-1" }],
		});
		await call(tools, "session_list", {
			query: " 散歩 ",
			running: false,
			since: "2026-12-01T00:00:00+09:00",
			until: "2026-12-15T00:00:00Z",
			limit: 50,
		});

		expect(service.search.mock.calls).toEqual([
			[{ query: undefined, running: undefined, since: undefined, until: undefined, limit: 20 }],
			[
				{
					query: "散歩",
					running: false,
					since: "2026-12-01T00:00:00+09:00",
					until: "2026-12-15T00:00:00Z",
					limit: 50,
				},
			],
		]);
	});

	it("session_showは指定した作業エージェントの全文を返す", async () => {
		const service = createService();

		await expect(call(bind(service), "session_show", { workerId: "worker-1" })).resolves.toEqual({
			worker: { workerId: "worker-1" },
		});
		expect(service.show).toHaveBeenCalledExactlyOnceWith("worker-1");
	});

	it.each([
		["空のtitle", "session_start", { title: " ", instructions: "x" }],
		["長すぎるtitle", "session_start", { title: "x".repeat(121), instructions: "x" }],
		["長すぎる依頼", "session_start", { title: "x", instructions: "x".repeat(20_001) }],
		["設定にないworker", "session_start", { title: "x", instructions: "x", worker: "opus" }],
		["空のworkerId", "session_stop", { workerId: "" }],
		["日時でないsince", "session_list", { since: "昨日" }],
		["上限を超えるlimit", "session_list", { limit: 51 }],
		["空のquery", "session_list", { query: " " }],
		["workerIdのないsession_show", "session_show", {}],
	])("%sを呼び出しの前に拒否する", async (_label, name, input) => {
		const service = createService();

		await expect(
			tool(bind(service), name).execute(input, new AbortController().signal),
		).resolves.toMatchObject({ isError: true });
		for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
	});
});

function createService() {
	return {
		begin: vi.fn<WorkerTools["begin"]>(async (_caller, _startedBy, input) => ({
			id: "worker-1",
			worker: { name: input.worker.name },
		})),
		stop: vi.fn<WorkerTools["stop"]>(async () => undefined),
		search: vi.fn<WorkerTools["search"]>(async () => [{ workerId: "worker-1" }]),
		show: vi.fn<WorkerTools["show"]>(async () => ({ worker: { workerId: "worker-1" } })),
	};
}

function bind(tools: WorkerTools): readonly AgentTool[] {
	return createToolSet(
		[createWorkerToolProvider({ tools, partyOf: () => party, catalog: () => catalog })],
		createRecordingLogger(),
	).bind({ ownerId: "owner-1", origin });
}

function tool(tools: readonly AgentTool[], name: string): AgentTool {
	const found = tools.find((candidate) => candidate.name === name);
	if (found === undefined) throw new Error(`Missing tool ${name}`);
	return found;
}

async function call(tools: readonly AgentTool[], name: string, input: JsonValue): Promise<unknown> {
	const result = await tool(tools, name).execute(input, new AbortController().signal);
	if (result.isError) throw new TypeError(`${name} failed: ${result.text}`);
	return JSON.parse(result.text);
}
