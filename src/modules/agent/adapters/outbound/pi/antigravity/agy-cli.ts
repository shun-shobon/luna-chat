import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { findExecutable } from "../cli/cli-support";
import type { HeldProcess, ProcessPool } from "../cli/process-pool";
import { AgyProcess, AntigravityLoginRequiredError, RequestGuard } from "./agy-process";
import type { AgyLaunch, GenerationReport, GenerationRequest } from "./agy-process";

// agy 1.5.17 の --cloud_code_endpoint の既定値。中継はここへだけ転送する。
export const CLOUD_CODE_UPSTREAM = "https://daily-cloudcode-pa.googleapis.com";

const AGY_COMMAND = "agy";
const INSTALL_HINT = "Antigravity CLI is not installed. Install it so that `agy` is on PATH.";
const CHECK_TIMEOUT_MS = 60_000;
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

type Env = Record<string, string | undefined>;

// 中継を通らない経路の設定があれば、agy を使う前に止める。黙って別の認証へ切り替えさせない。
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

export type AgyRunInput = Readonly<{
	dataDir: string;
	upstream: string;
	env?: Env;
	signal?: AbortSignal;
	timeoutMs?: number;
}>;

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

// 経路を変える環境変数を確かめてから agy の場所を探し、起動条件を決める。経路の拒否（設定ファイルを含む）は未インストールより先に報告する。
// agy があるときの設定ファイルの確認は呼び出し側が行う。生成では、常駐プロセスを専有してから読み、競合があればそのプロセスを捨てるため。
async function prepareLaunch(input: AgyRunInput): Promise<AgyLaunch> {
	input.signal?.throwIfAborted();
	const env = childEnvironment(input.env);
	const envConflicts = conflictingEnvironment(env);
	if (envConflicts.length > 0) {
		throw new AntigravityRoutingConflictError([
			...envConflicts,
			...(await conflictingConfig(input.dataDir)),
		]);
	}
	const command = await findExecutable(AGY_COMMAND, env["PATH"]);
	if (command === undefined) {
		await assertRoutingConfig(input.dataDir);
		throw new AntigravityNotInstalledError();
	}
	return { command, dataDir: input.dataDir, upstream: input.upstream, env };
}

async function assertRoutingConfig(dataDir: string): Promise<void> {
	const conflicts = await conflictingConfig(dataDir);
	if (conflicts.length > 0) throw new AntigravityRoutingConflictError(conflicts);
}

// 常駐プロセスを分けるキー。同じプロセスを使い回すのは、起動の引数・環境変数・モデルがすべて同じ要求だけにする。
function launchKey(launch: AgyLaunch, configModel: string): string {
	const env = Object.entries(launch.env).toSorted(([left], [right]) => left.localeCompare(right));
	return createHash("sha256")
		.update(
			JSON.stringify({
				command: launch.command,
				dataDir: launch.dataDir,
				upstream: launch.upstream,
				configModel,
				env,
			}),
		)
		.digest("hex");
}

export type GenerationInput = AgyRunInput &
	GenerationRequest &
	Readonly<{
		pool: ProcessPool<AgyProcess>;
	}>;

export async function runAntigravityGeneration(input: GenerationInput): Promise<GenerationReport> {
	const launch = await prepareLaunch(input);
	return await input.pool.use(
		launchKey(launch, input.selection.configModel),
		input.signal,
		async (held) =>
			await withAgy(held, launch, input, async (agy, guard) => await agy.generate(guard, input)),
	);
}

// 要求が来る前に agy を起動しておく。
export async function prepareAntigravity(
	input: AgyRunInput & Pick<GenerationInput, "pool" | "selection">,
): Promise<void> {
	const launch = await prepareLaunch(input);
	input.pool.warm(launchKey(launch, input.selection.configModel), async (held) => {
		await withAgy(held, launch, input, async () => {});
	});
}

async function withAgy<T>(
	held: HeldProcess<AgyProcess>,
	launch: AgyLaunch,
	input: AgyRunInput,
	operation: (agy: AgyProcess, guard: RequestGuard) => Promise<T>,
): Promise<T> {
	const guard = new RequestGuard(input);
	try {
		// 使い回すプロセスでも、専有するたびに設定を読み直す。経路の設定が変わったら、そのプロセスも捨てる。
		await assertRoutingConfig(input.dataDir);
		let agy = await held.current();
		if (agy === undefined) {
			agy = await AgyProcess.start(launch, guard);
			held.keep(agy);
		}
		return await operation(agy, guard);
	} finally {
		guard.dispose();
	}
}

export type LoginState = "ready" | "not_installed" | "logged_out";

export type AgyProbe<T> =
	| Readonly<{ state: "ready"; value: T }>
	| Readonly<{ state: Exclude<LoginState, "ready"> }>;

// 生成を送らない確認。常駐プロセスを使わず、確認のたびに起動して止める。
export async function probeAntigravity<T>(
	input: AgyRunInput,
	probe: (agy: AgyProcess, guard: RequestGuard) => Promise<T>,
): Promise<AgyProbe<T>> {
	let launch: AgyLaunch;
	try {
		launch = await prepareLaunch(input);
	} catch (error) {
		if (error instanceof AntigravityNotInstalledError) return { state: "not_installed" };
		throw error;
	}
	await assertRoutingConfig(input.dataDir);
	const guard = new RequestGuard({
		signal: input.signal,
		timeoutMs: input.timeoutMs ?? CHECK_TIMEOUT_MS,
	});
	let agy: AgyProcess | undefined;
	try {
		agy = await AgyProcess.start(launch, guard);
		return { state: "ready", value: await probe(agy, guard) };
	} catch (error) {
		if (error instanceof AntigravityLoginRequiredError) return { state: "logged_out" };
		throw error;
	} finally {
		guard.dispose();
		await agy?.close();
	}
}

// ログイン状態は ACP の session/new で確かめる。資格情報のファイルは読まない。
export async function checkAntigravityLogin(input: AgyRunInput): Promise<LoginState> {
	const result = await probeAntigravity(input, async (agy, guard) => {
		await agy.checkLogin(guard);
	});
	return result.state;
}
