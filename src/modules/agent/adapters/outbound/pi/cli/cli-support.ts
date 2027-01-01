import type { ChildProcess } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { delimiter, join } from "node:path";

export async function findExecutable(
	name: string,
	path: string | undefined,
): Promise<string | undefined> {
	for (const directory of (path ?? "").split(delimiter)) {
		if (directory === "") continue;
		const candidate = join(directory, name);
		try {
			await access(candidate, fsConstants.X_OK);
			return candidate;
		} catch {
			// 次のディレクトリを探す。
		}
	}
	return undefined;
}

export function abortReason(signal: AbortSignal): Error {
	const reason: unknown = signal.reason;
	return reason instanceof Error ? reason : new Error("The request was aborted");
}

// detached で起動した子を、子孫を含むプロセスグループごと止める。すでに終わっていれば false を返す。
export function killProcessGroup(child: ChildProcess): boolean {
	if (child.exitCode != null || child.signalCode != null || child.pid === undefined) return false;
	try {
		process.kill(-child.pid, "SIGKILL");
	} catch {
		child.kill("SIGKILL");
	}
	return true;
}

export function toBuffer(chunk: unknown): Buffer {
	if (Buffer.isBuffer(chunk)) return chunk;
	if (typeof chunk === "string") return Buffer.from(chunk);
	if (chunk instanceof Uint8Array) return Buffer.from(chunk);
	throw new Error("The relay received a non-binary chunk");
}

export async function waitForDrain(response: ServerResponse): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const cleanup = () => {
			response.off("drain", onDrain);
			response.off("close", onClose);
			response.off("error", onError);
		};
		const onDrain = () => {
			cleanup();
			resolve();
		};
		const onClose = () => {
			cleanup();
			reject(new Error("The CLI disconnected from the relay"));
		};
		const onError = (error: Error) => {
			cleanup();
			reject(error);
		};
		response.once("drain", onDrain);
		response.once("close", onClose);
		response.once("error", onError);
	});
}
