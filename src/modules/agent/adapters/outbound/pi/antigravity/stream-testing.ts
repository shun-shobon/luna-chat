import { mkdir, writeFile } from "node:fs/promises";
import type * as http from "node:http";
import { join } from "node:path";

import type { AssistantMessage, Message, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { test } from "vitest";
import { z } from "zod";

import { ProcessPool } from "../cli/process-pool";
import type { AgyProcess } from "./agy-process";
import { ANTIGRAVITY_MODELS } from "./model-catalog";
import type { API_ID } from "./model-catalog";
import { streamAntigravity } from "./stream";
import { createFakeAgy, createFakeUpstream } from "./testing";
import type { FakeAgy, FakeUpstream, UpstreamRequest } from "./testing";

function findModel(id: string): Model<typeof API_ID> {
	const model = ANTIGRAVITY_MODELS.find((candidate) => candidate.id === id);
	if (model === undefined) throw new Error(`missing ${id}`);
	return model;
}
export const hydrogen = findModel("gemini-4-hydrogen");
export const neon = findModel("gemini-4-neon");

const LOOKUP_TOOL = {
	name: "lookup",
	description: "Look up a fact",
	parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};
export const PNG = "iVBORw0KGgo=";

export function contextOf(messages: Message[]) {
	return normalizeContext({ systemPrompt: "LUNA SYSTEM PROMPT", tools: [LOOKUP_TOOL], messages });
}
export const firstTurn = contextOf([
	{ role: "user", content: "look up the weather", timestamp: 0 },
]);

const cliResponseSchema = z.object({ method: z.string(), status: z.number(), text: z.string() });
const launchSchema = z.object({
	args: z.array(z.string()),
	cwd: z.string(),
	cwdEntries: z.array(z.string()),
	pid: z.number(),
	env: z.object({
		AGY_CLI_DISABLE_AUTO_UPDATE: z.string().optional(),
	}),
});
const upstreamBodySchema = z.object({
	project: z.string(),
	requestId: z.string(),
	model: z.string(),
	userAgent: z.string(),
	requestType: z.string(),
	request: z.record(z.string(), z.unknown()),
});

type Setup = Readonly<{ agy: FakeAgy; upstream: FakeUpstream; pool: ProcessPool<AgyProcess> }>;

// 同時に走るテストが互いの偽物を片付けないよう、後始末をテストごとに持つ。
// oxlint-disable-next-line eslint/no-empty-pattern -- vitest は fixture の第1引数に分割代入を求める。
export const it = test.extend("setup", ({}, { onCleanup }) => {
	const environments: Setup[] = [];
	onCleanup(async () => {
		for (const { agy, upstream, pool } of environments) {
			await pool.close();
			await upstream.close();
			await agy.cleanup();
		}
	});
	return async (
		generate: (request: UpstreamRequest, response: http.ServerResponse) => void,
		scenario: string[] = [],
		idleTimeoutMs = 60_000,
	): Promise<Setup> => {
		const environment = {
			agy: await createFakeAgy(scenario),
			upstream: await createFakeUpstream(generate),
			pool: new ProcessPool<AgyProcess>({ idleTimeoutMs }),
		};
		environments.push(environment);
		return environment;
	};
});

export async function run(
	{ agy, upstream, pool }: Setup,
	options: SimpleStreamOptions = {},
	context = firstTurn,
	model = hydrogen,
): Promise<{ message: AssistantMessage; events: string[] }> {
	const stream = streamAntigravity(
		model,
		context,
		{ reasoning: "high", timeoutMs: 10_000, ...options, env: { ...agy.env, ...options.env } },
		{ dataDir: agy.dataDir, upstream: upstream.url, pool },
	);
	const events: string[] = [];
	for await (const event of stream) events.push(event.type);
	return { message: await stream.result(), events };
}

export async function cliResponses(agy: FakeAgy) {
	return (await agy.readRecord("cli-responses.jsonl")).map((entry) =>
		cliResponseSchema.parse(entry),
	);
}

export async function launches(agy: FakeAgy) {
	return (await agy.readRecord("launches.jsonl")).map((entry) => launchSchema.parse(entry));
}

export async function launch(agy: FakeAgy) {
	const [first] = await launches(agy);
	if (first === undefined) throw new Error("agy was not launched");
	return first;
}

export async function acpMethods(agy: FakeAgy): Promise<string[]> {
	return (await agy.readRecord("acp-in.jsonl")).flatMap((entry) => {
		const parsed = z.object({ method: z.string() }).safeParse(entry);
		return parsed.success ? [parsed.data.method] : [];
	});
}

export function upstreamBody(request: UpstreamRequest | undefined) {
	if (request === undefined) throw new Error("no upstream generation");
	return upstreamBodySchema.parse(JSON.parse(request.body));
}

export const TEXT_REPLY = [
	{
		candidates: [
			{ content: { role: "model", parts: [{ text: "Planning the lookup", thought: true }] } },
		],
	},
	{ candidates: [{ content: { role: "model", parts: [{ text: "It is " }] } }] },
	{
		candidates: [
			{
				content: { role: "model", parts: [{ text: "sunny.", thoughtSignature: "c2lnbmF0dXJl" }] },
				finishReason: "STOP",
			},
		],
		usageMetadata: {
			promptTokenCount: 120,
			cachedContentTokenCount: 20,
			candidatesTokenCount: 10,
			thoughtsTokenCount: 5,
			totalTokenCount: 135,
		},
		responseId: "resp-1",
	},
];

export const TOOL_CALL_REPLY = [
	{
		candidates: [
			{
				content: {
					role: "model",
					parts: [
						{
							thoughtSignature: "dG9vbHNpZw==",
							functionCall: { name: "lookup", args: { query: "weather" }, id: "call_1" },
						},
					],
				},
				finishReason: "STOP",
			},
		],
		usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 8, totalTokenCount: 58 },
	},
];

export const SESSION_METHODS = [
	"session/new",
	"session/set_config_option",
	"session/set_config_option",
	"session/prompt",
];

export function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

export async function writeAgyFile(
	agy: FakeAgy,
	segments: string[],
	content: string,
): Promise<void> {
	const path = join(agy.dataDir, ...segments);
	await mkdir(join(path, ".."), { recursive: true });
	await writeFile(path, content, "utf8");
}
