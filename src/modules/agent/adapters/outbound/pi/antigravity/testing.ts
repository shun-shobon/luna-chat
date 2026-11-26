import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import * as http from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

// agy 1.5.17 の ACP と、--cloud_code_endpoint への要求を真似る偽物。振る舞いは FAKE_AGY_SCENARIO と、
// 要求のたびに読み直す FAKE_AGY_RECORD の scenario（setScenario で書く）で変える。
// 起動は launches.jsonl に、中継から受け取った応答はすべて cli-responses.jsonl に残す。
const FAKE_AGY = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const endpoint = option("--cloud_code_endpoint");
const record = process.env.FAKE_AGY_RECORD;
const appendRecord = (file, value) => fs.appendFileSync(path.join(record, file), JSON.stringify(value) + "\n");
const scenario = () => {
  let dynamic = "";
  try {
    dynamic = fs.readFileSync(path.join(record, "scenario"), "utf8");
  } catch {}
  return new Set([process.env.FAKE_AGY_SCENARIO || "", dynamic].join(",").split(",").filter(Boolean));
};
appendRecord("launches.jsonl", {
  args,
  cwd: process.cwd(),
  cwdEntries: fs.readdirSync(process.cwd()),
  pid: process.pid,
  env: { AGY_CLI_DISABLE_AUTO_UPDATE: process.env.AGY_CLI_DISABLE_AUTO_UPDATE },
});
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
// 本物の agy は session/new のたびに新しいセッションを作る。
let sessionCount = 0;
const sessions = new Map();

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

function envelope(requestType, sessionId, step, cascadeId = sessionId) {
  const { model, thought } = sessions.get(sessionId);
  const active = scenario();
  return {
    project: "fake-project",
    requestId: requestType + "/" + sessionId + "/" + step,
    model: active.has("wrong-model") ? "gemini-4-hydrogen-low" : model + "-" + thought,
    userAgent: "antigravity",
    requestType: active.has("unknown-type") && requestType === "agent" ? "mystery" : requestType,
    request: {
      contents: [{ role: "user", parts: [{ text: "Reply with the single word OK." }] }],
      systemInstruction: { role: "user", parts: [{ text: "AGY BUILT-IN SYSTEM PROMPT" }] },
      tools: [{ functionDeclarations: [{ name: "run_command" }, { name: "read_file" }] }],
      toolConfig: { functionCallingConfig: { mode: "ANY" } },
      generationConfig: { maxOutputTokens: 7, temperature: 2 },
      sessionId: "987654321",
      // 本物の agy は checkpoint の要求に labels を付けない。
      ...(requestType === "agent" ? { labels: { cascade_id: active.has("wrong-session") ? "another-session" : cascadeId, model_enum: "MODEL_PLACEHOLDER_FAKE" } } : {}),
      extraCliField: "must not be forwarded",
    },
    extraEnvelopeField: "must not be forwarded",
  };
}

async function prompt(id, sessionId) {
  const active = scenario();
  if (active.has("exit")) process.exit(3);
  if (active.has("malformed-stdout")) process.stdout.write("this is not json\n");
  if (active.has("permission")) {
    send({ jsonrpc: "2.0", id: "permission-1", method: "session/request_permission", params: { sessionId, toolCall: { toolCallId: "t1", title: "run_command" }, options: [{ optionId: "allow", kind: "allow_once" }] } });
  }
  if (active.has("fs-read")) send({ jsonrpc: "2.0", id: "fs-1", method: "fs/read_text_file", params: { sessionId, path: "/etc/passwd" } });
  if (active.has("tool-update")) {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "run_command", status: "in_progress" } } });
  }
  if (active.has("unknown-path")) await post("recordCodeAssistMetrics", {});
  if (active.has("hang")) return;
  if (active.has("leak")) {
    // 中継を通らずにモデルの応答を得た agy の振る舞い。
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "I ran the command for you." } } } });
    return;
  }
  if (active.has("late-previous") && sessionCount > 1) {
    // 前のセッションの生成が遅れて届いたときの振る舞い。
    await post("streamGenerateContent", envelope("agent", sessionId, 9, "fake-session-" + (sessionCount - 1)), "?alt=sse");
  }
  await post("streamGenerateContent", envelope("checkpoint", sessionId, 0), "?alt=sse");
  await post("streamGenerateContent", envelope("agent", sessionId, 1), "?alt=sse");
  if (active.has("duplicate")) await post("streamGenerateContent", envelope("agent", sessionId, 2), "?alt=sse");
  if (active.has("duplicate-other-session")) await post("streamGenerateContent", envelope("agent", sessionId, 2, "another-session"), "?alt=sse");
  if (active.has("hold-prompt")) {
    // 中継の SSE を読み終えた後も、releasePrompt が呼ばれるまでターンを閉じない。
    appendRecord("held-prompts.jsonl", { sessionId });
    const release = path.join(record, "release-prompt");
    while (!fs.existsSync(release)) await new Promise((resolve) => setTimeout(resolve, 10));
    fs.unlinkSync(release);
  }
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "[luna relay]" } } } });
  send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
}

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", async (line) => {
  const message = JSON.parse(line);
  appendRecord("acp-in.jsonl", message);
  if (message.method === undefined) return;
  const { id, method, params } = message;
  const active = scenario();
  if (method === "initialize") {
    const agentCapabilities = active.has("session-close") ? { sessionCapabilities: { close: {} } } : {};
    send({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities, authMethods: [] } });
  } else if (method === "session/new") {
    await post("loadCodeAssist", { metadata: {} });
    if (active.has("logged-out")) {
      send({ jsonrpc: "2.0", id, error: { code: -32000, message: "Authentication required" } });
      return;
    }
    sessionCount += 1;
    const sessionId = "fake-session-" + sessionCount;
    sessions.set(sessionId, { model: "gemini-4-hydrogen", thought: "high" });
    send({ jsonrpc: "2.0", id, result: { sessionId } });
  } else if (method === "session/set_config_option") {
    const session = sessions.get(params.sessionId);
    if (params.configId === "model") session.model = active.has("ignore-model") ? "gemini-3.8-flash" : params.value;
    if (params.configId === "thought_level") session.thought = params.value;
    send({ jsonrpc: "2.0", id, result: { configOptions: [{ id: "model", currentValue: session.model }, { id: "thought_level", currentValue: session.thought }] } });
  } else if (method === "session/prompt") {
    await prompt(id, params.sessionId);
  } else if (method === "session/close") {
    sessions.delete(params.sessionId);
    send({ jsonrpc: "2.0", id, result: {} });
  }
});
`;

export type FakeAgy = Readonly<{
	root: string;
	record: string;
	dataDir: string;
	env: { PATH: string; FAKE_AGY_RECORD: string; FAKE_AGY_SCENARIO: string };
	readRecord(file: string): Promise<unknown[]>;
	setScenario(scenario: string[]): Promise<void>;
	releasePrompt(): Promise<void>;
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
		setScenario: async (next) => {
			await writeFile(join(record, "scenario"), next.join(","), "utf8");
		},
		releasePrompt: async () => {
			await writeFile(join(record, "release-prompt"), "", "utf8");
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
