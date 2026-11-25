import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { z } from "zod";

import { AcpConnection, AcpError } from "./acp";
import type { CliGenerationRequest, StreamEnvelope } from "./cloud-code";
import type { AntigravitySelection } from "./model-catalog";
import { AntigravityRelay } from "./relay";

// agy 1.5.17 の --cloud_code_endpoint の既定値。中継はここへだけ転送する。
export const CLOUD_CODE_UPSTREAM = "https://daily-cloudcode-pa.googleapis.com";

const AGY_COMMAND = "agy";
const INSTALL_HINT = "Antigravity CLI is not installed. Install it so that `agy` is on PATH.";
const CHECK_TIMEOUT_MS = 60_000;
// agy に送るプロンプト。中継が生成の中身を差し替えるので、モデルには届かない。
const CLI_PROMPT = "Reply with the single word OK. Do not use any tools.";
// agy 1.5.17 で、生成を --cloud_code_endpoint 以外へ送らせる環境変数（バイナリと同梱の changelog で確認）。
// 企業のモデルゲートウェイ（AGY_LLM_GATEWAY_URL だけで、Google にログインしていなくても session/new が通る）、
// ACP のゲートウェイ認証、Application Default Credentials、Gemini API のキーと接続先。
const ROUTING_ENV_PREFIX = "AGY_LLM_GATEWAY_";
const ROUTING_ENV = new Set([
	"AGY_ACP_ENABLE_GATEWAY_AUTH",
	"AGY_ADC_AUTH",
	"GEMINI_API_KEY",
	"GOOGLE_GEMINI_BASE_URL",
]);
// agy が自分のログインで使う ACP の認証方法。これ以外が保存されていたら使わない。
const LOGIN_METHOD = "oauth-personal";
// ACP の session/new が未ログインのときに返すコード。
const AUTH_REQUIRED_CODE = -32000;

type Env = Record<string, string | undefined>;

class AntigravityLoginRequiredError extends Error {
	override name = "AntigravityLoginRequiredError";
	constructor(dataDir: string) {
		super(
			`Antigravity CLI is not logged in for luna. Run \`agy acp --login --gemini-dir ${dataDir}\` and try again.`,
		);
	}
}

// 中継を通らない経路の設定があれば、agy を起動する前に止める。黙って別の認証へ切り替えさせない。
class AntigravityRoutingConflictError extends Error {
	override name = "AntigravityRoutingConflictError";
	constructor(conflicts: string[]) {
		super(
			`Antigravity provider refuses settings that send generation around luna's relay: ${conflicts.join(", ")}`,
		);
	}
}

class AntigravityNotInstalledError extends Error {
	override name = "AntigravityNotInstalledError";
	constructor() {
		super(INSTALL_HINT);
	}
}

const initializeResultSchema = z.object({ protocolVersion: z.literal(1) });
const newSessionResultSchema = z.object({ sessionId: z.string().min(1) });
const configResultSchema = z.object({
	configOptions: z.array(
		z.object({ id: z.string(), currentValue: z.union([z.string(), z.boolean()]) }),
	),
});

export type AgyRunInput = Readonly<{
	dataDir: string;
	upstream: string;
	env?: Env;
	signal?: AbortSignal;
	timeoutMs?: number;
}>;

async function executable(path: string): Promise<boolean> {
	try {
		await access(path, fsConstants.X_OK);
		return true;
	} catch {
		return false;
	}
}

async function resolveAgy(env: Env): Promise<string | undefined> {
	for (const directory of (env["PATH"] ?? "").split(delimiter)) {
		if (directory === "") continue;
		const candidate = join(directory, AGY_COMMAND);
		if (await executable(candidate)) return candidate;
	}
	return undefined;
}

function childEnvironment(input: Env | undefined): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries({ ...process.env, ...input })) {
		if (value !== undefined) env[key] = value;
	}
	env["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true";
	return env;
}

function conflictingEnvironment(env: Record<string, string>): string[] {
	return Object.keys(env)
		.filter(
			(key) => (key.startsWith(ROUTING_ENV_PREFIX) || ROUTING_ENV.has(key)) && env[key] !== "",
		)
		.toSorted();
}

const settingsSchema = z.looseObject({ modelProvider: z.unknown().optional() });
const authStateSchema = z.looseObject({ methodId: z.string() });

// 設定ファイルは agy のもの（資格情報を含まない）だけを読む。無ければ agy の既定の経路を使う。
async function readAgyConfig(path: string): Promise<unknown> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
		throw error;
	}
	try {
		return JSON.parse(text.replace(/^\uFEFF/u, ""));
	} catch {
		throw new Error(`Antigravity provider cannot read ${path} as JSON`);
	}
}

// settings.json の modelProvider は、消すと agy が既定のバックエンドを使う設定（"gemini" で Gemini API へ直接送る）。
// cache/acp-auth-state.json は、ACP の authenticate で選んだ認証方法を agy が覚えておくファイル。
async function conflictingConfig(dataDir: string): Promise<string[]> {
	const conflicts: string[] = [];
	const settingsPath = join(dataDir, "antigravity-cli", "settings.json");
	const settings = await readAgyConfig(settingsPath);
	if (settings !== undefined && settingsSchema.parse(settings).modelProvider !== undefined) {
		conflicts.push(`modelProvider in ${settingsPath}`);
	}
	const authStatePath = join(dataDir, "antigravity-cli", "cache", "acp-auth-state.json");
	const authState = await readAgyConfig(authStatePath);
	if (authState !== undefined) {
		const methodId = authStateSchema.parse(authState).methodId;
		if (methodId !== LOGIN_METHOD) conflicts.push(`auth method ${methodId} in ${authStatePath}`);
	}
	return conflicts;
}

function abortReason(signal: AbortSignal): Error {
	const reason: unknown = signal.reason;
	return reason instanceof Error ? reason : new Error("Antigravity request aborted");
}

// 1回の要求に1つの agy acp と中継を使い、終わったら必ず片付ける。
class AgyRun {
	readonly relay: AntigravityRelay;
	readonly acp: AcpConnection;
	readonly #child: ChildProcessWithoutNullStreams;
	readonly #cwd: string;
	readonly #exited: Promise<void>;
	readonly #failed: Promise<never>;
	readonly #timeoutMs: number | undefined;
	readonly #signal: AbortSignal | undefined;
	readonly #onAbort: () => void;
	#reject: (error: Error) => void = () => {};
	#timer: NodeJS.Timeout | undefined;
	#settled = false;

	private constructor(
		relay: AntigravityRelay,
		child: ChildProcessWithoutNullStreams,
		cwd: string,
		input: AgyRunInput,
	) {
		this.relay = relay;
		this.#child = child;
		this.#cwd = cwd;
		this.#timeoutMs = input.timeoutMs;
		this.#signal = input.signal;
		this.#failed = new Promise<never>((_, reject) => {
			this.#reject = reject;
		});
		this.#failed.catch(() => {});
		this.acp = new AcpConnection(child, (error) => {
			this.fail(error);
		});
		relay.onFailure((error) => {
			this.fail(error);
		});
		relay.onActivity(() => {
			this.#touch();
		});
		child.stderr.resume();
		child.stdin.on("error", () => {
			// 終了したプロセスへの書き込みの失敗は、exit の側で報告する。
		});
		this.#exited = new Promise<void>((resolve) => {
			child.once("exit", (code, signal) => {
				const error = new Error(
					`Antigravity CLI exited (${code ?? signal ?? "unknown"}) before the request finished. ` +
						`See the agy logs under ${input.dataDir}/antigravity-cli/log.`,
				);
				this.acp.close(error);
				this.fail(error);
				resolve();
			});
		});
		child.once("error", (error) => {
			this.fail(error);
		});
		this.#onAbort = () => {
			if (this.#signal) this.fail(abortReason(this.#signal));
		};
		this.#signal?.addEventListener("abort", this.#onAbort, { once: true });
		this.#touch();
	}

	static async start(input: AgyRunInput): Promise<AgyRun> {
		input.signal?.throwIfAborted();
		const env = childEnvironment(input.env);
		const conflicts = [...conflictingEnvironment(env), ...(await conflictingConfig(input.dataDir))];
		if (conflicts.length > 0) throw new AntigravityRoutingConflictError(conflicts);
		const command = await resolveAgy(env);
		if (command === undefined) throw new AntigravityNotInstalledError();
		const relay = new AntigravityRelay(input.upstream, input.timeoutMs);
		let cwd: string | undefined;
		try {
			const endpoint = await relay.start();
			// agy に見せる作業ディレクトリは空にする。Luna のワークスペースのファイルを agy に読ませない。
			cwd = await mkdtemp(join(tmpdir(), "luna-agy-"));
			const child = spawn(
				command,
				[
					"acp",
					"--gemini-dir",
					input.dataDir,
					"--cloud_code_endpoint",
					endpoint,
					"--include-default-customizations=false",
					"--disable-telemetry",
				],
				{ cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true },
			);
			return new AgyRun(relay, child, cwd, input);
		} catch (error) {
			await relay.close();
			if (cwd !== undefined) await rm(cwd, { recursive: true, force: true });
			throw error;
		}
	}

	fail(error: Error): void {
		if (this.#settled) return;
		this.#settled = true;
		this.#reject(error);
	}

	#touch(): void {
		if (this.#timeoutMs === undefined) return;
		clearTimeout(this.#timer);
		const timeoutMs = this.#timeoutMs;
		this.#timer = setTimeout(() => {
			this.fail(new Error(`Antigravity request timed out after ${timeoutMs} ms without progress`));
		}, timeoutMs);
	}

	// 失敗（違反の検知、中継の失敗、終了、中断、時間切れ）が先に起きたらそれを投げる。
	async wait<T>(operation: Promise<T>): Promise<T> {
		return await Promise.race([operation, this.#failed]);
	}

	async request(method: string, params: unknown): Promise<unknown> {
		return await this.wait(this.acp.request(method, params));
	}

	async open(dataDir: string): Promise<string> {
		initializeResultSchema.parse(
			await this.request("initialize", {
				protocolVersion: 1,
				clientCapabilities: {},
				clientInfo: { name: "luna", version: "1" },
			}),
		);
		try {
			const result = newSessionResultSchema.parse(
				await this.request("session/new", { cwd: this.#cwd, mcpServers: [] }),
			);
			return result.sessionId;
		} catch (error) {
			if (error instanceof AcpError && error.code === AUTH_REQUIRED_CODE) {
				throw new AntigravityLoginRequiredError(dataDir);
			}
			throw error;
		}
	}

	async configure(sessionId: string, configId: string, value: string): Promise<void> {
		const result = configResultSchema.parse(
			await this.request("session/set_config_option", { sessionId, configId, value }),
		);
		const current = result.configOptions.find((option) => option.id === configId)?.currentValue;
		if (current !== value) {
			throw new Error(
				`Antigravity CLI did not select ${configId} ${value} (current: ${String(current)}). ` +
					"It may not be available for this account.",
			);
		}
	}

	async close(): Promise<void> {
		this.#settled = true;
		clearTimeout(this.#timer);
		this.#signal?.removeEventListener("abort", this.#onAbort);
		if (
			this.#child.exitCode == null &&
			this.#child.signalCode == null &&
			this.#child.pid !== undefined
		) {
			try {
				process.kill(-this.#child.pid, "SIGKILL");
			} catch {
				this.#child.kill("SIGKILL");
			}
			await this.#exited;
		}
		this.acp.close(new Error("Antigravity CLI was closed"));
		await this.relay.close();
		await rm(this.#cwd, { recursive: true, force: true });
	}
}

export type GenerationInput = AgyRunInput &
	Readonly<{
		selection: AntigravitySelection;
		buildBody(cli: CliGenerationRequest): string;
		onResponse(status: number): void;
		onEnvelope(envelope: StreamEnvelope): void;
	}>;

export type GenerationReport = Readonly<{ checkpoints: number; duplicateGenerations: number }>;

export async function runAntigravityGeneration(input: GenerationInput): Promise<GenerationReport> {
	const run = await AgyRun.start(input);
	try {
		const sessionId = await run.open(input.dataDir);
		run.relay.expectGeneration({
			sessionId,
			slug: input.selection.slug,
			buildBody: input.buildBody,
			onResponse: input.onResponse,
			onEnvelope: input.onEnvelope,
		});
		await run.configure(sessionId, "model", input.selection.configModel);
		await run.configure(sessionId, "thought_level", input.selection.configThought);
		const prompt = run.acp
			.request("session/prompt", { sessionId, prompt: [{ type: "text", text: CLI_PROMPT }] })
			.then(async () => {
				if (!run.relay.generationStarted) {
					throw new Error(
						"Antigravity CLI finished its turn without sending the generation through luna",
					);
				}
				await run.relay.generation;
			});
		await run.wait(Promise.race([run.relay.generation, prompt]));
		return {
			checkpoints: run.relay.checkpoints,
			duplicateGenerations: run.relay.duplicateGenerations,
		};
	} finally {
		await run.close();
	}
}

export type LoginState = "ready" | "not_installed" | "logged_out";

// ログイン状態は ACP の session/new で確かめる。資格情報のファイルは読まない。生成は通さない。
export async function checkAntigravityLogin(input: AgyRunInput): Promise<LoginState> {
	let run: AgyRun;
	try {
		run = await AgyRun.start({ ...input, timeoutMs: CHECK_TIMEOUT_MS });
	} catch (error) {
		if (error instanceof AntigravityNotInstalledError) return "not_installed";
		throw error;
	}
	try {
		await run.open(input.dataDir);
		return "ready";
	} catch (error) {
		if (error instanceof AntigravityLoginRequiredError) return "logged_out";
		throw error;
	} finally {
		await run.close();
	}
}
