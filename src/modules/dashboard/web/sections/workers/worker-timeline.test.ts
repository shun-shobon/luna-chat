import { describe, expect, it } from "vitest";

import type { Worker } from "../../api/snapshot-types";
import { workerTimeline } from "./worker-timeline";

describe("workerTimeline", () => {
	it("依頼・受け取ったもの・送ったもの・停止を古い順の1本の流れに並べる", () => {
		const entries = workerTimeline(
			worker({
				messages: [
					message("m1", "discord:a", "2026-12-01T00:05:00.000Z"),
					message("m2", "worker:w1", "2026-12-01T00:10:00.000Z"),
					message("m3", "discord:a", "2026-12-01T00:20:00.000Z"),
				],
				lastStop: {
					at: "2026-12-01T00:15:00.000Z",
					reason: "finished",
					detail: null,
					lastText: "終わった",
					by: null,
				},
			}),
		);

		expect(entries.map(({ type, at }) => [type, at.slice(14, 16)])).toEqual([
			["instructions", "00"],
			["received", "05"],
			["sent", "10"],
			["stop", "15"],
			["received", "20"],
		]);
	});

	it("UTCとの差の表記が違っても、実際の時刻の順に並べる", () => {
		const entries = workerTimeline(
			worker({
				createdAt: "2026-12-01T09:00:00.000+09:00",
				messages: [message("m1", "worker:w1", "2026-12-01T00:10:00.000Z")],
			}),
		);

		expect(entries.map(({ type }) => type)).toEqual(["instructions", "sent"]);
	});
});

function worker(overrides: Partial<Worker>): Worker {
	return {
		id: "w1",
		title: "調査",
		instructions: "調べて",
		worker: { name: "standard" },
		startedBy: { label: "system.heartbeat.fired.v1" },
		running: true,
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
		messages: [],
		lastStop: null,
		...overrides,
	};
}

function message(id: string, from: string, sentAt: string): Worker["messages"][number] {
	return {
		id,
		from: { label: from },
		to: { label: from === "worker:w1" ? "discord:a" : "worker:w1" },
		text: "これも",
		sentAt,
		deliveredAt: null,
	};
}
