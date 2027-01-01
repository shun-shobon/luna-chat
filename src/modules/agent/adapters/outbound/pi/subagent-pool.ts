import { z } from "zod";

import { jsonObjectSchema } from "../../../../../shared/json";
import type { JsonObject } from "../../../../../shared/json";
import type { LoggerPort } from "../../../../observability/ports/logger-port";
import { SUBAGENT_KINDS } from "../../../ports/outbound/agent-session-port";
import type {
	AgentRunResult,
	AgentSession,
	AgentTool,
	AgentToolResult,
	SubagentKind,
} from "../../../ports/outbound/agent-session-port";
import { previewText, saveLongText } from "./long-result-file";
import type { HarnessBackground, HarnessBackgroundListener } from "./pi-agent-session";

const DESCRIPTIONS: Readonly<Record<SubagentKind, string>> = {
	explore: "Looks things up on the web or in files and answers. Changes nothing.",
	general:
		"Does a short piece of work that also creates or edits files, such as tallying data into a table.",
};

const argumentsSchema = z.strictObject({
	agent: z
		.enum(SUBAGENT_KINDS)
		.describe(SUBAGENT_KINDS.map((kind) => `${kind}: ${DESCRIPTIONS[kind]}`).join("\n")),
	title: z.string().trim().min(1).max(120).describe("What it is for, in a few words."),
	prompt: z
		.string()
		.trim()
		.min(1)
		.max(20_000)
		.describe("Everything the subagent needs to know. It sees nothing of this session."),
});
const stopArgumentsSchema = z.object({ id: z.string() });

export type SubagentSession = Pick<
	AgentSession,
	"id" | "run" | "waitForBackground" | "observe" | "close"
> &
	Readonly<{ lastText(): string | null }>;

export type OpenSubagent = (kind: SubagentKind, title: string) => SubagentSession;

export type RunningSubagent = Readonly<{
	id: string;
	agent: SubagentKind;
	title: string;
	startedAt: string;
	toolCalls: Readonly<Record<string, number>>;
	lastTool: string | null;
}>;

type Entry = {
	readonly agent: SubagentKind;
	readonly title: string;
	readonly session: SubagentSession;
	readonly startedAt: Date;
	readonly toolCalls: Map<string, number>;
	lastTool: string | null;
	stopped: boolean;
	settled: Promise<void>;
};

type Outcome = Readonly<{
	status: "completed" | "failed";
	text: string | null;
	error: string | null;
}>;

// 1つのセッションが始めたサブエージェント。シェルのバックグラウンド実行と同じ口で、件数・停止・完了を扱う。
export class SubagentPool {
	readonly tool: AgentTool;
	readonly background: HarnessBackground = {
		count: () => this.#entries.size,
		stopAll: async () => {
			await Promise.all([...this.#entries.values()].map(async (entry) => await this.#stop(entry)));
		},
	};
	readonly #entries = new Map<string, Entry>();

	constructor(
		private readonly input: Readonly<{
			open: OpenSubagent;
			listener: HarnessBackgroundListener;
			// 長い結果の全文を置く、親の一時ディレクトリの中の場所。
			resultDir: string;
			logger: LoggerPort;
			now(): Date;
		}>,
	) {
		this.tool = {
			name: "subagent",
			description:
				"Start a subagent: a temporary session that does one short job for you and hands back only its final answer. Returns its id at once; the answer arrives later in this session as a subagent_result input.",
			parameters: toParameters(argumentsSchema),
			execute: async (value, signal) => {
				signal.throwIfAborted();
				return await Promise.resolve(this.#start(value));
			},
		};
	}

	running(): readonly RunningSubagent[] {
		return [...this.#entries].map(([id, entry]) => ({
			id,
			agent: entry.agent,
			title: entry.title,
			startedAt: entry.startedAt.toISOString(),
			toolCalls: Object.fromEntries(entry.toolCalls),
			lastTool: entry.lastTool,
		}));
	}

	// シェルのバックグラウンド実行を止めるツールで、サブエージェントも止められるようにする。
	extendStopTool(tool: AgentTool): AgentTool {
		return {
			...tool,
			description:
				"Stops a command started with run_in_background, together with its child processes, or a running subagent. No background_exit or subagent_result input arrives for it.",
			execute: async (value, signal) => {
				const parsed = stopArgumentsSchema.safeParse(value);
				const entry = parsed.success ? this.#entries.get(parsed.data.id) : undefined;
				if (entry === undefined) return await tool.execute(value, signal);
				await this.#stop(entry);
				return textResult(`Stopped subagent ${entry.session.id}`, false);
			},
		};
	}

	#start(value: unknown): AgentToolResult {
		const parsed = argumentsSchema.safeParse(value);
		if (!parsed.success) return textResult(z.prettifyError(parsed.error), true);
		const { agent, title, prompt } = parsed.data;
		const session = this.input.open(agent, title);
		const entry: Entry = {
			agent,
			title,
			session,
			startedAt: this.input.now(),
			toolCalls: new Map(),
			lastTool: null,
			stopped: false,
			settled: Promise.resolve(),
		};
		session.observe((activity) => {
			if (activity.kind !== "tool_call") return;
			entry.toolCalls.set(activity.toolName, (entry.toolCalls.get(activity.toolName) ?? 0) + 1);
			entry.lastTool = activity.toolName;
		});
		this.#entries.set(session.id, entry);
		entry.settled = this.#drive(entry, JSON.stringify({ title, prompt }));
		return textResult(JSON.stringify({ id: session.id, agent }), false);
	}

	async #drive(entry: Entry, task: string): Promise<void> {
		const finished = await finish(entry.session, task);
		await entry.session.close().catch((error: unknown) => {
			this.#logCloseFailure(entry, error);
		});
		const outcome = entry.stopped ? finished : await this.#limitText(finished);
		// 外してから知らせるまでに間があると、親が「残りはない」と見て閉じてしまう。
		this.#entries.delete(entry.session.id);
		if (entry.stopped) {
			this.input.listener.stopped();
			return;
		}
		this.input.listener.exited({
			kind: "subagent_result",
			text: JSON.stringify({
				id: entry.session.id,
				agent: entry.agent,
				title: entry.title,
				...outcome,
				startedAt: entry.startedAt.toISOString(),
				endedAt: this.input.now().toISOString(),
			}),
		});
	}

	async #stop(entry: Entry): Promise<void> {
		entry.stopped = true;
		await entry.session.close().catch((error: unknown) => {
			this.#logCloseFailure(entry, error);
		});
		await entry.settled;
	}

	#logCloseFailure(entry: Entry, error: unknown): void {
		this.input.logger.error("agent.pi.subagent_close_failed", {
			error: errorMessage(error),
			sessionId: entry.session.id,
		});
	}

	async #limitText(outcome: Outcome): Promise<Outcome> {
		if (outcome.text == null) return outcome;
		try {
			const text = await saveLongText("subagent", outcome.text, this.input.resultDir);
			return { ...outcome, text };
		} catch (error: unknown) {
			const message = `Failed to save the full answer: ${errorMessage(error)}`;
			return {
				status: "failed",
				text: previewText(outcome.text),
				error: outcome.error == null ? message : `${outcome.error}; ${message}`,
			};
		}
	}
}

async function finish(session: SubagentSession, task: string): Promise<Outcome> {
	let failure: string | null;
	try {
		failure = await runToEnd(session, task);
	} catch (error: unknown) {
		failure = errorMessage(error);
	}
	return {
		status: failure == null ? "completed" : "failed",
		text: session.lastText(),
		error: failure,
	};
}

// 子が始めたバックグラウンド実行が残っている間は、その完了を受けて続けさせる。
async function runToEnd(session: SubagentSession, task: string): Promise<string | null> {
	let result: AgentRunResult = await session.run([{ kind: "subagent_task", text: task }]);
	while (result.status === "completed" && (await session.waitForBackground())) {
		result = await session.run([]);
	}
	if (result.status === "completed") return null;
	return result.status === "aborted"
		? "The run was aborted"
		: `${result.reason}: ${result.message}`;
}

function textResult(text: string, isError: boolean): AgentToolResult {
	return { text, images: [], isError };
}

function toParameters(schema: z.ZodType): JsonObject {
	const { $schema: _schema, ...parameters } = z.toJSONSchema(schema);
	return jsonObjectSchema.parse(parameters);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
