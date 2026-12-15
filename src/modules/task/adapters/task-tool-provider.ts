import { isAbsolute } from "node:path";

import { z } from "zod";

import { defineTool } from "../../tool/ports/tool-provider";
import type { ToolDefinition, ToolProvider } from "../../tool/ports/tool-provider";
import type { TaskService } from "../application/task-service";
import { taskReportKindSchema, taskStatusSchema } from "../domain/task";
import type { WorkerCatalog, WorkerChoice } from "../domain/task";

// 再生では検索と閲覧も記録だけして非同期に返すため、この2つは Promise で受ける。
type TaskBoard = Pick<TaskService, "cancel" | "create" | "message" | "report"> &
	Readonly<{
		search: (
			...input: Parameters<TaskService["search"]>
		) => Promise<ReturnType<TaskService["search"]>>;
		show: (...input: Parameters<TaskService["show"]>) => Promise<ReturnType<TaskService["show"]>>;
	}>;

const DEFAULT_LIST_LIMIT = 20;

function boundedText(maximum: number) {
	return z.string().trim().min(1).max(maximum);
}

function createInputSchema(workers: WorkerCatalog) {
	const [first, ...rest] = workers.choices;
	return z.strictObject({
		title: boundedText(120),
		instructions: boundedText(20_000),
		worker: z.enum([first.name, ...rest.map((choice) => choice.name)]).optional(),
	});
}

function describeTaskCreate(workers: WorkerCatalog): string {
	const choices = workers.choices.map(
		(choice) =>
			`- ${choice.name}${choice.name === workers.defaultName ? " (default)" : ""}: ${choice.description}`,
	);
	return [
		"Delegate long work to a background worker. Returns the task id at once; the worker reports back later.",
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
const messageInputSchema = z.strictObject({ task_id: boundedText(200), text: boundedText(8_000) });
const cancelInputSchema = z.strictObject({
	task_id: boundedText(200),
	reason: boundedText(2_000).optional(),
});
const listInputSchema = z.strictObject({
	query: boundedText(200).optional(),
	status: z.array(taskStatusSchema).min(1).optional(),
	since: z.iso.datetime({ offset: true }).optional(),
	until: z.iso.datetime({ offset: true }).optional(),
	limit: z.number().int().min(1).max(50).optional(),
});
const showInputSchema = z.strictObject({ task_id: boundedText(200) });
const reportInputSchema = z.strictObject({
	kind: taskReportKindSchema,
	summary: boundedText(4_000),
	artifacts: z.array(z.string().refine(isAbsolute, "Artifact paths must be absolute")).optional(),
});

// 選択肢は設定の読み直しで変わるため、定義を求められるたびにその時点の選択肢で組み立てる。
export function createTaskBoardToolProvider(
	tasks: TaskBoard,
	workers: () => WorkerCatalog,
): ToolProvider {
	return Object.freeze({
		get definitions() {
			return taskBoardDefinitions(tasks, workers());
		},
		release: async () => {},
	});
}

function taskBoardDefinitions(tasks: TaskBoard, workers: WorkerCatalog): readonly ToolDefinition[] {
	return Object.freeze([
		defineTool({
			name: "task_create",
			description: describeTaskCreate(workers),
			inputSchema: createInputSchema(workers),
			parseInput: (input) => ({
				title: input.title,
				instructions: input.instructions,
				worker: findWorker(workers, input.worker),
			}),
			execute: async (input, execution) => {
				const task = await tasks.create(execution.origin, input);
				return { task_id: task.id, worker: task.worker.name, status: task.status };
			},
			describeTarget: () => null,
		}),
		defineTool({
			name: "task_message",
			description:
				"Send an answer, a correction, or new instructions to a background task. Sending to a task that already ended (completed, failed, or cancelled) resumes it: the worker continues from its earlier conversation, and its reports then come to you.",
			inputSchema: messageInputSchema,
			parseInput: (input) => input,
			execute: async (input, execution) => ({
				task_id: input.task_id,
				status: await tasks.message(execution.origin, input.task_id, input.text),
			}),
			describeTarget: (input) => ({ kind: "task", taskId: input.task_id }),
		}),
		defineTool({
			name: "task_cancel",
			description:
				"Stop a background task that is still open. A stopped task can be resumed later with task_message.",
			inputSchema: cancelInputSchema,
			parseInput: (input) => input,
			execute: async (input, execution) => ({
				task_id: input.task_id,
				status: await tasks.cancel(execution.origin, input.task_id, input.reason ?? null),
			}),
			describeTarget: (input) => ({ kind: "task", taskId: input.task_id }),
		}),
		defineTool({
			name: "task_list",
			description:
				"Find background tasks visible here, newest update first, including tasks that ended long ago. query matches the title, the instructions, or a report summary; since and until bound the creation time (ISO 8601).",
			inputSchema: listInputSchema,
			parseInput: (input) => ({
				query: input.query,
				statuses: input.status,
				since: input.since,
				until: input.until,
				limit: input.limit ?? DEFAULT_LIST_LIMIT,
			}),
			execute: async (input, execution) => ({
				tasks: await tasks.search(execution.origin, input),
			}),
			describeTarget: () => null,
		}),
		defineTool({
			name: "task_show",
			description:
				"Read one background task in full: its instructions, every report with artifacts, and every message.",
			inputSchema: showInputSchema,
			parseInput: (input) => input,
			execute: async (input, execution) => await tasks.show(execution.origin, input.task_id),
			describeTarget: (input) => ({ kind: "task", taskId: input.task_id }),
		}),
	]);
}

export function createTaskReportToolProvider(tasks: TaskBoard): ToolProvider {
	return Object.freeze({
		definitions: Object.freeze([
			defineTool({
				name: "task_report",
				description:
					"Report on the task you are working on. progress only updates the task board; milestone, question, result, and failure are delivered to the requester. question, result, and failure end your work.",
				inputSchema: reportInputSchema,
				parseInput: (input) => input,
				execute: async (input, execution) => {
					const reported = await tasks.report(execution, {
						kind: input.kind,
						summary: input.summary,
						artifacts: input.artifacts ?? [],
					});
					return { seq: reported.seq, status: reported.status };
				},
				describeTarget: () => null,
			}),
		]),
		release: async () => {},
	});
}
