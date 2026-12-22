import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { AcpConnection, AcpError } from "./acp";
import type { CliGenerationRequest, StreamEnvelope } from "./cloud-code";
import type { AntigravitySelection } from "./model-catalog";
import { AntigravityRelay } from "./relay";
import type { RelayTurn } from "./relay";

// agy に送るプロンプト。中継が生成の中身を差し替えるので、モデルには届かない。
const CLI_PROMPT = "Reply with the single word OK. Do not use any tools.";
// ACP の session/new が未ログインのときに返すコード。
const AUTH_REQUIRED_CODE = -32000;

export class AntigravityLoginRequiredError extends Error {
	override name = "AntigravityLoginRequiredError";
	constructor(dataDir: string) {
		super(
			`Antigravity CLI is not logged in for luna. Run \`agy acp --login --gemini-dir ${dataDir}\` and try again.`,
		);
	}
}

const initializeResultSchema = z.object({
	protocolVersion: z.literal(1),
	agentCapabilities: z
		.looseObject({
			sessionCapabilities: z.looseObject({ close: z.looseObject({}).optional() }).optional(),
		})
		.optional(),
});
const newSessionResultSchema = z.object({ sessionId: z.string().min(1) });
const configResultSchema = z.object({
	configOptions: z.array(
		z.object({ id: z.string(), currentValue: z.union([z.string(), z.boolean()]) }),
	),
});

export type AgyLaunch = Readonly<{
	command: string;
	dataDir: string;
	upstream: string;
	env: Readonly<Record<string, string>>;
}>;

export type GenerationRequest = Readonly<{
	selection: AntigravitySelection;
	buildBody(cli: CliGenerationRequest): string;
	onResponse(status: number): void;
	onEnvelope(envelope: StreamEnvelope): void;
}>;

export type GenerationReport = Readonly<{ checkpoints: number; duplicateGenerations: number }>;

function abortReason(signal: AbortSignal): Error {
	const reason: unknown = signal.reason;
	return reason instanceof Error ? reason : new Error("Antigravity request aborted");
}

// 1回の要求の中断・時間切れ・失敗をまとめる。常駐する agy を共有しても、待つのは自分の要求の失敗だけにする。
export class RequestGuard {
	readonly timeoutMs: number | undefined;
	readonly #failed: Promise<never>;
	readonly #signal: AbortSignal | undefined;
	readonly #onAbort: () => void;
	#reject: (error: Error) => void = () => {};
	#timer: NodeJS.Timeout | undefined;
	#settled = false;

	constructor(input: Readonly<{ signal?: AbortSignal; timeoutMs?: number }>) {
		this.timeoutMs = input.timeoutMs;
		this.#signal = input.signal;
		this.#failed = new Promise<never>((_, reject) => {
			this.#reject = reject;
		});
		this.#failed.catch(() => {});
		this.#onAbort = () => {
			if (this.#signal) this.fail(abortReason(this.#signal));
		};
		if (this.#signal?.aborted ?? false) this.#onAbort();
		else this.#signal?.addEventListener("abort", this.#onAbort, { once: true });
		this.touch();
	}

	fail(error: Error): void {
		if (this.#settled) return;
		this.#settled = true;
		this.#reject(error);
	}

	touch(): void {
		if (this.timeoutMs === undefined || this.#settled) return;
		clearTimeout(this.#timer);
		const timeoutMs = this.timeoutMs;
		this.#timer = setTimeout(() => {
			this.fail(new Error(`Antigravity request timed out after ${timeoutMs} ms without progress`));
		}, timeoutMs);
	}

	// 失敗（違反の検知、中継の失敗、終了、中断、時間切れ）が先に起きたらそれを投げる。
	async wait<T>(operation: Promise<T>): Promise<T> {
		return await Promise.race([operation, this.#failed]);
	}

	dispose(): void {
		this.#settled = true;
		clearTimeout(this.#timer);
		this.#signal?.removeEventListener("abort", this.#onAbort);
	}
}

// Node.js の終了時に、常駐中の agy をプロセスグループごと止める。detached の子は親が終わっても残るため。
const liveProcesses = new Set<AgyProcess>();

function killLiveProcesses(): void {
	for (const agy of liveProcesses) agy.killNow();
}

function track(agy: AgyProcess): void {
	if (liveProcesses.size === 0) process.on("exit", killLiveProcesses);
	liveProcesses.add(agy);
}

function untrack(agy: AgyProcess): void {
	liveProcesses.delete(agy);
	if (liveProcesses.size === 0) process.off("exit", killLiveProcesses);
}

// 1つの agy acp と、その専用の中継と空の作業ディレクトリ。initialize は起動時に一度だけ行い、要求ごとに session/new から始める。
export class AgyProcess {
	readonly #child: ChildProcessWithoutNullStreams;
	readonly #relay: AntigravityRelay;
	readonly #acp: AcpConnection;
	readonly #cwd: string;
	readonly #dataDir: string;
	readonly #exited: Promise<void>;
	#guard: RequestGuard | undefined;
	#broken: Error | undefined;
	#closing: Promise<void> | undefined;
	#closeSupported = false;

	private constructor(
		relay: AntigravityRelay,
		child: ChildProcessWithoutNullStreams,
		cwd: string,
		dataDir: string,
	) {
		this.#relay = relay;
		this.#child = child;
		this.#cwd = cwd;
		this.#dataDir = dataDir;
		this.#acp = new AcpConnection(child, (error) => {
			this.#fail(error);
		});
		relay.onFailure((error) => {
			this.#fail(error);
		});
		child.stderr.resume();
		child.stdin.on("error", () => {
			// 終了したプロセスへの書き込みの失敗は、exit の側で報告する。
		});
		this.#exited = new Promise<void>((resolve) => {
			child.once("exit", (code, signal) => {
				const error = new Error(
					`Antigravity CLI exited (${code ?? signal ?? "unknown"}) before the request finished. ` +
						`See the agy logs under ${dataDir}/antigravity-cli/log.`,
				);
				this.#acp.close(error);
				this.#fail(error);
				resolve();
			});
		});
		child.once("error", (error) => {
			this.#fail(error);
		});
		this.#hold(false);
	}

	// 起動して initialize まで済ませる。途中で失敗したら片付けて投げる。
	static async start(launch: AgyLaunch, guard: RequestGuard): Promise<AgyProcess> {
		const relay = new AntigravityRelay(launch.upstream);
		let cwd: string | undefined;
		let agy: AgyProcess;
		try {
			const endpoint = await relay.start();
			// agy に見せる作業ディレクトリは空にする。Luna のワークスペースのファイルを agy に読ませない。
			cwd = await mkdtemp(join(tmpdir(), "luna-agy-"));
			const child = spawn(
				launch.command,
				[
					"acp",
					"--gemini-dir",
					launch.dataDir,
					"--cloud_code_endpoint",
					endpoint,
					"--include-default-customizations=false",
					"--disable-telemetry",
				],
				{ cwd, env: launch.env, stdio: ["pipe", "pipe", "pipe"], detached: true },
			);
			agy = new AgyProcess(relay, child, cwd, launch.dataDir);
		} catch (error) {
			await relay.close();
			if (cwd !== undefined) await rm(cwd, { recursive: true, force: true });
			throw error;
		}
		track(agy);
		try {
			await agy.#use(guard, async () => {
				const result = initializeResultSchema.parse(
					await agy.#request(guard, "initialize", {
						protocolVersion: 1,
						clientCapabilities: {},
						clientInfo: { name: "luna", version: "1" },
					}),
				);
				agy.#closeSupported = result.agentCapabilities?.sessionCapabilities?.close !== undefined;
			});
		} catch (error) {
			await agy.close();
			throw error;
		}
		return agy;
	}

	// 違反・中継の失敗・終了のどれかが起きたら、そのプロセスは二度と使わない。
	get broken(): boolean {
		return this.#broken !== undefined;
	}

	// ログインの確認。session/new が通るかだけを見て、生成は送らない。
	async checkLogin(guard: RequestGuard): Promise<void> {
		await this.#use(guard, async () => {
			const sessionId = await this.#newSession(guard);
			await this.#closeSession(guard, sessionId);
		});
	}

	// 使用枠。セッションを作る時に agy が問い合わせる応答を中継から受け取る。生成は送らない。
	async readQuotaSummary(guard: RequestGuard): Promise<unknown> {
		return await this.#use(guard, async () => {
			const sessionId = await this.#newSession(guard);
			const summary = await guard.wait(this.#relay.quotaSummary);
			await this.#closeSession(guard, sessionId);
			return summary;
		});
	}

	async generate(guard: RequestGuard, request: GenerationRequest): Promise<GenerationReport> {
		return await this.#use(guard, async (turn) => {
			const sessionId = await this.#newSession(guard);
			turn.expectGeneration({
				sessionId,
				slug: request.selection.slug,
				buildBody: request.buildBody,
				onResponse: request.onResponse,
				onEnvelope: request.onEnvelope,
			});
			await this.#configure(guard, sessionId, "model", request.selection.configModel);
			await this.#configure(guard, sessionId, "thought_level", request.selection.configThought);
			const prompt = this.#acp
				.request("session/prompt", { sessionId, prompt: [{ type: "text", text: CLI_PROMPT }] })
				.then(() => {
					if (!turn.generationStarted) {
						throw new Error(
							"Antigravity CLI finished its turn without sending the generation through luna",
						);
					}
				});
			// 上流の生成が終わっても、agy が固定の応答を読み終えてターンを閉じるまでは次のセッションへ進めない。
			await guard.wait(Promise.all([turn.generation, prompt]));
			await this.#closeSession(guard, sessionId);
			return { checkpoints: turn.checkpoints, duplicateGenerations: turn.duplicateGenerations };
		});
	}

	close(): Promise<void> {
		this.#closing ??= this.#shutdown();
		return this.#closing;
	}

	// Node.js の終了時に同期で止める。非同期の片付けは走らない。
	killNow(): void {
		this.#kill();
		rmSync(this.#cwd, { recursive: true, force: true });
	}

	async #use<T>(guard: RequestGuard, operation: (turn: RelayTurn) => Promise<T>): Promise<T> {
		if (this.#broken !== undefined) throw this.#broken;
		this.#guard = guard;
		this.#hold(true);
		const turn = this.#relay.beginTurn({
			timeoutMs: guard.timeoutMs,
			onActivity: () => {
				guard.touch();
			},
		});
		try {
			return await operation(turn);
		} finally {
			this.#relay.endTurn(turn);
			this.#guard = undefined;
			this.#hold(false);
		}
	}

	async #request(guard: RequestGuard, method: string, params: unknown): Promise<unknown> {
		return await guard.wait(this.#acp.request(method, params));
	}

	async #newSession(guard: RequestGuard): Promise<string> {
		try {
			const result = newSessionResultSchema.parse(
				await this.#request(guard, "session/new", { cwd: this.#cwd, mcpServers: [] }),
			);
			this.#acp.beginSession(result.sessionId);
			return result.sessionId;
		} catch (error) {
			if (error instanceof AcpError && error.code === AUTH_REQUIRED_CODE) {
				throw new AntigravityLoginRequiredError(this.#dataDir);
			}
			throw error;
		}
	}

	// session/close は agy が能力として示したときだけ使う。示さなければ閉じずに次の session/new へ進む。
	async #closeSession(guard: RequestGuard, sessionId: string): Promise<void> {
		this.#acp.forgetSession(sessionId);
		if (this.#closeSupported) await this.#request(guard, "session/close", { sessionId });
	}

	async #configure(
		guard: RequestGuard,
		sessionId: string,
		configId: string,
		value: string,
	): Promise<void> {
		const result = configResultSchema.parse(
			await this.#request(guard, "session/set_config_option", { sessionId, configId, value }),
		);
		const current = result.configOptions.find((option) => option.id === configId)?.currentValue;
		if (current !== value) {
			throw new Error(
				`Antigravity CLI did not select ${configId} ${value} (current: ${String(current)}). ` +
					"It may not be available for this account.",
			);
		}
	}

	#fail(error: Error): void {
		if (this.#broken !== undefined) return;
		this.#broken = error;
		if (this.#guard !== undefined) {
			this.#guard.fail(error);
			return;
		}
		// 待機中に壊れたものは、次の要求を待たずに片付ける。失敗を受け取る要求は無く、作業ディレクトリは空なので残っても中身は漏れない。
		void this.close().catch(() => {});
	}

	// 終わっていなければプロセスグループごと止め、止めたかを返す。
	#kill(): boolean {
		const pid = this.#child.pid;
		if (this.#child.exitCode != null || this.#child.signalCode != null || pid === undefined) {
			return false;
		}
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			this.#child.kill("SIGKILL");
		}
		return true;
	}

	// 要求の間だけ子プロセス・パイプ・中継が Node.js を生かす。待機中の常駐は終了を妨げない。
	#hold(active: boolean): void {
		const handles: { ref(): unknown; unref(): unknown }[] = [this.#child, this.#relay];
		for (const stream of [this.#child.stdin, this.#child.stdout, this.#child.stderr]) {
			if (stream instanceof Socket) handles.push(stream);
		}
		for (const handle of handles) {
			if (active) handle.ref();
			else handle.unref();
		}
	}

	async #shutdown(): Promise<void> {
		this.#broken ??= new Error("Antigravity CLI was closed");
		if (this.#kill()) await this.#exited;
		this.#acp.close(new Error("Antigravity CLI was closed"));
		await this.#relay.close();
		await rm(this.#cwd, { recursive: true, force: true });
		untrack(this);
	}
}
