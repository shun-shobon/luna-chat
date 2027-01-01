import { describe, expect, it } from "vitest";

import { snapshotResponseSchema } from "./snapshot-response";

describe("snapshotResponseSchema", () => {
	it("ページが読まない項目を含むサーバーの応答を受け付け、読む項目だけを返す", () => {
		const result = snapshotResponseSchema.safeParse(SERVER_SNAPSHOT);

		expect(result.success).toBe(true);
		expect(result.data?.agent).toEqual({
			auth: "ready",
			usage: [],
			subagents: [],
			lastFailure: null,
		});
	});

	it("知らない状態を含む応答は受け付けない", () => {
		const conversation = { ...CONVERSATION, phase: "sleeping" };

		const result = snapshotResponseSchema.safeParse({
			...SERVER_SNAPSHOT,
			conversations: [conversation],
		});

		expect(result.success).toBe(false);
	});

	it("項目が欠けた応答は受け付けない", () => {
		const { workspace: _workspace, ...withoutWorkspace } = SERVER_SNAPSHOT;

		expect(snapshotResponseSchema.safeParse(withoutWorkspace).success).toBe(false);
	});
});

const CONVERSATION = {
	key: "discord:dm:1",
	context: { kind: "dm", channelId: "1", userId: "2" },
	phase: "running",
	phaseSince: "2026-12-01T00:00:00.000Z",
	purpose: "conversation",
	queuedEvents: 0,
	retries: 0,
	idleDeadlineAt: null,
	modelSettings: { provider: "p", model: "m", thinking: "low" },
	sessionId: "s1",
	source: "discord",
};

const SERVER_SNAPSHOT = {
	activity: [],
	agent: { auth: "ready", lastFailure: null, sessions: [], subagents: [], usage: [] },
	automation: {
		heartbeat: { enabled: true, nextFireAt: null },
		memoryMaintenance: { cron: "0 4 * * *", enabled: true, nextFireAt: null },
		schedule: [],
	},
	conversationNames: { "discord:dm:1": { kind: "dm", userName: "しゅん" } },
	conversations: [CONVERSATION],
	events: [],
	generatedAt: "2026-12-01T00:00:00.000Z",
	homeAssistant: null,
	skills: {
		skills: [
			{
				name: "cron",
				description: "予定を登録する",
				source: "builtin",
				sessions: ["conversation", "event"],
				filePath: "/app/builtin-skills/cron/SKILL.md",
				usage: null,
			},
		],
		problems: [],
	},
	startedAt: "2026-11-30T23:00:00.000Z",
	sources: { loadedAt: null, error: null, sources: [] },
	triggers: { loadedAt: null, error: null, triggers: [] },
	workers: { running: 0, workers: [] },
	workspace: { disk: { totalBytes: 100, freeBytes: 40 }, trash: [] },
};
