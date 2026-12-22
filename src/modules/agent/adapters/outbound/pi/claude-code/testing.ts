import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import { onTestFinished } from "vitest";

import { closeClaudeProcesses } from "./claude-cli";
import type { NativeFrame } from "./native-types";

// テストごとに実行ファイルを書き出さず、本体だけを書いてリンクで起動する。macOS は新しく書いた実行ファイルの初回の起動に 150ms ほどかかる。
const FAKE_CLAUDE = fileURLToPath(new URL("fake-claude.mjs", import.meta.url));

export type FakeClaude = Readonly<{
	root: string;
	// claude を PATH から探すため、偽物のディレクトリを先頭に置いた PATH を渡す。
	env: { PATH: string };
	cleanup(): Promise<void>;
}>;

export async function createFakeClaude(body: string): Promise<FakeClaude> {
	const root = await realpath(await mkdtemp(join(tmpdir(), "luna-claude-code-test-")));
	await writeFile(join(root, "claude-body.mjs"), body, "utf8");
	await symlink(FAKE_CLAUDE, join(root, "claude"));
	return {
		root,
		env: { PATH: `${root}${delimiter}${process.env["PATH"] ?? ""}` },
		cleanup: async () => {
			await rm(root, { recursive: true, force: true });
		},
	};
}

// テストの終わりに、温めた Claude Code のプロセスを止めてから偽物を消す。
export async function fakeClaude(body: string): Promise<FakeClaude> {
	const fake = await createFakeClaude(body);
	onTestFinished(async () => {
		await closeClaudeProcesses();
		await fake.cleanup();
	});
	return fake;
}

export const AUTH_STATUS_OK = `if (process.argv.includes("auth") && process.argv.includes("status")) {
  console.log(JSON.stringify({loggedIn: true, authMethod: "claude.ai", subscriptionType: "max"}));
  process.exit(0);
}
`;

export const userFrame = (value: string): NativeFrame => ({
	type: "user",
	message: { role: "user", content: [{ type: "text", text: value }] },
});

export const STREAMING_FAKE = `import readline from "node:readline";
import {appendFileSync, existsSync, readFileSync, writeFileSync} from "node:fs";
if ("ANTHROPIC_API_KEY" in process.env) throw new Error("API key leaked to Claude child");
${AUTH_STATUS_OK}
if (process.argv.includes("--system-prompt-file")) {
  for (const name of ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "DISABLE_TELEMETRY", "DISABLE_ERROR_REPORTING"]) {
    if (process.env[name] !== "1") throw new Error(\`worker privacy flag missing: \${name}\`);
  }
}
if (process.cwd() !== process.env.EXPECTED_CWD) throw new Error(\`wrong cwd: \${process.cwd()}\`);
if (process.env.CLAUDE_CODE_ENTRYPOINT !== "pi-agent") throw new Error("wrong entrypoint");
if (process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS !== "1") throw new Error("file mentions enabled");
if (process.env.PROCESS_LOG) appendFileSync(process.env.PROCESS_LOG, \`\${process.pid}\\n\`);
const mcpIndex = process.argv.indexOf("--mcp-config");
const mcp = JSON.parse(process.argv[mcpIndex + 1]).mcpServers.pi;
if (mcp.command !== process.execPath || !readFileSync(mcp.args[0], "utf8").includes("tools/list")) {
  throw new Error("inert MCP server missing");
}
const systemIndex = process.argv.indexOf("--system-prompt-file");
if (readFileSync(process.argv[systemIndex + 1], "utf8") !== process.env.EXPECTED_SYSTEM_PROMPT) {
  throw new Error("wrong system prompt");
}
const input = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
let queryCount = 0;
const echoUuid = frame => frame.uuid ? {user_message_uuids: [frame.uuid]} : {};
const strayResult = {type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0};
console.log(JSON.stringify({type: "system", subtype: "init"}));
for await (const line of input) {
  const frame = JSON.parse(line);
  if (process.env.FRAME_LOG) {
    const kind = [frame.type, frame.shouldQuery === false ? "replay" : "", frame.message?.content?.[0]?.type].filter(Boolean).join(":");
    appendFileSync(process.env.FRAME_LOG, \`\${process.pid} \${kind}\\n\`);
  }
  if (frame.shouldQuery === false) {
    // FIRST_REPLAY=<reject|hang|hold>:<印のファイル> で、全プロセスを通じて最初の再生だけを失敗させるか、releaseReplay まで待たせる。
    const [mode, marker] = (process.env.FIRST_REPLAY ?? "").split(":");
    if (marker && !existsSync(marker)) {
      writeFileSync(marker, "");
      if (mode === "hang") continue;
      if (mode === "hold") {
        while (!existsSync(\`\${marker}.release\`)) await new Promise(resolve => setTimeout(resolve, 5));
        console.log(JSON.stringify({type: "result", num_turns: 0, ...echoUuid(frame)}));
        continue;
      }
      console.log(JSON.stringify({type: "result", num_turns: 1, is_error: true, ...echoUuid(frame)}));
      continue;
    }
    console.log(JSON.stringify({type: "result", num_turns: 0, ...echoUuid(frame)}));
    continue;
  }
  if (frame.type !== "user") continue;
  queryCount += 1;
  const requestedTool = frame.message?.content?.some?.(block => block.type === "text" && block.text === "call-tool");
  const text = queryCount === 1 ? "ok" : \`ok\${queryCount}\`;
  const id = queryCount === 1 ? "m_fake" : \`m_fake_\${queryCount}\`;
  const usage = {input_tokens: 3, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0};
  if (requestedTool) {
    const content = [{type: "tool_use", id: "tool_fake", name: "mcp__pi__echo", input: {value: "test"}}];
    console.log(JSON.stringify({type: "stream_event", event: {type: "message_stop"}}));
    console.log(JSON.stringify({type: "assistant", message: {id, role: "assistant", content, stop_reason: "tool_use", usage}}));
    console.log(JSON.stringify({type: "user", message: {role: "user", content: [{type: "tool_result", tool_use_id: "tool_fake"}]}}));
    console.log(JSON.stringify({type: "result", subtype: "error_max_turns", is_error: true, usage, ...echoUuid(frame)}));
    continue;
  }
  if (process.env.NATIVE_ERROR) {
    const content = [{type: "text", text: "Usage limit"}];
    console.log(JSON.stringify({type: "assistant", error: "rate_limit", message: {id, role: "assistant", content, usage}}));
    console.log(JSON.stringify({type: "result", subtype: "success", is_error: true, usage, ...echoUuid(frame)}));
    continue;
  }
  if (process.env.HANG) continue;
  if (process.env.GARBAGE) {
    console.log("not json");
    continue;
  }
  const events = [
    {type: "message_start", message: {id, role: "assistant", content: [], usage}},
    {type: "content_block_start", index: 0, content_block: {type: "text", text: ""}},
    {type: "content_block_delta", index: 0, delta: {type: "text_delta", text}},
    {type: "content_block_stop", index: 0},
    {type: "message_delta", delta: {stop_reason: "end_turn"}, usage},
    {type: "message_stop"}
  ];
  for (const event of events) console.log(JSON.stringify({type: "stream_event", event}));
  console.log(JSON.stringify({type: "assistant", message: {id, role: "assistant", content: [{type: "text", text}], stop_reason: "end_turn", usage}}));
  console.log(JSON.stringify({type: "result", subtype: "success", is_error: false, usage, ...echoUuid(frame)}));
  if (process.env.STALE_RESULT === "foreign") console.log(JSON.stringify({...strayResult, user_message_uuids: ["other"]}));
  if (process.env.STALE_RESULT === "bare") console.log(JSON.stringify(strayResult));
}
`;
