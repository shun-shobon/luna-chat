import { describe, expect, it } from "vitest";

import type { Conversation, Snapshot } from "../../api/snapshot-types";
import { describeCurrentActivity } from "./headline-text";

describe("describeCurrentActivity", () => {
	it("何も動いていなければ待機中と書く", () => {
		expect(describeCurrentActivity(snapshot({}))).toBe("いま: 静かに待機しています。");
	});

	it("認証・会話・イベント・作業エージェントの状況をこの順につなぐ", () => {
		const text = describeCurrentActivity(
			snapshot({
				auth: "auth_required",
				conversations: [
					conversation({ key: "a", phase: "running", purpose: "conversation" }),
					conversation({ key: "b", phase: "running", purpose: "session_memory" }),
					conversation({ key: "c", phase: "collecting", purpose: null }),
					conversation({ key: "d", phase: "idle", purpose: null }),
					conversation({ key: "e", phase: "running", purpose: "memory_checkpoint" }),
				],
				events: [
					{
						eventId: "e1",
						eventSource: "system",
						eventType: "system.heartbeat.fired.v1",
						phase: "running",
						startedAt: "2026-12-01T00:00:00.000Z",
						subject: null,
						sessionId: null,
					},
				],
				runningWorkers: 2,
			}),
		);

		expect(text).toBe(
			"いま: ChatGPT 再ログインが必要のため、新しい思考を始められません、" +
				"1件の会話に応答中、2件の会話の記憶を保存中、1件の会話で入力を待ち合わせ中、" +
				"ハートビートを実行中、作業エージェント2件が動作中。",
		);
	});
});

type SnapshotInput = Readonly<{
	auth?: Snapshot["agent"]["auth"];
	conversations?: Conversation[];
	events?: Snapshot["events"];
	runningWorkers?: number;
}>;

function snapshot(input: SnapshotInput): Snapshot {
	return {
		startedAt: "2026-12-01T00:00:00.000Z",
		agent: { auth: input.auth ?? "ready", usage: [], subagents: [], lastFailure: null },
		conversationNames: {},
		conversations: input.conversations ?? [],
		events: input.events ?? [],
		workers: { running: input.runningWorkers ?? 0, workers: [] },
		automation: {
			heartbeat: { enabled: true, nextFireAt: null },
			memoryMaintenance: { cron: "0 4 * * *", enabled: true, nextFireAt: null },
			schedule: [],
		},
		sources: { error: null, sources: [] },
		triggers: { error: null, triggers: [] },
		homeAssistant: null,
		skills: { skills: [], problems: [] },
		workspace: { disk: { totalBytes: 100, freeBytes: 50 }, trash: [] },
		activity: [],
	};
}

function conversation(input: Pick<Conversation, "key" | "phase" | "purpose">): Conversation {
	return {
		...input,
		context: null,
		phaseSince: "2026-12-01T00:00:00.000Z",
		queuedEvents: 0,
		retries: 0,
		idleDeadlineAt: null,
		modelSettings: null,
		sessionId: null,
	};
}
