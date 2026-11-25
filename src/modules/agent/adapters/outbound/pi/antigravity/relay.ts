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
const GENERATION_METHOD = "streamGenerateContent";

// 上流へ渡す agy のヘッダー。値は転送するだけで、記録しない。
const FORWARDED_HEADERS = ["authorization", "content-type", "user-agent"] as const;
const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const MAX_STREAM_BYTES = 64 * 1024 * 1024;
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

export class AntigravityRelay {
	readonly #upstream: URL;
	readonly #prefix = `/agy/${randomBytes(32).toString("base64url")}`;
	readonly #server: http.Server;
	readonly #sockets = new Set<Destroyable>();
	readonly #active = new Set<Promise<void>>();
	readonly #timeoutMs: number | undefined;
	#handler: GenerationHandler | undefined;
	#generationStarted = false;
	#closed = false;
	#failure: Error | undefined;
	#onFailure: ((error: Error) => void) | undefined;
	#onActivity: (() => void) | undefined;
	#settle: { resolve(): void; reject(error: Error): void } | undefined;
	readonly generation: Promise<void>;
	duplicateGenerations = 0;
	checkpoints = 0;

	constructor(upstream: string, timeoutMs: number | undefined) {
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
		this.#timeoutMs = timeoutMs;
		this.generation = new Promise<void>((resolve, reject) => {
			this.#settle = { resolve, reject };
		});
		// 生成を待たない使い方（ログインの確認）で、未処理の拒否にしない。
		this.generation.catch(() => {});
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

	onActivity(listener: () => void): void {
		this.#onActivity = listener;
	}

	get failure(): Error | undefined {
		return this.#failure;
	}

	get generationStarted(): boolean {
		return this.#generationStarted;
	}

	expectGeneration(handler: GenerationHandler): void {
		this.#handler = handler;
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
		this.#settle?.reject(
			new RelayFailure("Antigravity relay closed before the generation finished"),
		);
	}

	#fail(error: Error): void {
		if (this.#failure !== undefined) return;
		this.#failure = error;
		this.#settle?.reject(error);
		this.#onFailure?.(error);
	}

	async #handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
		this.#sockets.add(request);
		this.#sockets.add(response);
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
			this.#onActivity?.();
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
		const upstreamResponse = await this.#send(
			`/v1internal:${method}`,
			forwardedHeaders(request, true),
			body,
		);
		const headers: http.OutgoingHttpHeaders = {};
		for (const [name, value] of Object.entries(upstreamResponse.headers)) {
			if (!STRIPPED_RESPONSE_HEADERS.has(name) && value !== undefined) headers[name] = value;
		}
		headers["connection"] = "close";
		response.writeHead(upstreamResponse.statusCode ?? 502, headers);
		for await (const chunk of upstreamResponse) {
			if (!response.write(toBuffer(chunk))) await waitForDrain(response);
		}
		response.end();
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
			this.checkpoints += 1;
			this.#respondSynthetic(response);
			return;
		}
		if (type.data.requestType !== "agent") {
			this.#respondSynthetic(response);
			this.#fail(
				new RelayFailure(
					`Antigravity CLI sent an unexpected generation type: ${type.data.requestType}`,
				),
			);
			return;
		}
		const parsed = cliGenerationRequestSchema.safeParse(raw);
		if (!parsed.success) {
			this.#respondSynthetic(response);
			this.#fail(
				new RelayFailure(
					`Antigravity CLI sent an unexpected generation request: ${parsed.error.message}`,
				),
			);
			return;
		}
		const cli = parsed.data;
		if (this.#generationStarted) {
			// 再試行や続きの要求は上流へ送らない。同じ生成を二度しない。
			this.duplicateGenerations += 1;
			this.#respondSynthetic(response);
			return;
		}
		this.#generationStarted = true;
		this.#respondSynthetic(response);
		const handler = this.#handler;
		if (handler === undefined) {
			this.#fail(
				new RelayFailure("Antigravity CLI started a generation that luna did not request"),
			);
			return;
		}
		if (cli.request.labels["cascade_id"] !== handler.sessionId) {
			this.#fail(new RelayFailure("Antigravity CLI generation request belongs to another session"));
			return;
		}
		if (cli.model !== handler.slug) {
			this.#fail(
				new RelayFailure(
					`Antigravity CLI requested model ${cli.model}, but luna selected ${handler.slug}`,
				),
			);
			return;
		}
		await this.#forwardGeneration(request, cli, handler);
	}

	async #forwardGeneration(
		request: http.IncomingMessage,
		cli: CliGenerationRequest,
		handler: GenerationHandler,
	): Promise<void> {
		const body = Buffer.from(handler.buildBody(cli));
		const upstreamResponse = await this.#send(
			`/v1internal:${GENERATION_METHOD}?alt=sse`,
			forwardedHeaders(request, false),
			body,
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
			this.#onActivity?.();
			pending += decoder.decode(chunk, { stream: true });
			consume(false);
		}
		if (!upstreamResponse.complete) {
			throw new RelayFailure("Antigravity upstream stream ended before it was complete");
		}
		pending += decoder.decode();
		consume(true);
		this.#settle?.resolve();
	}

	async #send(
		path: string,
		headers: http.OutgoingHttpHeaders,
		body: Buffer,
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
			...(this.#timeoutMs === undefined ? {} : { timeout: this.#timeoutMs }),
		});
		this.#sockets.add(outgoing);
		outgoing.once("timeout", () => {
			outgoing.destroy(new RelayFailure("Antigravity upstream timed out"));
		});
		const upstreamResponse = await new Promise<http.IncomingMessage>((resolve, reject) => {
			outgoing.once("response", resolve);
			outgoing.once("error", reject);
			outgoing.end(body);
		});
		this.#sockets.add(upstreamResponse);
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
	// 起動時の応答は agy がそのまま読むので、agy が受け付ける圧縮を保つ。生成の応答は中継が読むので圧縮させない。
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
