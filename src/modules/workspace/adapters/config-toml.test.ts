import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_WORKSPACE_CONFIG } from "../domain/workspace-config";
import {
	createWorkspaceConfigFile,
	parseWorkspaceConfig,
	readWorkspaceConfig,
	serializeWorkspaceConfig,
} from "./config-toml";

const temporaryDirectories: string[] = [];
const MEMORY_CONFIG_SOURCE = `[memory]
enabled = true
maintenance_cron = "0 4 * * *"
`;

afterEach(async () => {
	await Promise.all(
		temporaryDirectories.splice(0).map(async (path) => {
			await rm(path, { force: true, recursive: true });
		}),
	);
});

describe("workspace config TOML", () => {
	it("memory設定を必須とし、他sectionのデフォルト値を補う", () => {
		expect(parseWorkspaceConfig(MEMORY_CONFIG_SOURCE)).toEqual(DEFAULT_WORKSPACE_CONFIG);
	});

	it("指定値だけを上書きし、未指定フィールドにはデフォルト値を補う", () => {
		expect(
			parseWorkspaceConfig(`${MEMORY_CONFIG_SOURCE}
[discord]
allowed_channel_ids = ["123", "456"]
allow_dm = false

[heartbeat]
min_interval_ms = 1000
max_interval_ms = 2000
`),
		).toEqual({
			...DEFAULT_WORKSPACE_CONFIG,
			discord: {
				...DEFAULT_WORKSPACE_CONFIG.discord,
				allowDm: false,
				allowedChannelIds: ["123", "456"],
			},
			heartbeat: {
				...DEFAULT_WORKSPACE_CONFIG.heartbeat,
				maxIntervalMs: 2_000,
				minIntervalMs: 1_000,
			},
		});
	});

	it("transcript_cleanup_enabled = false で記録の削除を止める", () => {
		expect(
			parseWorkspaceConfig(`${MEMORY_CONFIG_SOURCE}
[agent]
transcript_cleanup_enabled = false
`).agent,
		).toEqual({ ...DEFAULT_WORKSPACE_CONFIG.agent, transcriptCleanupEnabled: false });
	});

	it("modelsは provider/model を分けて読み、省略した項目だけデフォルト値を補う", () => {
		expect(
			parseWorkspaceConfig(`${MEMORY_CONFIG_SOURCE}
[agent]
request_timeout_ms = 60000

[models.conversation]
model = "anthropic/claude-opus-5/2026"
thinking = "high"

[models.event]
thinking = "xhigh"
`),
		).toEqual({
			...DEFAULT_WORKSPACE_CONFIG,
			agent: { ...DEFAULT_WORKSPACE_CONFIG.agent, requestTimeoutMs: 60_000 },
			models: {
				...DEFAULT_WORKSPACE_CONFIG.models,
				conversation: { provider: "anthropic", model: "claude-opus-5/2026", thinking: "high" },
				event: { ...DEFAULT_WORKSPACE_CONFIG.models.event, thinking: "xhigh" },
			},
		});
	});

	it("models.subagentは種類ごとに読み、書かなかった種類はデフォルト値を補う", () => {
		const { subagent } = parseWorkspaceConfig(`
[memory]
enabled = true
maintenance_cron = "0 4 * * *"

[models.subagent.explore]
model = "openai-codex/gpt-6.2-sol"
thinking = "medium"
`).models;

		expect(subagent).toEqual({
			explore: { provider: "openai-codex", model: "gpt-6.2-sol", thinking: "medium" },
			general: DEFAULT_WORKSPACE_CONFIG.models.subagent.general,
		});
	});

	it("models.workerは名前付きの選択肢と既定の名前を読む", () => {
		expect(
			parseWorkspaceConfig(`${MEMORY_CONFIG_SOURCE}
[models.worker]
default = "standard"

[models.worker.choices.standard]
model = "openai-codex/gpt-6.2-sol"
thinking = "medium"
description = "ふだんの調査・制作"

[models.worker.choices.deep]
model = "claude-code/claude-opus-5-5"
thinking = "high"
description = "難しい実装や長い推論"
`).models.worker,
		).toEqual({
			default: "standard",
			choices: {
				standard: {
					provider: "openai-codex",
					model: "gpt-6.2-sol",
					thinking: "medium",
					description: "ふだんの調査・制作",
				},
				deep: {
					provider: "claude-code",
					model: "claude-opus-5-5",
					thinking: "high",
					description: "難しい実装や長い推論",
				},
			},
		});
	});

	it("voiceは書いたときだけ読み、省略できる項目にデフォルト値を補う", () => {
		expect(
			parseWorkspaceConfig(`${MEMORY_CONFIG_SOURCE}
[voice]
stt_url = "http://127.0.0.1:8093/"
tts_url = "http://127.0.0.1:8090/"
tts_voice = "luna"
`),
		).toEqual({
			...DEFAULT_WORKSPACE_CONFIG,
			voice: {
				sttUrl: new URL("http://127.0.0.1:8093/"),
				silenceMs: 300,
				turnWaitMs: 500,
				unfinishedTurnWaitMs: 1500,
				interruptModel: { provider: "openai", model: "gpt-6-luna" },
				tts: {
					url: new URL("http://127.0.0.1:8090/"),
					voice: "luna",
					speed: 1,
					tags: false,
				},
			},
		});
	});

	it.each([
		["unknown top-level key", "unexpected = true"],
		["voice without stt url", '[voice]\ntts_url = "http://127.0.0.1:8090/"\ntts_voice = "luna"'],
		[
			"non-http stt url",
			'[voice]\nstt_url = "ftp://127.0.0.1/"\ntts_url = "http://127.0.0.1:8090/"\ntts_voice = "luna"',
		],
		[
			"non-http tts url",
			'[voice]\nstt_url = "http://127.0.0.1:8093/"\ntts_url = "ftp://127.0.0.1/"\ntts_voice = "luna"',
		],
		[
			"voice without a tts voice",
			'[voice]\nstt_url = "http://127.0.0.1:8093/"\ntts_url = "http://127.0.0.1:8090/"',
		],
		[
			"removed tts emoji key",
			'[voice]\nstt_url = "http://127.0.0.1:8093/"\ntts_url = "http://127.0.0.1:8090/"\ntts_voice = "luna"\ntts_emoji = true',
		],
		[
			"removed tts engine key",
			'[voice]\nstt_url = "http://127.0.0.1:8093/"\ntts_url = "http://127.0.0.1:8090/"\ntts_voice = "luna"\ntts_engine = "speech-cpp"',
		],
		[
			"interrupt model without provider",
			'[voice]\nstt_url = "http://127.0.0.1:8093/"\ntts_url = "http://127.0.0.1:8090/"\ntts_voice = "luna"\ninterrupt_model = "gpt-6-luna"',
		],
		[
			"zero turn wait",
			'[voice]\nstt_url = "http://127.0.0.1:8093/"\ntts_url = "http://127.0.0.1:8090/"\ntts_voice = "luna"\nturn_wait_ms = 0',
		],
		[
			"tts speed out of range",
			'[voice]\nstt_url = "http://127.0.0.1:8093/"\ntts_url = "http://127.0.0.1:8090/"\ntts_voice = "luna"\ntts_speed = 3',
		],
		["unknown nested key", "[discord]\nunexpected = true"],
		["non-snowflake channel id", '[discord]\nallowed_channel_ids = ["channel"]'],
		["heartbeat interval inversion", "[heartbeat]\nmin_interval_ms = 2000\nmax_interval_ms = 1000"],
		["removed Codex agent key", "[agent]\nrpc_timeout_ms = 1000"],
		["removed thread retention key", "[agent]\nthread_retention_ms = 1000"],
		["model without provider", '[models.event]\nmodel = "gpt-6.1-sol"'],
		["model with whitespace", '[models.event]\nmodel = "openai-codex/gpt 6"'],
		["unknown thinking level", '[models.event]\nthinking = "max"'],
		["unknown model role", '[models.summary]\nmodel = "openai-codex/gpt-6.1-sol"'],
		["unknown model key", '[models.event]\neffort = "high"'],
		[
			"worker default outside the choices",
			'[models.worker]\ndefault = "deep"\n[models.worker.choices.standard]\nmodel = "openai-codex/gpt-6.2-sol"\nthinking = "medium"\ndescription = "x"',
		],
		["unknown subagent kind", '[models.subagent.review]\nmodel = "openai-codex/gpt-6.2-sol"'],
		["worker without choices", '[models.worker]\ndefault = "standard"\n[models.worker.choices]'],
		[
			"worker choice without description",
			'[models.worker]\ndefault = "standard"\n[models.worker.choices.standard]\nmodel = "openai-codex/gpt-6.2-sol"\nthinking = "medium"',
		],
		[
			"worker choice without model",
			'[models.worker]\ndefault = "standard"\n[models.worker.choices.standard]\nthinking = "medium"\ndescription = "x"',
		],
		[
			"worker name that is not an identifier",
			'[models.worker]\ndefault = "Deep Worker"\n[models.worker.choices."Deep Worker"]\nmodel = "openai-codex/gpt-6.2-sol"\nthinking = "medium"\ndescription = "x"',
		],
		[
			"single worker model",
			'[models.worker]\nmodel = "openai-codex/gpt-6.2-sol"\nthinking = "high"',
		],
		["negative history limit", "[discord]\ninitial_history_limit = -1"],
		["zero duration", "[discord]\ndebounce_ms = 0"],
		["removed task concurrency", "[tasks]\nmax_concurrent = 2"],
		["unsafe integer", "[agent]\ntranscript_retention_ms = 9007199254740992"],
		["timer duration above Node.js limit", "[discord]\nsession_idle_ms = 2147483648"],
		["request timeout above Node.js limit", "[agent]\nrequest_timeout_ms = 2147483648"],
		["zero transcript cleanup interval", "[agent]\ntranscript_cleanup_interval_ms = 0"],
		["non-boolean transcript cleanup flag", '[agent]\ntranscript_cleanup_enabled = "false"'],
		["invalid memory cron", '[memory]\nenabled = true\nmaintenance_cron = "0 0 4 * * *"'],
	])("%s を拒否する", (_title, source) => {
		expect(() =>
			parseWorkspaceConfig(
				source.includes("[memory]") ? source : `${MEMORY_CONFIG_SOURCE}${source}`,
			),
		).toThrow("config.toml is invalid");
	});

	it("memory sectionがなければ拒否する", () => {
		expect(() => parseWorkspaceConfig("")).toThrow("config.toml is invalid");
	});

	it("全設定を TOML に直列化して往復できる", () => {
		const source = serializeWorkspaceConfig(DEFAULT_WORKSPACE_CONFIG);

		expect(source).toContain("allowed_channel_ids = []");
		expect(source).toContain("transcript_cleanup_enabled = true");
		expect(source).toContain("transcript_retention_ms = 604800000");
		expect(source).toContain('maintenance_cron = "0 4 * * *"');
		expect(parseWorkspaceConfig(source)).toEqual(DEFAULT_WORKSPACE_CONFIG);
	});

	it("voiceを含む設定も TOML に直列化して往復できる", () => {
		const config = {
			...DEFAULT_WORKSPACE_CONFIG,
			voice: {
				sttUrl: new URL("http://stt.example:8093/"),
				silenceMs: 250,
				turnWaitMs: 700,
				unfinishedTurnWaitMs: 2000,
				interruptModel: { provider: "typesafe", model: "jev" },
				tts: {
					url: new URL("http://tts.example:8090/"),
					voice: "luna",
					speed: 1.25,
					tags: true,
				},
			},
		} as const;

		expect(parseWorkspaceConfig(serializeWorkspaceConfig(config))).toEqual(config);
	});

	it("設定ファイルを排他的に作成し、既存ファイルを上書きしない", async () => {
		const directory = await createTemporaryDirectory();
		const configPath = resolve(directory, "config.toml");

		await createWorkspaceConfigFile(configPath);
		await expect(readWorkspaceConfig(configPath)).resolves.toEqual(DEFAULT_WORKSPACE_CONFIG);
		await expect(createWorkspaceConfigFile(configPath)).rejects.toMatchObject({ code: "EEXIST" });
		await expect(readFile(configPath, "utf8")).resolves.toBe(
			serializeWorkspaceConfig(DEFAULT_WORKSPACE_CONFIG),
		);
	});
});

async function createTemporaryDirectory(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "luna-workspace-config-"));
	temporaryDirectories.push(directory);
	return directory;
}
