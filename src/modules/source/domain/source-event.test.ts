import { describe, expect, it } from "vitest";

import type { SourceDefinition } from "./source";
import { parseSourceLine } from "./source-event";

const DEFINITION: SourceDefinition = {
	id: "github",
	command: "x",
	intervalSeconds: 60,
	events: { notification: ["reason", "author"] },
};
const RECEIVED = { id: "id-1", at: new Date("2026-12-31T00:00:00.000Z") };

describe("parseSourceLine", () => {
	it("行をイベントにし、書かなかった項目と省略した値を補う", () => {
		expect(
			parse({ event: "notification", subject: "a/b#1", fields: { reason: "mention" } }),
		).toEqual({
			status: "valid",
			event: {
				event: {
					id: "id-1",
					type: "github.notification",
					source: "source/github",
					subject: "a/b#1",
					occurredAt: "2026-12-31T00:00:00.000Z",
					data: { fields: { reason: "mention", author: null }, detail: null },
				},
				fields: { reason: "mention", author: null },
			},
		});
	});

	it("detailと起きた時刻を渡す", () => {
		expect(
			parse({
				event: "notification",
				subject: "a",
				fields: {},
				detail: { url: "https://example.com", labels: ["x"] },
				occurred_at: "2026-12-30T09:00:00+09:00",
			}),
		).toMatchObject({
			event: {
				event: {
					occurredAt: "2026-12-30T09:00:00+09:00",
					data: { detail: { url: "https://example.com", labels: ["x"] } },
				},
			},
		});
	});

	it.each([
		["JSONでない", "started", "not JSON"],
		["知らないイベント", line({ event: "push" }), "unknown event push; use one of notification"],
		["Objectが持つ名前のイベント", line({ event: "toString" }), "unknown event toString"],
		["知らない項目", line({ fields: { state: "x" } }), "unknown field state"],
		["文字列でない項目の値", line({ fields: { reason: 1 } }), "fields.reason"],
		["空のsubject", line({ subject: " " }), "must not be blank"],
		["オフセットのない時刻", line({ occurred_at: "2026-12-30T09:00:00" }), "occurred_at"],
		["知らないキー", line({ title: "x" }), "title"],
	])("%s行を、理由を添えて拒否する", (_label, text, reason) => {
		expect(parseSourceLine(DEFINITION, text, RECEIVED)).toEqual({
			status: "invalid",
			reason: expect.stringContaining(reason),
		});
	});
});

function line(overrides: Readonly<Record<string, unknown>>): string {
	return JSON.stringify({ event: "notification", subject: "a", fields: {}, ...overrides });
}

function parse(value: Readonly<Record<string, unknown>>) {
	return parseSourceLine(DEFINITION, JSON.stringify(value), RECEIVED);
}
