#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const endpoint = option("--cloud_code_endpoint");
const record = process.env.FAKE_AGY_RECORD;
const appendRecord = (file, value) =>
	fs.appendFileSync(path.join(record, file), JSON.stringify(value) + "\n");
const scenario = () => {
	let dynamic = "";
	try {
		dynamic = fs.readFileSync(path.join(record, "scenario"), "utf8");
	} catch {}
	return new Set(
		[process.env.FAKE_AGY_SCENARIO ?? "", dynamic].join(",").split(",").filter(Boolean),
	);
};
appendRecord("launches.jsonl", {
	args,
	cwd: process.cwd(),
	cwdEntries: fs.readdirSync(process.cwd()),
	pid: process.pid,
	env: { AGY_CLI_DISABLE_AUTO_UPDATE: process.env.AGY_CLI_DISABLE_AUTO_UPDATE },
});
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
let sessionCount = 0;
const sessions = new Map();

async function post(method, body, query = "") {
	const response = await fetch(endpoint + "/v1internal:" + method + query, {
		method: "POST",
		headers: {
			authorization: "Bearer fake-cli-token",
			"content-type": "application/json",
			"user-agent": "antigravity/1.5.17 fake",
		},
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
			...(requestType === "agent"
				? {
						labels: {
							cascade_id: active.has("wrong-session") ? "another-session" : cascadeId,
							model_enum: "MODEL_PLACEHOLDER_FAKE",
						},
					}
				: {}),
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
		send({
			jsonrpc: "2.0",
			id: "permission-1",
			method: "session/request_permission",
			params: {
				sessionId,
				toolCall: { toolCallId: "t1", title: "run_command" },
				options: [{ optionId: "allow", kind: "allow_once" }],
			},
		});
	}
	if (active.has("fs-read"))
		send({
			jsonrpc: "2.0",
			id: "fs-1",
			method: "fs/read_text_file",
			params: { sessionId, path: "/etc/passwd" },
		});
	if (active.has("tool-update")) {
		send({
			jsonrpc: "2.0",
			method: "session/update",
			params: {
				sessionId,
				update: {
					sessionUpdate: "tool_call",
					toolCallId: "t1",
					title: "run_command",
					status: "in_progress",
				},
			},
		});
	}
	if (active.has("unknown-path")) await post("recordCodeAssistMetrics", {});
	if (active.has("hang")) return;
	if (active.has("leak")) {
		send({
			jsonrpc: "2.0",
			method: "session/update",
			params: {
				sessionId,
				update: {
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: "I ran the command for you." },
				},
			},
		});
		return;
	}
	if (active.has("late-previous") && sessionCount > 1) {
		await post(
			"streamGenerateContent",
			envelope("agent", sessionId, 9, "fake-session-" + (sessionCount - 1)),
			"?alt=sse",
		);
	}
	await post("streamGenerateContent", envelope("checkpoint", sessionId, 0), "?alt=sse");
	await post("streamGenerateContent", envelope("agent", sessionId, 1), "?alt=sse");
	if (active.has("duplicate"))
		await post("streamGenerateContent", envelope("agent", sessionId, 2), "?alt=sse");
	if (active.has("hold-prompt")) {
		appendRecord("held-prompts.jsonl", { sessionId });
		const release = path.join(record, "release-prompt");
		while (!fs.existsSync(release)) {
			await new Promise((resolve) => {
				setTimeout(resolve, 10);
			});
		}
		fs.unlinkSync(release);
	}
	send({
		jsonrpc: "2.0",
		method: "session/update",
		params: {
			sessionId,
			update: {
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "[luna relay]" },
			},
		},
	});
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
		const agentCapabilities = active.has("session-close")
			? { sessionCapabilities: { close: {} } }
			: {};
		send({
			jsonrpc: "2.0",
			id,
			result: { protocolVersion: 1, agentCapabilities, authMethods: [] },
		});
	} else if (method === "session/new") {
		await post("loadCodeAssist", { metadata: {} });
		if (active.has("logged-out")) {
			send({ jsonrpc: "2.0", id, error: { code: -32000, message: "Authentication required" } });
			return;
		}
		if (active.has("quota")) await post("retrieveUserQuotaSummary", { project: "fake-project" });
		sessionCount += 1;
		const sessionId = "fake-session-" + sessionCount;
		sessions.set(sessionId, { model: "gemini-4-hydrogen", thought: "high" });
		send({ jsonrpc: "2.0", id, result: { sessionId } });
	} else if (method === "session/set_config_option") {
		const session = sessions.get(params.sessionId);
		if (params.configId === "model")
			session.model = active.has("ignore-model") ? "gemini-3.8-flash" : params.value;
		if (params.configId === "thought_level") session.thought = params.value;
		send({
			jsonrpc: "2.0",
			id,
			result: {
				configOptions: [
					{ id: "model", currentValue: session.model },
					{ id: "thought_level", currentValue: session.thought },
				],
			},
		});
	} else if (method === "session/prompt") {
		await prompt(id, params.sessionId);
	} else if (method === "session/close") {
		sessions.delete(params.sessionId);
		send({ jsonrpc: "2.0", id, result: {} });
	}
});
