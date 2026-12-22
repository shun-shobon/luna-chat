import { randomBytes } from "node:crypto";
import * as http from "node:http";
import * as https from "node:https";

import {
	cliGenerationRequestSchema,
	cliRequestTypeSchema,
	streamEnvelopeSchema,
	SYNTHETIC_STREAM,
	upstreamErrorText,
} from "./cloud-code";
import type { CliGenerationRequest, StreamEnvelope } from "./cloud-code";

// agy 1.5.17 が起動と認証の確認で呼ぶ Cloud Code Assist のメソッド。生成を含まないので、そのまま通す。
const PASSTHROUGH_METHODS = new Set([
	"loadCodeAssist",
	"fetchUserInfo",
	"fetchAvailableModels",
	"fetchAdminControls",
	"retrieveUserQuotaSummary",
	"listExperiments",
]);
const QUOTA_METHOD = "retrieveUserQuotaSummary";
const GENERATION_METHOD = "streamGenerateContent";

// 上流へ渡す agy のヘッダー。値は転送するだけで、記録しない。
const FORWARDED_HEADERS = ["authorization", "content-type", "user-agent"] as const;
const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const MAX_STREAM_BYTES = 64 * 1024 * 1024;
const MAX_QUOTA_BYTES = 1024 * 1024;
const MAX_ERROR_BYTES = 65_536;
const STRIPPED_RESPONSE_HEADERS = new Set([
	"connection",
	"transfer-encoding",
	"keep-alive",
	"server",
	"date",
]);

type Destroyable = { destroy(error?: Error): void };

export type GenerationHandler = Readonly<{
	// agy の session/new が返したセッションと、session/set_config_option で選んだ CLI のスラッグ。
	sessionId: string;
	slug: string;
	buildBody(cli: CliGenerationRequest): string;
	onResponse(status: number): void;
	onEnvelope(envelope: StreamEnvelope): void;
}>;

class RelayFailure extends Error {
	override name = "AntigravityRelayError";
}

export type RelayTurnOptions = Readonly<{
	timeoutMs: number | undefined;
	onActivity(): void;
}>;

// 1回の要求のあいだの中継の状態。常駐する agy の要求ごとに作り直し、前の要求の生成や数を持ち越さない。
export class RelayTurn {
	readonly timeoutMs: number | undefined;
	readonly onActivity: () => void;
	readonly generation: Promise<void>;
	handler: GenerationHandler | undefined;
	generationStarted = false;
	duplicateGenerations = 0;
	checkpoints = 0;
	#settle: { resolve(): void; reject(error: Error): void } | undefined;

	constructor(options: RelayTurnOptions) {
		this.timeoutMs = options.timeoutMs;
		this.onActivity = options.onActivity;
		this.generation = new Promise<void>((resolve, reject) => {
			this.#settle = { resolve, reject };
		});
		// 生成を待たない使い方（ログインの確認や起動）で、未処理の拒否にしない。
		this.generation.catch(() => {});
	}

	expectGeneration(handler: GenerationHandler): void {
		this.handler = handler;
	}

	resolve(): void {
		this.#settle?.resolve();
	}

	reject(error: Error): void {
		this.#settle?.reject(error);
	}
}

export class AntigravityRelay {
	readonly #upstream: URL;
	readonly #prefix = `/agy/${randomBytes(32).toString("base64url")}`;
	readonly #server: http.Server;
	readonly #sockets = new Set<Destroyable>();
	readonly #active = new Set<Promise<void>>();
	readonly #quota = Promise.withResolvers<unknown>();
	#turn: RelayTurn | undefined;
	#closed = false;
	#failure: Error | undefined;
	#onFailure: ((error: Error) => void) | undefined;

	constructor(upstream: string) {
		this.#upstream = new URL(upstream);
		const loopback = ["127.0.0.1", "::1", "localhost"].includes(this.#upstream.hostname);
		if (
			(this.#upstream.protocol !== "https:" &&
				!(this.#upstream.protocol === "http:" && loopback)) ||
			this.#upstream.username !== "" ||
			this.#upstream.password !== "" ||
			this.#upstream.search !== "" ||
			this.#upstream.hash !== ""
		) {
			throw new Error("Antigravity upstream must be HTTPS or a loopback HTTP fixture");
		}
		// 使用枠を読まない使い方（生成とログインの確認）で、未処理の拒否にしない。
		this.#quota.promise.catch(() => {});
		this.#server = http.createServer((request, response) => {
			const operation = this.#handle(request, response).finally(() =>
				this.#active.delete(operation),
			);
			this.#active.add(operation);
		});
	}

	// 失敗は一度だけ記録し、待っている側へ知らせる。
	onFailure(listener: (error: Error) => void): void {
		this.#onFailure = listener;
	}

	// agy が起動時に自分のログインで問い合わせる使用枠の、上流の最初の応答。
	get quotaSummary(): Promise<unknown> {
		return this.#quota.promise;
	}

	beginTurn(options: RelayTurnOptions): RelayTurn {
		if (this.#turn !== undefined) throw new Error("Antigravity relay is already serving a request");
		const turn = new RelayTurn(options);
		this.#turn = turn;
		if (this.#failure !== undefined) turn.reject(this.#failure);
		return turn;
	}

	endTurn(turn: RelayTurn): void {
		if (this.#turn === turn) this.#turn = undefined;
		turn.reject(new RelayFailure("Antigravity request ended before the generation finished"));
	}

	// 要求を待っていない間は、待ち受けが Node.js の終了を妨げないようにする。
	ref(): void {
		this.#server.ref();
	}

	unref(): void {
		this.#server.unref();
	}

	async start(): Promise<string> {
		await new Promise<void>((resolve, reject) => {
			this.#server.once("error", reject);
			this.#server.listen(0, "127.0.0.1", () => {
				this.#server.off("error", reject);
				resolve();
			});
		});
		const address = this.#server.address();
		if (address == null || typeof address === "string") {
			throw new Error("Antigravity relay did not get a TCP address");
		}
		return `http://127.0.0.1:${address.port}${this.#prefix}`;
	}

	async close(): Promise<void> {
		this.#closed = true;
		for (const socket of this.#sockets) socket.destroy(new Error("Antigravity relay closed"));
		this.#sockets.clear();
		this.#server.closeAllConnections();
		await new Promise<void>((resolve) => {
			if (!this.#server.listening) {
				resolve();
				return;
			}
			this.#server.close(() => {
				resolve();
			});
		});
		await Promise.allSettled(this.#active);
		this.#turn?.reject(new RelayFailure("Antigravity relay closed before the generation finished"));
	}

	// 失敗した中継は使い続けない。最初の失敗だけを、要求中ならその要求と持ち主へ知らせる。
	#fail(error: Error): void {
		if (this.#failure !== undefined) return;
		this.#failure = error;
		this.#turn?.reject(error);
		this.#onFailure?.(error);
	}

	async #handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
		this.#sockets.add(request);
		this.#sockets.add(response);
		// 接続を使い回させない。待ち受けの間に残った接続が Node.js の終了を妨げないようにする。
		response.setHeader("connection", "close");
		try {
			const url = new URL(request.url ?? "/", "http://127.0.0.1");
			// 接頭辞を知らない相手（ブラウザ経由の要求を含む）は相手にしない。
			if (
				this.#closed ||
				request.method !== "POST" ||
				request.headers.origin !== undefined ||
				!url.pathname.startsWith(`${this.#prefix}/v1internal:`)
			) {
				response.writeHead(404).end();
				return;
			}
			this.#turn?.onActivity();
			const method = url.pathname.slice(`${this.#prefix}/v1internal:`.length);
			const encoding = request.headers["content-encoding"];
			if (encoding !== undefined && encoding !== "identity") {
				this.#reject(response, 415, `Antigravity CLI sent an encoded request body (${encoding})`);
				return;
			}
			if (PASSTHROUGH_METHODS.has(method) && url.search === "") {
				await this.#passthrough(request, response, method);
				return;
			}
			if (method === GENERATION_METHOD && url.search === "?alt=sse") {
				await this.#generate(request, response);
				return;
			}
			this.#reject(
				response,
				404,
				`Antigravity CLI called an unexpected endpoint: v1internal:${method}${url.search}`,
			);
		} catch (error) {
			this.#fail(error instanceof Error ? error : new Error(String(error)));
			if (response.headersSent) response.destroy();
			else response.writeHead(502).end();
		} finally {
			this.#sockets.delete(request);
			this.#sockets.delete(response);
		}
	}

	#reject(response: http.ServerResponse, status: number, message: string): void {
		this.#fail(new RelayFailure(message));
		response.writeHead(status).end();
	}

	// 生成の要求には、上流の結果にかかわらず固定の応答だけを返す。生の応答も上流のエラーも agy には渡さない。
	#respondSynthetic(response: http.ServerResponse): void {
		const body = Buffer.from(SYNTHETIC_STREAM);
		response
			.writeHead(200, {
				"content-type": "text/event-stream",
				"content-length": body.length,
				connection: "close",
			})
			.end(body);
	}

	async #passthrough(
		request: http.IncomingMessage,
		response: http.ServerResponse,
		method: string,
	): Promise<void> {
		const body = await readBody(request);
		const readsQuota = method === QUOTA_METHOD;
		const upstreamResponse = await this.#send(
			`/v1internal:${method}`,
			forwardedHeaders(request, !readsQuota),
			body,
			this.#turn?.timeoutMs,
		);
		const headers: http.OutgoingHttpHeaders = {};
		for (const [name, value] of Object.entries(upstreamResponse.headers)) {
			if (!STRIPPED_RESPONSE_HEADERS.has(name) && value !== undefined) headers[name] = value;
		}
		headers["connection"] = "close";
		const status = upstreamResponse.statusCode ?? 502;
		response.writeHead(status, headers);
		if (readsQuota) {
			const text = await readLimited(upstreamResponse, MAX_QUOTA_BYTES);
			response.end(text);
			this.#settleQuota(status, text);
			return;
		}
		for await (const chunk of upstreamResponse) {
			if (!response.write(toBuffer(chunk))) await waitForDrain(response);
		}
		response.end();
	}

	// 使用枠の問い合わせの失敗は、生成の失敗にしない。
	#settleQuota(status: number, text: string): void {
		if (status !== 200) {
			this.#quota.reject(new RelayFailure(upstreamErrorText(status, text)));
			return;
		}
		this.#quota.resolve(parseJson(Buffer.from(text)));
	}

	async #generate(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
		const raw = parseJson(await readBody(request));
		const type = cliRequestTypeSchema.safeParse(raw);
		if (!type.success) {
			this.#respondSynthetic(response);
			this.#fail(
				new RelayFailure(
					`Antigravity CLI sent an unexpected generation request: ${type.error.message}`,
				),
			);
			return;
		}
		if (type.data.requestType === "checkpoint") {
			// 会話の題名などの補助の生成。枠を使わないよう上流へは送らない。
			if (this.#turn !== undefined) this.#turn.checkpoints += 1;
			this.#respondSynthetic(response);
			return;
		}
		this.#respondSynthetic(response);
		if (type.data.requestType !== "agent") {
			this.#fail(
				new RelayFailure(
					`Antigravity CLI sent an unexpected generation type: ${type.data.requestType}`,
				),
			);
			return;
		}
		const parsed = cliGenerationRequestSchema.safeParse(raw);
		if (!parsed.success) {
			this.#fail(
				new RelayFailure(
					`Antigravity CLI sent an unexpected generation request: ${parsed.error.message}`,
				),
			);
			return;
		}
		const cli = parsed.data;
		const turn = this.#turn;
		const handler = turn?.handler;
		if (turn === undefined || handler === undefined) {
			this.#fail(
				new RelayFailure("Antigravity CLI started a generation that luna did not request"),
			);
			return;
		}
		// 重複の判定より先にセッションを照らし合わせる。遅れて届いた前の要求の生成を、今の要求の重複として数えない。
		if (cli.request.labels["cascade_id"] !== handler.sessionId) {
			this.#fail(new RelayFailure("Antigravity CLI generation request belongs to another session"));
			return;
		}
		if (turn.generationStarted) {
			// 再試行や続きの要求は上流へ送らない。同じ生成を二度しない。
			turn.duplicateGenerations += 1;
			return;
		}
		turn.generationStarted = true;
		if (cli.model !== handler.slug) {
			this.#fail(
				new RelayFailure(
					`Antigravity CLI requested model ${cli.model}, but luna selected ${handler.slug}`,
				),
			);
			return;
		}
		await this.#forwardGeneration(request, cli, turn, handler);
	}

	async #forwardGeneration(
		request: http.IncomingMessage,
		cli: CliGenerationRequest,
		turn: RelayTurn,
		handler: GenerationHandler,
	): Promise<void> {
		const body = Buffer.from(handler.buildBody(cli));
		const upstreamResponse = await this.#send(
			`/v1internal:${GENERATION_METHOD}?alt=sse`,
			forwardedHeaders(request, false),
			body,
			turn.timeoutMs,
		);
		const status = upstreamResponse.statusCode ?? 0;
		handler.onResponse(status);
		if (status !== 200) {
			const errorBody = await readLimited(upstreamResponse, MAX_ERROR_BYTES);
			this.#fail(new RelayFailure(upstreamErrorText(status, errorBody)));
			return;
		}
		const encoding = upstreamResponse.headers["content-encoding"];
		if (encoding !== undefined && encoding !== "identity") {
			this.#fail(new RelayFailure(`Antigravity upstream sent an encoded stream (${encoding})`));
			return;
		}
		const contentType = upstreamResponse.headers["content-type"] ?? "";
		if (!contentType.startsWith("text/event-stream")) {
			this.#fail(
				new RelayFailure(
					`Antigravity upstream sent ${contentType || "no content type"} instead of SSE`,
				),
			);
			return;
		}
		const decoder = new TextDecoder();
		let pending = "";
		let received = 0;
		const consume = (final: boolean) => {
			const lines = pending.split("\n");
			pending = final ? "" : (lines.pop() ?? "");
			for (const rawLine of lines) {
				const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
				if (line === "") continue;
				if (!line.startsWith("data:")) {
					throw new RelayFailure(
						`Antigravity upstream sent an unexpected SSE line: ${line.slice(0, 100)}`,
					);
				}
				const envelope = streamEnvelopeSchema.safeParse(
					parseJson(Buffer.from(line.slice(5).trim())),
				);
				if (!envelope.success) {
					throw new RelayFailure(
						`Antigravity upstream sent an unexpected stream event: ${envelope.error.message}`,
					);
				}
				handler.onEnvelope(envelope.data);
			}
		};
		for await (const rawChunk of upstreamResponse) {
			const chunk = toBuffer(rawChunk);
			received += chunk.length;
			if (received > MAX_STREAM_BYTES)
				throw new RelayFailure("Antigravity upstream stream is too large");
			turn.onActivity();
			pending += decoder.decode(chunk, { stream: true });
			consume(false);
		}
		if (!upstreamResponse.complete) {
			throw new RelayFailure("Antigravity upstream stream ended before it was complete");
		}
		pending += decoder.decode();
		consume(true);
		turn.resolve();
	}

	async #send(
		path: string,
		headers: http.OutgoingHttpHeaders,
		body: Buffer,
		timeoutMs: number | undefined,
	): Promise<http.IncomingMessage> {
		const pathPrefix = this.#upstream.pathname.replace(/\/$/u, "");
		const transport = this.#upstream.protocol === "https:" ? https : http;
		const outgoing = transport.request({
			protocol: this.#upstream.protocol,
			hostname: this.#upstream.hostname,
			port: this.#upstream.port === "" ? undefined : this.#upstream.port,
			method: "POST",
			path: `${pathPrefix}${path}`,
			headers: { ...headers, "content-length": body.length },
			...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
		});
		// 常駐する中継は要求を重ねて受けるので、終わった接続を手放す。
		this.#sockets.add(outgoing);
		outgoing.once("close", () => this.#sockets.delete(outgoing));
		outgoing.once("timeout", () => {
			outgoing.destroy(new RelayFailure("Antigravity upstream timed out"));
		});
		const upstreamResponse = await new Promise<http.IncomingMessage>((resolve, reject) => {
			outgoing.once("response", resolve);
			outgoing.once("error", reject);
			outgoing.end(body);
		});
		this.#sockets.add(upstreamResponse);
		upstreamResponse.once("close", () => this.#sockets.delete(upstreamResponse));
		return upstreamResponse;
	}
}

function forwardedHeaders(
	request: http.IncomingMessage,
	passthrough: boolean,
): http.OutgoingHttpHeaders {
	const headers: http.OutgoingHttpHeaders = {};
	for (const name of FORWARDED_HEADERS) {
		const value = request.headers[name];
		if (value !== undefined) headers[name] = value;
	}
	// 起動時の応答は agy がそのまま読むので、agy が受け付ける圧縮を保つ。生成と使用枠の応答は中継が読むので圧縮させない。
	const acceptEncoding = request.headers["accept-encoding"];
	if (passthrough && acceptEncoding !== undefined) headers["accept-encoding"] = acceptEncoding;
	else headers["accept-encoding"] = "identity";
	return headers;
}

function parseJson(raw: Buffer): unknown {
	try {
		return JSON.parse(raw.toString("utf8"));
	} catch {
		return undefined;
	}
}

function toBuffer(chunk: unknown): Buffer {
	if (Buffer.isBuffer(chunk)) return chunk;
	if (typeof chunk === "string") return Buffer.from(chunk);
	if (chunk instanceof Uint8Array) return Buffer.from(chunk);
	throw new Error("Antigravity relay received a non-binary chunk");
}

async function readBody(request: http.IncomingMessage): Promise<Buffer> {
	const declared = Number(request.headers["content-length"] ?? "0");
	if (declared > MAX_REQUEST_BYTES)
		throw new RelayFailure("Antigravity CLI request body is too large");
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const rawChunk of request) {
		const chunk = toBuffer(rawChunk);
		size += chunk.length;
		if (size > MAX_REQUEST_BYTES)
			throw new RelayFailure("Antigravity CLI request body is too large");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

async function readLimited(response: http.IncomingMessage, limit: number): Promise<string> {
	let body = Buffer.alloc(0);
	for await (const rawChunk of response) {
		if (body.length < limit) body = Buffer.concat([body, toBuffer(rawChunk)]).subarray(0, limit);
	}
	return body.toString("utf8");
}

async function waitForDrain(response: http.ServerResponse): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const cleanup = () => {
			response.off("drain", onDrain);
			response.off("close", onClose);
		};
		const onDrain = () => {
			cleanup();
			resolve();
		};
		const onClose = () => {
			cleanup();
			reject(new Error("Antigravity CLI disconnected from the relay"));
		};
		response.once("drain", onDrain);
		response.once("close", onClose);
	});
}
