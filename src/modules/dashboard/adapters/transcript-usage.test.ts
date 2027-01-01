import { describe, expect, it } from "vitest";

import { TranscriptUsage } from "./transcript-usage";

const COUNTS = { input: 2, output: 3, cacheRead: 5, cacheWrite: 7 };

describe("TranscriptUsage", () => {
	it("応答のモデル、なければ直前に選ばれたモデルと、開始時の種類ごとに数える", () => {
		const usage = new TranscriptUsage();

		readLines(usage, [
			sessionOpen({ kind: "worker", model: "a" }),
			assistant(),
			{ type: "model_change", model: { provider: "p", model: "b" } },
			assistant(),
			assistant({ provider: "p", model: "a" }),
		]);

		expect(usage.groups()).toEqual([
			{ model: "p/a", kind: "worker", input: 4, output: 6, cacheRead: 10, cacheWrite: 14 },
			{ model: "p/b", kind: "worker", ...COUNTS },
		]);
	});

	it("再開した後の応答は、再開時に渡されたモデルで数える", () => {
		const usage = new TranscriptUsage();

		readLines(usage, [
			sessionOpen({ kind: "worker", model: "a" }),
			assistant(),
			{ ...sessionOpen({ kind: "worker", model: "b" }), type: "session_restore" },
			assistant(),
		]);

		expect(usage.groups()).toEqual([
			{ model: "p/a", kind: "worker", ...COUNTS },
			{ model: "p/b", kind: "worker", ...COUNTS },
		]);
	});

	it("圧縮の要約に使った分を、要約したモデルで数える", () => {
		const usage = new TranscriptUsage();

		readLines(usage, [
			sessionOpen({ kind: "worker", model: "a" }),
			{ type: "compaction", model: { provider: "p", model: "b" }, usage: COUNTS },
		]);

		expect(usage.groups()).toEqual([{ model: "p/b", kind: "worker", ...COUNTS }]);
	});

	it("開始の記録がなければモデルと種類を null にする", () => {
		const usage = new TranscriptUsage();

		readLines(usage, [assistant()]);

		expect(usage.groups()).toEqual([{ model: null, kind: null, ...COUNTS }]);
	});

	it("応答にモデル名だけがあれば提供元を付けずに使う", () => {
		const usage = new TranscriptUsage();

		readLines(usage, [sessionOpen({ kind: "event", model: "a" }), assistant({ model: "solo" })]);

		expect(usage.groups()).toEqual([{ model: "solo", kind: "event", ...COUNTS }]);
	});

	it.each([
		["user の発言", { type: "message", message: { role: "user", usage: COUNTS } }],
		["message 以外の行", { type: "other", message: { role: "assistant", usage: COUNTS } }],
		["負数", assistantWithUsage({ ...COUNTS, input: -1 })],
		["数値でない値", assistantWithUsage({ ...COUNTS, input: "2" })],
		["null", assistantWithUsage({ ...COUNTS, input: null })],
		["項目の欠け", assistantWithUsage({ input: 2, output: 3, cacheRead: 5 })],
		["プロバイダーの生の使用量", assistantWithUsage({ input_tokens: 99 })],
	])("%s は数えない", (_label, entry) => {
		const usage = new TranscriptUsage();

		readLines(usage, [entry]);

		expect(usage.groups()).toEqual([]);
	});

	it("壊れたJSONと非有限値の行を飛ばし、後続の行は数える", () => {
		const usage = new TranscriptUsage();
		const infinite = JSON.stringify(assistant()).replace('"input":2', '"input":1e999');

		usage.readLine('{"type":"message"');
		usage.readLine(infinite);
		usage.readLine(JSON.stringify(assistant()));

		expect(usage.groups()).toEqual([{ model: null, kind: null, ...COUNTS }]);
	});

	it("複製に足した分は元の集計に影響しない", () => {
		const original = new TranscriptUsage();
		readLines(original, [sessionOpen({ kind: "conversation", model: "a" }), assistant()]);

		const copy = original.clone();
		readLines(copy, [assistant()]);

		expect(original.groups()).toEqual([{ model: "p/a", kind: "conversation", ...COUNTS }]);
		expect(copy.groups()).toEqual([
			{ model: "p/a", kind: "conversation", input: 4, output: 6, cacheRead: 10, cacheWrite: 14 },
		]);
	});
});

function readLines(usage: TranscriptUsage, entries: readonly unknown[]): void {
	for (const entry of entries) {
		usage.readLine(JSON.stringify(entry));
	}
}

function sessionOpen(input: { kind: string; model: string }) {
	return { type: "session_open", kind: input.kind, model: { provider: "p", model: input.model } };
}

function assistant(model: { provider?: string; model?: string } = {}) {
	return {
		type: "message",
		message: { role: "assistant", content: "private", usage: COUNTS, ...model },
	};
}

function assistantWithUsage(usage: unknown) {
	return { type: "message", message: { role: "assistant", usage } };
}
