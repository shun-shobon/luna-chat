import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import * as http from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

// agy 1.5.17 の ACP と、--cloud_code_endpoint への要求を真似る偽物。FAKE_AGY_SCENARIO で振る舞いを変える。
// 中継から受け取った応答はすべて FAKE_AGY_RECORD の cli-responses.jsonl に残す。
const FAKE_AGY = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const endpoint = option("--cloud_code_endpoint");
const record = process.env.FAKE_AGY_RECORD;
const scenario = new Set((process.env.FAKE_AGY_SCENARIO || "").split(",").filter(Boolean));
fs.writeFileSync(path.join(record, "launch.json"), JSON.stringify({
  args,
  cwd: process.cwd(),
  cwdEntries: fs.readdirSync(process.cwd()),
  pid: process.pid,
  env: { AGY_CLI_DISABLE_AUTO_UPDATE: process.env.AGY_CLI_DISABLE_AUTO_UPDATE },
}));
const appendRecord = (file, value) => fs.appendFileSync(path.join(record, file), JSON.stringify(value) + "\n");
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const sessionId = "fake-session-1";
let model = "gemini-4-hydrogen";
let thought = "high";

async function post(method, body, query = "") {
  const response = await fetch(endpoint + "/v1internal:" + method + query, {
    method: "POST",
    headers: { authorization: "Bearer fake-cli-token", "content-type": "application/json", "user-agent": "antigravity/1.5.17 fake" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  appendRecord("cli-responses.jsonl", { method, status: response.status, text });
  return text;
}

function envelope(requestType, step) {
  return {
    project: "fake-project",
    requestId: requestType + "/" + sessionId + "/" + step,
    model: scenario.has("wrong-model") ? "gemini-4-hydrogen-low" : model + "-" + thought,
    userAgent: "antigravity",
    requestType: scenario.has("unknown-type") && requestType === "agent" ? "mystery" : requestType,
    request: {
      contents: [{ role: "user", parts: [{ text: "Reply with the single word OK." }] }],
      systemInstruction: { role: "user", parts: [{ text: "AGY BUILT-IN SYSTEM PROMPT" }] },
      tools: [{ functionDeclarations: [{ name: "run_command" }, { name: "read_file" }] }],
      toolConfig: { functionCallingConfig: { mode: "ANY" } },
      generationConfig: { maxOutputTokens: 7, temperature: 2 },
      sessionId: "987654321",
      // 本物の agy は checkpoint の要求に labels を付けない。
      ...(requestType === "agent" ? { labels: { cascade_id: scenario.has("wrong-session") ? "another-session" : sessionId, model_enum: "MODEL_PLACEHOLDER_FAKE" } } : {}),
      extraCliField: "must not be forwarded",
    },
    extraEnvelopeField: "must not be forwarded",
  };
}

async function prompt(id) {
  if (scenario.has("exit")) process.exit(3);
  if (scenario.has("malformed-stdout")) process.stdout.write("this is not json\n");
  if (scenario.has("permission")) {
    send({ jsonrpc: "2.0", id: "permission-1", method: "session/request_permission", params: { sessionId, toolCall: { toolCallId: "t1", title: "run_command" }, options: [{ optionId: "allow", kind: "allow_once" }] } });
  }
  if (scenario.has("fs-read")) send({ jsonrpc: "2.0", id: "fs-1", method: "fs/read_text_file", params: { sessionId, path: "/etc/passwd" } });
  if (scenario.has("tool-update")) {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "run_command", status: "in_progress" } } });
  }
  if (scenario.has("unknown-path")) await post("recordCodeAssistMetrics", {});
  if (scenario.has("hang")) return;
  if (scenario.has("leak")) {
    // 中継を通らずにモデルの応答を得た agy の振る舞い。
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "I ran the command for you." } } } });
    return;
  }
  await post("streamGenerateContent", envelope("checkpoint", 0), "?alt=sse");
  await post("streamGenerateContent", envelope("agent", 1), "?alt=sse");
  if (scenario.has("duplicate")) await post("streamGenerateContent", envelope("agent", 2), "?alt=sse");
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "[luna relay]" } } } });
  send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
}

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", async (line) => {
  const message = JSON.parse(line);
  appendRecord("acp-in.jsonl", message);
  if (message.method === undefined) return;
  const { id, method, params } = message;
  if (method === "initialize") {
    send({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  } else if (method === "session/new") {
    await post("loadCodeAssist", { metadata: {} });
    if (scenario.has("logged-out")) send({ jsonrpc: "2.0", id, error: { code: -32000, message: "Authentication required" } });
    else send({ jsonrpc: "2.0", id, result: { sessionId } });
  } else if (method === "session/set_config_option") {
    if (params.configId === "model") model = scenario.has("ignore-model") ? "gemini-3.8-flash" : params.value;
    if (params.configId === "thought_level") thought = params.value;
    send({ jsonrpc: "2.0", id, result: { configOptions: [{ id: "model", currentValue: model }, { id: "thought_level", currentValue: thought }] } });
  } else if (method === "session/prompt") {
    await prompt(id);
  }
});
`;

export type FakeAgy = Readonly<{
	root: string;
	record: string;
	dataDir: string;
	env: { PATH: string; FAKE_AGY_RECORD: string; FAKE_AGY_SCENARIO: string };
	readRecord(file: string): Promise<unknown[]>;
	cleanup(): Promise<void>;
}>;

export async function createFakeAgy(scenario: string[] = []): Promise<FakeAgy> {
	const root = await realpath(await mkdtemp(join(tmpdir(), "luna-agy-test-")));
	const bin = join(root, "bin");
	const record = join(root, "record");
	await mkdir(bin);
	await mkdir(record);
	const executable = join(bin, "agy");
	await writeFile(executable, FAKE_AGY, "utf8");
	await chmod(executable, 0o755);
	return {
		root,
		record,
		dataDir: join(root, "luna-home", "antigravity"),
		env: {
			PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}`,
			FAKE_AGY_RECORD: record,
			FAKE_AGY_SCENARIO: scenario.join(","),
		},
		readRecord: async (file) => {
			let text: string;
			try {
				text = await readFile(join(record, file), "utf8");
			} catch {
				return [];
			}
			return text
				.split("\n")
				.filter((line) => line !== "")
				.map((line): unknown => JSON.parse(line));
		},
		cleanup: async () => {
			await rm(root, { recursive: true, force: true });
		},
	};
}

export type UpstreamRequest = Readonly<{
	path: string;
	headers: http.IncomingHttpHeaders;
	body: string;
}>;

type UpstreamHandler = (request: UpstreamRequest, response: http.ServerResponse) => void;

export type FakeUpstream = Readonly<{
	url: string;
	requests: UpstreamRequest[];
	generations(): UpstreamRequest[];
	close(): Promise<void>;
}>;

// Cloud Code Assist の代わりのループバック HTTP。生成には generate の応答を、起動時の呼び出しには passthrough の応答を返す。
export async function createFakeUpstream(
	generate: UpstreamHandler,
	passthrough: UpstreamHandler = (_, response) => {
		response.writeHead(200, { "content-type": "application/json" }).end("{}");
	},
): Promise<FakeUpstream> {
	const requests: UpstreamRequest[] = [];
	const server = http.createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			const recorded = {
				path: request.url ?? "",
				headers: request.headers,
				body: Buffer.concat(chunks).toString("utf8"),
			};
			requests.push(recorded);
			if (recorded.path.startsWith("/v1internal:streamGenerateContent")) {
				generate(recorded, response);
				return;
			}
			passthrough(recorded, response);
		});
	});
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	if (address == null || typeof address === "string")
		throw new Error("fake upstream has no TCP address");
	return {
		url: `http://127.0.0.1:${address.port}`,
		requests,
		generations: () =>
			requests.filter((request) => request.path.startsWith("/v1internal:streamGenerateContent")),
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => {
				server.close(() => {
					resolve();
				});
			});
		},
	};
}

function sse(events: unknown[]): string {
	return events
		.map((event) => `data: ${JSON.stringify({ response: event, traceId: "t", metadata: {} })}\n`)
		.join("");
}

export function respondSse(response: http.ServerResponse, events: unknown[]): void {
	response.writeHead(200, { "content-type": "text/event-stream" }).end(sse(events));
}
