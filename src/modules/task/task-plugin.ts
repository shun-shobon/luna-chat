import { randomUUID } from "node:crypto";

import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import { workerCatalogOf } from "../../kernel/agent-runtime";
import { PROMPT_ORDER } from "../../kernel/prompt-order";
import { SerialQueue } from "../../shared/serial-queue";
import { isDiscordGuildSession } from "../discord/domain/discord-event";
import { JsonFileTaskStore } from "./adapters/json-file-task-store";
import {
	createTaskBoardToolProvider,
	createTaskReportToolProvider,
} from "./adapters/task-tool-provider";
import { TaskService } from "./application/task-service";
import type { TaskBoardStatus, WorkerCatalog, WorkerChoice } from "./domain/task";
import { TASK_BOARD_INSTRUCTIONS, TASK_WORKER_INSTRUCTIONS } from "./task-instructions";

declare module "@deepseek-ai/cordis" {
	interface Context {
		tasks: TasksService;
	}
}

// 作業エージェントの選択肢。設定の選択肢に、プラグインが足した選択肢を続ける。
class WorkerChoices {
	private readonly base: WorkerCatalog;
	private readonly added: WorkerChoice[] = [];

	constructor(base: WorkerCatalog) {
		this.base = base;
	}

	catalog(): WorkerCatalog {
		const [first, ...rest] = this.base.choices;
		return { defaultName: this.base.defaultName, choices: [first, ...rest, ...this.added] };
	}

	add(choice: WorkerChoice): void {
		if (this.catalog().choices.some((existing) => existing.name === choice.name)) {
			throw new Error(`Duplicate worker choice: ${choice.name}`);
		}
		this.added.push(choice);
	}

	remove(choice: WorkerChoice): void {
		this.added.splice(this.added.indexOf(choice), 1);
	}
}

class TasksService extends Service {
	private readonly board: TaskService;
	private readonly choices: WorkerChoices;
	private readonly onChoicesChanged: () => Promise<void>;

	constructor(
		ctx: Context,
		input: Readonly<{
			board: TaskService;
			choices: WorkerChoices;
			onChoicesChanged: () => Promise<void>;
		}>,
	) {
		super(ctx, "tasks");
		this.board = input.board;
		this.choices = input.choices;
		this.onChoicesChanged = input.onChoicesChanged;
	}

	snapshot(): TaskBoardStatus {
		return this.board.snapshot();
	}

	// this.ctx は呼び出し元のプラグインの ctx に解決されるため、選択肢はそのプラグインを外すと消える。
	worker(choice: WorkerChoice): PromiseLike<() => Promise<void>> {
		return this.ctx.effect(async () => {
			this.choices.add(choice);
			await this.onChoicesChanged();

			return async () => {
				this.choices.remove(choice);
				await this.onChoicesChanged();
			};
		}, "ctx.tasks.worker()");
	}
}

export const taskInstructionsPlugin = {
	name: "task-instructions",
	inject: ["prompt"],
	apply(ctx: Context): void {
		ctx.prompt.add("task-board", TASK_BOARD_INSTRUCTIONS, {
			profiles: ["conversation", "event"],
			order: PROMPT_ORDER.taskBoard,
		});
		ctx.prompt.add("task-worker", TASK_WORKER_INSTRUCTIONS, {
			profiles: ["worker"],
			order: PROMPT_ORDER.taskWorker,
		});
	},
};

export const tasksPlugin = {
	name: "tasks",
	provide: "tasks",
	inject: ["log", "lifecycle", "agent", "conversation", "tools", "prompt", "workspace"],
	async apply(ctx: Context): Promise<void> {
		const logger = ctx.log.logger;
		const { config, tasksDir } = ctx.workspace;
		const { conversation, tools } = ctx;
		const choices = new WorkerChoices(workerCatalogOf(config.models.worker));

		const taskService = new TaskService({
			createId: randomUUID,
			delivery: {
				deliver: (origin, event) => {
					if (origin.kind === "conversation") {
						return Promise.resolve(
							conversation.accept({ session: origin.session, event }) ? "accepted" : "rejected",
						);
					}
					// 実行を始めた時点で配送済みとし、失敗しても外部作用の重複を避けて再配送しない。
					return conversation.execute(event).then(() => "accepted");
				},
			},
			isPrivateSession: (session) => !isDiscordGuildSession(session),
			logger,
			maxConcurrent: config.tasks.maxConcurrent,
			now: () => new Date(),
			openSession: ctx.agent.openSession,
			releaseTools: async (ownerId) => await tools.release(ownerId),
			store: new JsonFileTaskStore(tasksDir, (path, error) => {
				logger.error("task.file_invalid", { error, path });
			}),
			workers: () => choices.catalog(),
		});

		// task_create の説明と選べる worker は選択肢から作るため、選択肢が変わったら登録し直す。
		const boardTools = new SerialQueue();
		let unregisterBoard: (() => Promise<void>) | undefined;
		const registerBoardTools = async (): Promise<void> => {
			await boardTools.run(async () => {
				await unregisterBoard?.();
				unregisterBoard = tools.register(
					createTaskBoardToolProvider(taskService, choices.catalog()),
					{
						profiles: ["conversation", "event"],
					},
				);
			});
		};
		await registerBoardTools();
		tools.register(createTaskReportToolProvider(taskService), { profiles: ["worker"] });
		conversation.taskBoard({
			listFor: (session) => taskService.listFor({ kind: "conversation", sessionKey: session.key }),
			listAll: () => taskService.listFor({ kind: "event" }),
		});
		await ctx.plugin(taskInstructionsPlugin);

		await ctx.plugin(TasksService, {
			board: taskService,
			choices,
			onChoicesChanged: registerBoardTools,
		});

		ctx.lifecycle.register({
			start: async () => await taskService.start(),
			stopIntake: () => taskService.stopIntake(),
			drain: async () => await taskService.drain(),
		});
	},
};
