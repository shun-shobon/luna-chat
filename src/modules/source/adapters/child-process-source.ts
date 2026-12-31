import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

import type { SourceExit } from "../domain/source";
import type { SourceOutput, SourceProcess, SourceProcessPort } from "../ports/source-process-port";
import { LineSplitter } from "./line-splitter";

// 長さの上限は docs/sources.md で定めたもの。
const MAX_LINE_LENGTH = 32_000;
const RETAINED_STDERR_LENGTH = 2_000;

type SourceChild = ChildProcessByStdio<null, Readable, Readable>;

export class ChildProcessSource implements SourceProcessPort {
	constructor(
		private readonly input: Readonly<{
			cwd: string;
			environment: Readonly<Record<string, string | undefined>>;
			killGraceMs: number;
		}>,
	) {}

	start(command: string, output: SourceOutput): SourceProcess {
		let child: SourceChild;
		try {
			// detachedで独立したプロセスグループにし、shが起動した子孫プロセスもまとめて止められるようにする。
			child = spawn("/bin/sh", ["-c", command], {
				cwd: this.input.cwd,
				detached: true,
				env: this.input.environment,
				stdio: ["ignore", "pipe", "pipe"],
			});
		} catch (error: unknown) {
			return {
				pid: null,
				exited: Promise.resolve({ failure: startFailure(error), stderr: "" }),
				stop: () => undefined,
			};
		}
		const exited = collect(child, output);
		return {
			pid: child.pid ?? null,
			exited,
			stop: () => this.#stop(child, exited),
		};
	}

	#stop(child: SourceChild, exited: Promise<SourceExit>): void {
		signalProcessGroup(child, "SIGTERM");
		const killTimer = setTimeout(() => {
			signalProcessGroup(child, "SIGKILL");
			// グループ外へ逃げた子孫がパイプを握り続けるとcloseが来ないため、読み取り側を閉じて決着させる。
			child.stdout.destroy();
			child.stderr.destroy();
		}, this.input.killGraceMs);
		void exited.then(() => clearTimeout(killTimer));
	}
}

async function collect(child: SourceChild, output: SourceOutput): Promise<SourceExit> {
	return await new Promise((resolve) => {
		let stderr = "";
		const lines = new LineSplitter({
			maxLength: MAX_LINE_LENGTH,
			onLine: (line) => output.onLine(line),
			onOversizedLine: () => output.onOversizedLine(),
		});
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => lines.write(chunk));
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk: string) => {
			stderr = (stderr + chunk).slice(-RETAINED_STDERR_LENGTH);
		});
		child.on("error", (error) => {
			if (child.pid === undefined) resolve({ failure: startFailure(error), stderr });
		});
		child.once("close", (exitCode, signal) => {
			lines.end();
			resolve({ failure: exitFailure(exitCode, signal), stderr });
		});
	});
}

function startFailure(error: unknown): string {
	return `could not start: ${error instanceof Error ? error.message : String(error)}`;
}

function exitFailure(exitCode: number | null, signal: NodeJS.Signals | null): string | null {
	if (signal != null) return `terminated by ${signal}`;
	return exitCode === 0 ? null : `exited with code ${String(exitCode)}`;
}

function signalProcessGroup(child: SourceChild, signal: NodeJS.Signals): void {
	if (child.pid === undefined) return;
	try {
		process.kill(-child.pid, signal);
	} catch {
		// 既に終了したグループへの送信はESRCHになるが、結果はcloseで確定するため無視する。
	}
}
