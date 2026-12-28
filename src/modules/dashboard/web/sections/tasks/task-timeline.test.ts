import { describe, expect, it } from "vitest";

import type { Task } from "../../api/snapshot-types";
import { cancelReason, taskTimeline } from "./task-timeline";

describe("taskTimeline", () => {
	it("指示・報告・追加指示を古い順の1本の流れに並べる", () => {
		const entries = taskTimeline(
			task({
				createdAt: "2026-12-01T00:00:00.000Z",
				reports: [report(1, "2026-12-01T00:10:00.000Z"), report(2, "2026-12-01T00:30:00.000Z")],
				messages: [
					message("m1", "2026-12-01T00:05:00.000Z"),
					message("m2", "2026-12-01T00:20:00.000Z"),
				],
			}),
		);

		expect(entries.map(({ type, at }) => [type, at.slice(14, 16)])).toEqual([
			["instructions", "00"],
			["message", "05"],
			["report", "10"],
			["message", "20"],
			["report", "30"],
		]);
	});

	it("UTCとの差の表記が違っても、実際の時刻の順に並べる", () => {
		const entries = taskTimeline(
			task({
				createdAt: "2026-12-01T09:00:00.000+09:00",
				reports: [report(1, "2026-12-01T00:10:00.000Z")],
			}),
		);

		expect(entries.map(({ type }) => type)).toEqual(["instructions", "report"]);
	});
});

describe("cancelReason", () => {
	it("取り消したタスクの理由だけを返す", () => {
		expect(cancelReason(task({ status: "cancelled", outcome: "不要になった" }))).toBe(
			"不要になった",
		);
		expect(cancelReason(task({ status: "failed", outcome: "試行回数を超えた" }))).toBeNull();
	});
});

function task(overrides: Partial<Task>): Task {
	return {
		id: "t1",
		title: "調査",
		instructions: "調べて",
		worker: { name: "standard" },
		origin: { kind: "event", eventType: "system.heartbeat.fired.v1" },
		private: false,
		status: "running",
		attempts: 1,
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
		reports: [],
		messages: [],
		outcome: null,
		...overrides,
	};
}

function report(seq: number, reportedAt: string): Task["reports"][number] {
	return { seq, kind: "progress", summary: "進んだ", artifacts: [], reportedAt, deliveredAt: null };
}

function message(id: string, receivedAt: string): Task["messages"][number] {
	return { id, text: "これも", receivedAt, deliveredAt: null };
}
