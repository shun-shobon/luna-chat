import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";

import { z } from "zod";

import type { ProviderUsage, UsageWindow } from "../../../../ports/outbound/agent-session-port";
import { killProcessGroup } from "../cli/cli-support";
import { claudeEnvironment, conflictingEnvironment, getClaudeStatus } from "./claude-cli";
import type { Env } from "./claude-cli";

const USAGE_TIMEOUT_MS = 60_000;
const REQUEST_ID = "luna-usage";
const FIVE_HOURS_MINUTES = 300;
const SEVEN_DAYS_MINUTES = 10_080;

const windowSchema = z.looseObject({
	utilization: z.number().nullable(),
	resets_at: z.iso.datetime({ offset: true }).nullable(),
});
// Claude Code の get_usage の応答。Agent SDK の SDKControlGetUsageResponse のうち、プランの枠だけを読む。
const usageSchema = z.looseObject({
	subscription_type: z.string().nullable(),
	rate_limits_available: z.boolean(),
	rate_limits: z
		.looseObject({
			five_hour: windowSchema.nullish(),
			seven_day: windowSchema.nullish(),
			model_scoped: z.array(windowSchema.extend({ display_name: z.string().min(1) })).nullish(),
		})
		.nullable(),
});
const controlResponseSchema = z.looseObject({
	type: z.literal("control_response"),
	response: z.discriminatedUnion("subtype", [
		z.looseObject({
			subtype: z.literal("success"),
			request_id: z.literal(REQUEST_ID),
			response: z.unknown(),
		}),
		z.looseObject({
			subtype: z.literal("error"),
			request_id: z.literal(REQUEST_ID),
			error: z.string(),
		}),
	]),
});

export type ClaudeUsageInput = Readonly<{
	configDir: string;
	signal: AbortSignal;
	env?: Env;
	timeoutMs?: number;
}>;

// 資格情報は読まず、Claude Code に自分のログインで問い合わせさせる。モデルへの要求は送らない。
export async function fetchClaudeCodeUsage(input: ClaudeUsageInput): Promise<ProviderUsage> {
	const env = claudeEnvironment({
		...process.env,
		...input.env,
		CLAUDE_CONFIG_DIR: input.configDir,
		DISABLE_AUTOUPDATER: "1",
		DISABLE_ERROR_REPORTING: "1",
		DISABLE_TELEMETRY: "1",
	});
	const conflicts = conflictingEnvironment(env);
	if (conflicts.length > 0) {
		throw new Error(
			`Claude Code usage refuses conflicting auth/backend overrides: ${conflicts.join(", ")}.`,
		);
	}

	const status = await getClaudeStatus(env, input.signal);
	if (!status.available || status.command === undefined) {
		return { status: "unavailable", reason: "not_installed" };
	}
	if (status.diagnostic ?? false) {
		throw new Error(status.detail ?? "Claude Code status check failed.");
	}
	if (!status.loggedIn) return { status: "unavailable", reason: "logged_out" };

	const signal = AbortSignal.any([
		input.signal,
		AbortSignal.timeout(input.timeoutMs ?? USAGE_TIMEOUT_MS),
	]);
	return toProviderUsage(await requestUsage(status.command, env, signal));
}

async function requestUsage(
	command: string,
	env: Record<string, string>,
	signal: AbortSignal,
): Promise<unknown> {
	signal.throwIfAborted();
	const child = spawn(
		command,
		[
			"-p",
			"--input-format",
			"stream-json",
			"--output-format",
			"stream-json",
			"--verbose",
			"--tools",
			"",
			"--setting-sources",
			"",
			"--strict-mcp-config",
			"--no-session-persistence",
		],
		{ cwd: tmpdir(), env, detached: true, stdio: ["pipe", "pipe", "ignore"] },
	);
	const abort = () => {
		killProcessGroup(child);
	};
	signal.addEventListener("abort", abort, { once: true });
	child.stdin.on("error", () => {
		// 先に終了したプロセスへの書き込みの失敗は、応答がないこととして報告する。
	});
	child.stdin.write(
		`${JSON.stringify({
			type: "control_request",
			request_id: REQUEST_ID,
			// 手元の記録の走査は、プランの枠には要らず時間がかかるため省く。
			request: { subtype: "get_usage", skip_behaviors: true },
		})}\n`,
	);
	try {
		return await Promise.race([readUsageResponse(child, signal), spawnFailure(child)]);
	} finally {
		signal.removeEventListener("abort", abort);
		killProcessGroup(child);
	}
}

async function spawnFailure(child: ChildProcess): Promise<never> {
	return await new Promise((_resolve, reject) => {
		child.once("error", (error) => {
			reject(new Error("Claude Code could not be started to read usage.", { cause: error }));
		});
	});
}

async function readUsageResponse(child: ChildProcess, signal: AbortSignal): Promise<unknown> {
	if (child.stdout == null) throw new Error("Claude Code stdout is not available.");
	for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
		const message = controlResponseSchema.safeParse(parseJson(line));
		if (!message.success) continue;
		const { response } = message.data;
		if (response.subtype === "error") {
			throw new Error(`Claude Code could not read usage: ${response.error}`);
		}
		return response.response;
	}
	signal.throwIfAborted();
	throw new Error("Claude Code exited without reporting usage.");
}

function parseJson(line: string): unknown {
	try {
		return JSON.parse(line);
	} catch {
		// JSON 以外の行（起動時の警告など）は応答ではない。
		return undefined;
	}
}

function toProviderUsage(response: unknown): ProviderUsage {
	const parsed = usageSchema.safeParse(response);
	if (!parsed.success) {
		throw new Error(`Unexpected Claude Code usage response: ${parsed.error.message}`);
	}
	const { rate_limits: limits, rate_limits_available: available } = parsed.data;
	if (!available) return { status: "unavailable", reason: "no_plan_limits" };
	if (limits == null) throw new Error("Claude Code could not load the plan limits.");
	return {
		status: "available",
		fetchedAt: new Date().toISOString(),
		planType: parsed.data.subscription_type,
		limits: [
			{
				name: null,
				windows: [
					...toWindows(limits.five_hour, FIVE_HOURS_MINUTES),
					...toWindows(limits.seven_day, SEVEN_DAYS_MINUTES),
				],
			},
			...(limits.model_scoped ?? []).map((scoped) => ({
				name: scoped.display_name,
				windows: toWindows(scoped, SEVEN_DAYS_MINUTES),
			})),
		],
	};
}

function toWindows(
	window: z.infer<typeof windowSchema> | null | undefined,
	windowMinutes: number,
): UsageWindow[] {
	if (window?.utilization == null) return [];
	return [
		{
			usedPercent: window.utilization,
			windowMinutes,
			resetsAt: window.resets_at == null ? null : new Date(window.resets_at).toISOString(),
		},
	];
}
