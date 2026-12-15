import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import * as http from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

// テストごとに書き出さず、リンクで使い回す。macOS は新しく書いた実行ファイルの初回の起動に 150ms ほどかかる。
const FAKE_AGY = fileURLToPath(new URL("fake-agy.cjs", import.meta.url));

export type FakeAgy = Readonly<{
	root: string;
	record: string;
	dataDir: string;
	env: { PATH: string; FAKE_AGY_RECORD: string; FAKE_AGY_SCENARIO: string };
	readRecord(file: string): Promise<unknown[]>;
	setScenario(scenario: string[]): Promise<void>;
	releasePrompt(): Promise<void>;
	cleanup(): Promise<void>;
}>;

export async function createFakeAgy(scenario: string[] = []): Promise<FakeAgy> {
	const root = await realpath(await mkdtemp(join(tmpdir(), "luna-agy-test-")));
	const bin = join(root, "bin");
	const record = join(root, "record");
	await mkdir(bin);
	await mkdir(record);
	await symlink(FAKE_AGY, join(bin, "agy"));
	return {
		root,
		record,
		dataDir: join(root, "luna-home", "antigravity"),
		env: {
			PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}`,
			FAKE_AGY_RECORD: record,
			FAKE_AGY_SCENARIO: scenario.join(","),
		},
		readRecord: async (file) => {
			let text: string;
			try {
				text = await readFile(join(record, file), "utf8");
			} catch {
				return [];
			}
			return text
				.split("\n")
				.filter((line) => line !== "")
				.map((line): unknown => JSON.parse(line));
		},
		setScenario: async (next) => {
			await writeFile(join(record, "scenario"), next.join(","), "utf8");
		},
		releasePrompt: async () => {
			await writeFile(join(record, "release-prompt"), "", "utf8");
		},
		cleanup: async () => {
			await rm(root, { recursive: true, force: true });
		},
	};
}

export type UpstreamRequest = Readonly<{
	path: string;
	headers: http.IncomingHttpHeaders;
	body: string;
}>;

type UpstreamHandler = (request: UpstreamRequest, response: http.ServerResponse) => void;

export type FakeUpstream = Readonly<{
	url: string;
	requests: UpstreamRequest[];
	generations(): UpstreamRequest[];
	close(): Promise<void>;
}>;

// Cloud Code Assist の代わりのループバック HTTP。生成には generate の応答を、起動時の呼び出しには passthrough の応答を返す。
export async function createFakeUpstream(
	generate: UpstreamHandler,
	passthrough: UpstreamHandler = (_, response) => {
		response.writeHead(200, { "content-type": "application/json" }).end("{}");
	},
): Promise<FakeUpstream> {
	const requests: UpstreamRequest[] = [];
	const server = http.createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			const recorded = {
				path: request.url ?? "",
				headers: request.headers,
				body: Buffer.concat(chunks).toString("utf8"),
			};
			requests.push(recorded);
			if (recorded.path.startsWith("/v1internal:streamGenerateContent")) {
				generate(recorded, response);
				return;
			}
			passthrough(recorded, response);
		});
	});
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	if (address == null || typeof address === "string")
		throw new Error("fake upstream has no TCP address");
	return {
		url: `http://127.0.0.1:${address.port}`,
		requests,
		generations: () =>
			requests.filter((request) => request.path.startsWith("/v1internal:streamGenerateContent")),
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => {
				server.close(() => {
					resolve();
				});
			});
		},
	};
}

function sse(events: unknown[]): string {
	return events
		.map((event) => `data: ${JSON.stringify({ response: event, traceId: "t", metadata: {} })}\n`)
		.join("");
}

export function respondSse(response: http.ServerResponse, events: unknown[]): void {
	response.writeHead(200, { "content-type": "text/event-stream" }).end(sse(events));
}
