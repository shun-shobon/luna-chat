import { z } from "zod";

import type { SessionParty } from "../../messaging/domain/session-address";
import type { ToolOrigin } from "../../tool/domain/tool";
import { defineTool } from "../../tool/ports/tool-provider";
import type { ToolDefinition, ToolProvider } from "../../tool/ports/tool-provider";
import type { WorkerService } from "../application/worker-service";
import type { WorkerCatalog, WorkerChoice } from "../domain/worker";

// 再生では検索と閲覧も記録だけして非同期に返すため、この2つは Promise で受ける。
type WorkerTools = Readonly<{
	begin: (
		...input: Parameters<WorkerService["begin"]>
	) => Promise<Readonly<{ id: string; worker: Readonly<{ name: string }> }>>;
	stop: WorkerService["stop"];
	search: (
		...input: Parameters<WorkerService["search"]>
	) => Promise<ReturnType<WorkerService["search"]>>;
	show: (...input: Parameters<WorkerService["show"]>) => Promise<ReturnType<WorkerService["show"]>>;
}>;

const DEFAULT_LIST_LIMIT = 20;

function boundedText(maximum: number) {
	return z.string().trim().min(1).max(maximum);
}

function startInputSchema(workers: WorkerCatalog) {
	const [first, ...rest] = workers.choices;
	return z.strictObject({
		title: boundedText(120),
		instructions: boundedText(20_000),
		worker: z.enum([first.name, ...rest.map((choice) => choice.name)]).optional(),
	});
}

function describeStart(workers: WorkerCatalog): string {
	const choices = workers.choices.map(
		(choice) =>
			`- ${choice.name}${choice.name === workers.defaultName ? " (default)" : ""}: ${choice.description}`,
	);
	return [
		"Start a worker, a separate session that carries out long work while you stay available. Returns its address at once; pass it as to in session_message.",
		"Choose the worker that fits the work; omit worker to use the default.",
		...choices,
	].join("\n");
}

function findWorker(workers: WorkerCatalog, name: string | undefined): WorkerChoice {
	const wanted = name ?? workers.defaultName;
	const worker = workers.choices.find((choice) => choice.name === wanted);
	if (worker === undefined) throw new Error(`Unknown worker ${wanted}`);
	return worker;
}

const stopInputSchema = z.strictObject({
	workerId: boundedText(200),
	reason: boundedText(2_000).optional(),
});
const listInputSchema = z.strictObject({
	query: boundedText(200).optional(),
	running: z.boolean().optional(),
	since: z.iso.datetime({ offset: true }).optional(),
	until: z.iso.datetime({ offset: true }).optional(),
	limit: z.number().int().min(1).max(50).optional(),
});
const showInputSchema = z.strictObject({ workerId: boundedText(200) });

// 選択肢は設定の読み直しで変わるため、定義を求められるたびにその時点の選択肢で組み立てる。
export function createWorkerToolProvider(
	input: Readonly<{
		tools: WorkerTools;
		partyOf: (origin: ToolOrigin) => SessionParty;
		catalog: () => WorkerCatalog;
	}>,
): ToolProvider {
	return Object.freeze({
		get definitions() {
			return workerDefinitions(input.tools, input.partyOf, input.catalog());
		},
		release: async () => {},
	});
}

function workerDefinitions(
	tools: WorkerTools,
	partyOf: (origin: ToolOrigin) => SessionParty,
	workers: WorkerCatalog,
): readonly ToolDefinition[] {
	return Object.freeze([
		defineTool({
			name: "session_start",
			description: describeStart(workers),
			inputSchema: startInputSchema(workers),
			parseInput: (input) => ({
				title: input.title,
				instructions: input.instructions,
				worker: findWorker(workers, input.worker),
			}),
			execute: async (input, execution) => {
				const started = await tools.begin(execution, partyOf(execution.origin), input);
				return {
					address: { kind: "worker", workerId: started.id },
					worker: started.worker.name,
				};
			},
			describeTarget: () => null,
		}),
		defineTool({
			name: "session_stop",
			description:
				"Stop a running worker. Workers it started keep running. A message to a stopped worker makes it continue, and it is told that it was stopped and why.",
			inputSchema: stopInputSchema,
			parseInput: (input) => input,
			execute: async (input, execution) => {
				await tools.stop(
					execution,
					partyOf(execution.origin),
					input.workerId,
					input.reason ?? null,
				);
				return { workerId: input.workerId, running: false };
			},
			describeTarget: (input) => ({ kind: "worker", workerId: input.workerId }),
		}),
		defineTool({
			name: "session_list",
			description:
				"Find workers, newest update first, including ones that stopped long ago. query matches the title, the instructions, or a message; since and until bound the start time (ISO 8601).",
			inputSchema: listInputSchema,
			parseInput: (input) => ({
				query: input.query,
				running: input.running,
				since: input.since,
				until: input.until,
				limit: input.limit ?? DEFAULT_LIST_LIMIT,
			}),
			execute: async (input) => ({ workers: await tools.search(input) }),
			describeTarget: () => null,
		}),
		defineTool({
			name: "session_show",
			description:
				"Read one worker in full: its instructions, every message it received and sent, and why it last stopped with its last words.",
			inputSchema: showInputSchema,
			parseInput: (input) => input,
			execute: async (input) => await tools.show(input.workerId),
			describeTarget: (input) => ({ kind: "worker", workerId: input.workerId }),
		}),
	]);
}
