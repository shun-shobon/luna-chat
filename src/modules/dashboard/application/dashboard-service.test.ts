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
			agent: { auth: "ready", lastFailure: null, sessions: [], subagents: [], usage: [] },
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
			sources: { loadedAt: null, error: null, sources: [] },
			triggers: { loadedAt: null, error: null, triggers: [] },
			workers: { running: 0, workers: [] },
			workspace: {
				disk: { totalBytes: 100, freeBytes: 40 },
				trash: [{ date: "2026-11-14", deleteOn: "2026-11-28", entries: ["old"] }],
			},
		});
	});

	it("開いている会話・作業エージェントを開始した会話とメッセージの相手・出来事に現れる会話の名前を、分かるものだけまとめる", () => {
		const names: Readonly<Record<string, DiscordConversationName>> = {
			"discord:open": { kind: "dm", userName: "しゅん" },
			"discord:starter": { kind: "dm", userName: "はじめた人" },
			"discord:peer": { kind: "guild_channel", guildName: "Luna Lab", channelName: "general" },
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
				workers: () => ({ running: 0, workers: [WORKER] }),
			},
			startedAt: new Date("2026-10-20T00:00:00.000Z"),
		});

		expect(service.snapshot().conversationNames).toEqual({
			"discord:open": names["discord:open"],
			"discord:starter": names["discord:starter"],
			"discord:peer": names["discord:peer"],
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
} as const satisfies ReturnType<DashboardSourcePort["homeAssistant"]>;

const SOURCES: DashboardSourcePort = {
	activity: () => [],
	agent: () => ({ auth: "ready", lastFailure: null, sessions: [], subagents: [], usage: [] }),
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
	eventSources: () => ({ loadedAt: null, error: null, sources: [] }),
	triggers: () => ({ loadedAt: null, error: null, triggers: [] }),
	workers: () => ({ running: 0, workers: [] }),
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

const WORKER: ReturnType<DashboardSourcePort["workers"]>["workers"][number] = {
	version: 1,
	id: "w1",
	title: "調査",
	instructions: "調べて",
	worker: { name: "standard", provider: "p", model: "m", thinking: "low" },
	startedBy: { label: "discord:starter", address: { kind: "dm_user", userId: "1" } },
	running: true,
	interruptions: 0,
	createdAt: "2026-10-20T00:00:00.000Z",
	updatedAt: "2026-10-20T00:00:00.000Z",
	messages: [
		{
			id: "m1",
			from: { label: "worker:w1", address: { kind: "worker", workerId: "w1" } },
			to: { label: "discord:peer", address: { kind: "channel", channelId: "2" } },
			text: "見つけた",
			sentAt: "2026-10-20T00:00:00.000Z",
			deliveredAt: "2026-10-20T00:00:00.000Z",
		},
	],
	lastStop: null,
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
