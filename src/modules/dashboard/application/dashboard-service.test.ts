import { describe, expect, it } from "vitest";

import type { DiscordConversationName } from "../../discord/domain/conversation-name";
import type { DashboardSourcePort } from "../ports/dashboard-source-port";
import { DashboardService } from "./dashboard-service";

describe("DashboardService", () => {
	it("各モジュールの現在の状態を取得時刻と起動時刻付きでまとめる", () => {
		const service = new DashboardService({
			now: () => new Date("2026-10-20T01:00:00.000Z"),
			sources: SOURCES,
			startedAt: new Date("2026-10-20T00:00:00.000Z"),
		});

		expect(service.snapshot()).toEqual({
			activity: [],
			agent: { auth: "ready", lastFailure: null, sessions: [], usage: [] },
			automation: {
				heartbeat: { enabled: true, nextFireAt: null },
				memoryMaintenance: { cron: "0 4 * * *", enabled: true, nextFireAt: null },
				schedule: [],
			},
			conversationNames: {},
			conversations: [],
			events: [],
			generatedAt: "2026-10-20T01:00:00.000Z",
			homeAssistant: HOME_ASSISTANT_STATUS,
			skills: { skills: [], problems: ["壊れたskill"] },
			startedAt: "2026-10-20T00:00:00.000Z",
			tasks: { running: 0, tasks: [] },
			workspace: {
				disk: { totalBytes: 100, freeBytes: 40 },
				trash: [{ date: "2026-11-14", deleteOn: "2026-11-28", entries: ["old"] }],
			},
		});
	});

	it("開いている会話・タスクの依頼元・出来事に現れる会話の名前を、分かるものだけまとめる", () => {
		const names: Readonly<Record<string, DiscordConversationName>> = {
			"discord:open": { kind: "dm", userName: "しゅん" },
			"discord:task": { kind: "guild_channel", guildName: "Luna Lab", channelName: "general" },
			"discord:closed": { kind: "guild_channel", guildName: "Luna Lab", channelName: "雑談" },
			"discord:unrelated": { kind: "dm", userName: "だれか" },
		};
		const service = new DashboardService({
			now: () => new Date("2026-10-20T01:00:00.000Z"),
			sources: {
				...SOURCES,
				activity: () => [
					logRecord({ conversationSession: "discord:closed" }),
					logRecord({ conversationSession: "http:webhook" }),
					logRecord({}),
				],
				conversationName: (sessionKey) => names[sessionKey] ?? null,
				conversations: () => [CONVERSATION],
				tasks: () => ({ running: 0, tasks: [TASK] }),
			},
			startedAt: new Date("2026-10-20T00:00:00.000Z"),
		});

		expect(service.snapshot().conversationNames).toEqual({
			"discord:open": names["discord:open"],
			"discord:task": names["discord:task"],
			"discord:closed": names["discord:closed"],
		});
	});
});

const HOME_ASSISTANT_STATUS = {
	connection: {
		phase: "connected",
		phaseSince: "2026-10-20T00:00:01.000Z",
		nextRetryAt: null,
		lastError: null,
	},
	watchConfig: { status: "missing" },
	triggered: { count: 0, lastAt: null },
} as const satisfies ReturnType<DashboardSourcePort["homeAssistant"]>;

const SOURCES: DashboardSourcePort = {
	activity: () => [],
	agent: () => ({ auth: "ready", lastFailure: null, sessions: [], usage: [] }),
	automation: () => ({
		heartbeat: { enabled: true, nextFireAt: null },
		memoryMaintenance: { cron: "0 4 * * *", enabled: true, nextFireAt: null },
		schedule: [],
	}),
	conversationName: () => null,
	conversations: () => [],
	events: () => [],
	homeAssistant: () => HOME_ASSISTANT_STATUS,
	skills: () => ({ skills: [], problems: ["壊れたskill"] }),
	tasks: () => ({ running: 0, tasks: [] }),
	workspace: () => ({
		disk: { totalBytes: 100, freeBytes: 40 },
		trash: [{ date: "2026-11-14", deleteOn: "2026-11-28", entries: ["old"] }],
	}),
};

const CONVERSATION: ReturnType<DashboardSourcePort["conversations"]>[number] = {
	context: null,
	idleDeadlineAt: null,
	key: "discord:open",
	modelSettings: null,
	phase: "idle",
	phaseSince: "2026-10-20T00:00:00.000Z",
	purpose: null,
	queuedEvents: 0,
	retries: 0,
	sessionId: null,
	source: "discord/main",
};

const TASK_ORIGIN = {
	kind: "conversation",
	session: { key: "discord:task", source: "discord/main", context: null },
} as const;

const TASK: ReturnType<DashboardSourcePort["tasks"]>["tasks"][number] = {
	version: 3,
	id: "t1",
	title: "調査",
	instructions: "調べて",
	worker: { name: "standard", provider: "p", model: "m", thinking: "low" },
	origin: TASK_ORIGIN,
	replyTo: TASK_ORIGIN,
	private: false,
	status: "queued",
	attempts: 0,
	createdAt: "2026-10-20T00:00:00.000Z",
	updatedAt: "2026-10-20T00:00:00.000Z",
	reports: [],
	messages: [],
	outcome: null,
	sessionId: null,
};

function logRecord(
	context: Readonly<{ conversationSession?: string }>,
): ReturnType<DashboardSourcePort["activity"]>[number] {
	return {
		seq: 1,
		timestamp: "2026-10-20T00:00:00.000Z",
		level: "info",
		event: "conversation.run_started",
		context,
		details: null,
		payload: null,
	};
}
