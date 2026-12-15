import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

import { z } from "zod";

import { SYNTHETIC_TEXT } from "./cloud-code";

// agy acp の stdout は改行区切りの JSON-RPC 2.0。Luna が使う範囲だけを見る。
const idSchema = z.union([z.number(), z.string()]);
const rpcErrorSchema = z.object({ code: z.number(), message: z.string() });
const incomingSchema = z.union([
	z.object({
		jsonrpc: z.literal("2.0"),
		id: idSchema,
		method: z.string(),
		params: z.unknown().optional(),
	}),
	z.object({ jsonrpc: z.literal("2.0"), id: idSchema, error: rpcErrorSchema }),
	z.object({ jsonrpc: z.literal("2.0"), id: idSchema, result: z.unknown() }),
	z.object({ jsonrpc: z.literal("2.0"), method: z.string(), params: z.unknown().optional() }),
]);

const sessionUpdateSchema = z.object({
	sessionId: z.string(),
	update: z.looseObject({
		sessionUpdate: z.string(),
		content: z.looseObject({ type: z.string(), text: z.string().optional() }).optional(),
	}),
});

// 固定の応答の本文と、状態の通知だけを想定する。それ以外は agy がモデルの生の応答やツールを扱った印として止める。
const HARMLESS_UPDATES = new Set([
	"available_commands_update",
	"config_option_update",
	"current_mode_update",
	"session_info_update",
	"usage_update",
	"user_message_chunk",
]);

export class AcpError extends Error {
	override name = "AcpError";
	constructor(
		readonly method: string,
		readonly code: number,
		message: string,
	) {
		super(`Antigravity ACP ${method} failed (${code}): ${message}`);
	}
}

type Pending = { method: string; resolve(value: unknown): void; reject(error: Error): void };

export class AcpConnection {
	readonly #child: ChildProcessWithoutNullStreams;
	readonly #pending = new Map<number, Pending>();
	readonly #onViolation: (error: Error) => void;
	#nextId = 1;
	#closed: Error | undefined;
	// 固定の応答の本文は、beginSession で登録した使用中のセッションごとに組み立てる。常駐する agy では、
	// 別のセッションの通知が混ざっても照合が崩れない。登録だけを持つので、常駐が長くなっても増えない。
	readonly #agentText = new Map<string, string>();

	constructor(child: ChildProcessWithoutNullStreams, onViolation: (error: Error) => void) {
		this.#child = child;
		this.#onViolation = onViolation;
		const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
		lines.on("line", (line) => {
			this.#receive(line);
		});
	}

	request(method: string, params: unknown): Promise<unknown> {
		if (this.#closed) return Promise.reject(this.#closed);
		const id = this.#nextId++;
		return new Promise((resolve, reject) => {
			this.#pending.set(id, { method, resolve, reject });
			this.#write({ jsonrpc: "2.0", id, method, params });
		});
	}

	beginSession(sessionId: string): void {
		this.#agentText.set(sessionId, "");
	}

	forgetSession(sessionId: string): void {
		this.#agentText.delete(sessionId);
	}

	// プロセスの終了や失敗で、待っている要求をすべて終わらせる。
	close(error: Error): void {
		if (this.#closed) return;
		this.#closed = error;
		for (const pending of this.#pending.values()) pending.reject(error);
		this.#pending.clear();
	}

	#write(message: unknown): void {
		if (!this.#child.stdin.writable) return;
		this.#child.stdin.write(`${JSON.stringify(message)}\n`);
	}

	#violation(message: string): void {
		this.#onViolation(new Error(`Antigravity CLI ${message}; luna stopped it`));
	}

	#receive(line: string): void {
		if (line.trim() === "") return;
		let raw: unknown;
		try {
			raw = JSON.parse(line);
		} catch {
			this.#violation("wrote a non-JSON line to the ACP stream");
			return;
		}
		const parsed = incomingSchema.safeParse(raw);
		if (!parsed.success) {
			this.#violation("sent an unexpected ACP message");
			return;
		}
		const message = parsed.data;
		if ("method" in message && "id" in message) {
			this.#refuseAgentRequest(message.id, message.method);
			return;
		}
		if ("method" in message) {
			if (message.method === "session/update") this.#checkUpdate(message.params);
			return;
		}
		if (typeof message.id !== "number") return;
		const pending = this.#pending.get(message.id);
		if (pending === undefined) return;
		this.#pending.delete(message.id);
		if ("error" in message)
			pending.reject(new AcpError(pending.method, message.error.code, message.error.message));
		else pending.resolve(message.result);
	}

	// ファイル・端末・権限などの要求には一切応じない。agy がそれを求めたこと自体を異常とする。
	#refuseAgentRequest(id: number | string, method: string): void {
		if (method === "session/request_permission") {
			this.#write({ jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } });
		} else {
			this.#write({
				jsonrpc: "2.0",
				id,
				error: { code: -32601, message: `Method not found: ${method}` },
			});
		}
		this.#violation(`requested ${method}`);
	}

	#checkUpdate(params: unknown): void {
		const parsed = sessionUpdateSchema.safeParse(params);
		if (!parsed.success) {
			this.#violation("sent an unexpected session update");
			return;
		}
		const { sessionId, update } = parsed.data;
		if (HARMLESS_UPDATES.has(update.sessionUpdate)) return;
		if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
			// 登録していない（未知・閉じた後の）セッションの本文も照合は省かない。溜めずに1通ずつ照らし合わせ、分割された続きは違反として止める。
			const chunk = update.content.text ?? "";
			const previous = this.#agentText.get(sessionId);
			const text = previous === undefined ? chunk : previous + chunk;
			if (previous !== undefined) this.#agentText.set(sessionId, text);
			if (SYNTHETIC_TEXT.startsWith(text.trimEnd())) return;
			this.#violation("showed a model reply that did not come from the relay");
			return;
		}
		this.#violation(`sent a ${update.sessionUpdate} update`);
	}
}
