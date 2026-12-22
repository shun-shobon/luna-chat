import { describe, expect, it, vi } from "vitest";

import * as piTranscriptModule from "../modules/agent/adapters/outbound/pi/pi-transcript";
import * as toolSetModule from "../modules/tool/application/tool-set";
import { DEFAULT_WORKSPACE_CONFIG } from "../modules/workspace/domain/workspace-config";
import type { WorkspaceConfig } from "../modules/workspace/domain/workspace-config";
import { waitFor } from "../shared/testing/wait-for";
import { createApplicationHarness } from "./composition-root-testing";

const CONFIG: WorkspaceConfig = {
	...DEFAULT_WORKSPACE_CONFIG,
	heartbeat: { ...DEFAULT_WORKSPACE_CONFIG.heartbeat, enabled: false },
};

// templates/cron.toml の予約と、日次整理の予約。
const INITIAL_CRONS = ["0 15 * * 0", "0 4 * * *"];

describe("application startup", () => {
	it("実行元の区分ごとのツール集合を組み立て、startupからgraceful shutdownまで接続する", async () => {
		const harness = await createApplicationHarness(CONFIG);
		const { client, createCommand, destroy, login } = harness.discord;
		const createToolSet = vi.spyOn(toolSetModule, "createToolSet");
		const listenerCount = () =>
			client.eventNames().reduce((count, name) => count + client.listenerCount(name), 0);
		const initialListeners = listenerCount();

		const application = await harness.start();

		expect(login).toHaveBeenCalledWith("discord-token");
		expect(listenerCount() - initialListeners).toBe(7);
		expect(createCommand).toHaveBeenCalledOnce();
		expect(harness.recurringCrons).toEqual(INITIAL_CRONS);
		const toolNames = createToolSet.mock.results.map((result) =>
			result.type === "return" ? result.value.definitions.map((definition) => definition.name) : [],
		);
		const shared = [
			"read_message_history",
			"list_channels",
			"list_guild_emojis",
			"open_conversation",
			"task_create",
			"task_message",
			"task_cancel",
			"task_list",
			"task_show",
			"wait",
		];
		const discordWrite = [
			"send_message",
			"reply_message",
			"edit_message",
			"delete_message",
			"add_reaction",
			"remove_reaction",
		];
		expect(toolNames).toEqual([
			[...shared, ...discordWrite],
			[...shared, "http_respond"],
			[...shared, "assist_respond"],
			shared,
			["read_message_history", "list_channels", "list_guild_emojis", "task_report", "wait"],
		]);

		await application.shutdown();

		expect(listenerCount()).toBe(initialListeners);
		expect(destroy).toHaveBeenCalledOnce();
	});

	it("startup中のabortでDiscord接続を閉じる", async () => {
		const harness = await createApplicationHarness(CONFIG);
		const { destroy, login } = harness.discord;
		const loggingIn = Promise.withResolvers<undefined>();
		const connection = Promise.withResolvers<string>();
		login.mockImplementationOnce(async () => {
			loggingIn.resolve(undefined);
			return await connection.promise;
		});
		destroy.mockImplementationOnce(async () => {
			connection.reject(new Error("Discord login aborted"));
		});
		const controller = new AbortController();
		const starting = harness.start(controller.signal);
		await loggingIn.promise;

		controller.abort();

		await expect(starting).rejects.toThrow("Discord login aborted");
		expect(destroy).toHaveBeenCalled();
	});

	it.each([
		{ enabled: true, expectedCalls: 1 },
		{ enabled: false, expectedCalls: 0 },
	])(
		"transcriptCleanupEnabled=$enabled のとき起動時の記録の削除を$expectedCalls回行う",
		async ({ enabled, expectedCalls }) => {
			const harness = await createApplicationHarness({
				...CONFIG,
				agent: { ...CONFIG.agent, transcriptCleanupEnabled: enabled },
			});
			const pruneTranscripts = vi
				.spyOn(piTranscriptModule, "pruneTranscripts")
				.mockResolvedValue(0);

			const application = await harness.start();
			await application.shutdown();

			expect(pruneTranscripts).toHaveBeenCalledTimes(expectedCalls);
		},
	);

	it("起動後にconfig.tomlが変わると読み直し、日次整理を新しいcronで予約し直す", async () => {
		const harness = await createApplicationHarness(CONFIG);
		const application = await harness.start();

		await harness.writeConfig({
			...CONFIG,
			memory: { ...CONFIG.memory, maintenanceCron: "0 5 * * *" },
		});
		harness.notifyConfigChanged();

		await waitFor(() => expect(harness.recurringCrons).toEqual([...INITIAL_CRONS, "0 5 * * *"]));
		await application.shutdown();
	});

	it("カタログにないモデルが設定されていたら起動しない", async () => {
		const harness = await createApplicationHarness({
			...CONFIG,
			models: {
				...CONFIG.models,
				worker: {
					default: "standard",
					choices: {
						standard: {
							provider: "openai-codex",
							model: "no-such-model",
							thinking: "medium",
							description: "x",
						},
					},
				},
			},
		});

		await expect(harness.start()).rejects.toThrow(
			"models.worker.choices.standard: unknown model openai-codex/no-such-model",
		);
		expect(harness.discord.login).not.toHaveBeenCalled();
	});
});
