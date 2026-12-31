import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import type { TriggerEventType } from "../domain/trigger-event";
import { parseTriggers, TriggerDefinitionFile } from "./trigger-definition-file";

const EVENT_TYPES: readonly TriggerEventType[] = [
	{ type: "chat.message.v1", fields: ["content", "author_id"], hasReceiver: true },
	{ type: "home.changed.v1", fields: ["entity_id", "new_state"], hasReceiver: false },
];

describe("parseTriggers", () => {
	it("条件の4つの書き方と省略時の値を読む", () => {
		const [trigger] = parseTriggers(
			`[[triggers]]
id = "a"
on = "home.changed.v1"
where = { entity_id = { matches = "climate.*" }, new_state = ["heat", "cool"] }
unless = { entity_id = "climate.guest", new_state = { contains = ["off"] } }
to = { kind = "new" }
memo = "確認する"
`,
			EVENT_TYPES,
		);

		expect(trigger).toMatchObject({
			where: {
				entity_id: { kind: "matches", values: ["climate.*"] },
				new_state: { kind: "equals", values: ["heat", "cool"] },
			},
			unless: {
				entity_id: { kind: "equals", values: ["climate.guest"] },
				new_state: { kind: "contains", values: ["off"] },
			},
			to: { kind: "new" },
			cooldownSeconds: 30,
			once: false,
			expiresAt: null,
			onExpire: null,
			definition: { id: "a", unless: { new_state: { contains: ["off"] } } },
		});
	});

	it("会話が受け付けるイベントなら届け先を省ける", () => {
		const [trigger] = parseTriggers(message(""), EVENT_TYPES);

		expect(trigger?.to).toBeUndefined();
	});

	it.each([
		["TOMLとして読めない", "[[triggers]", "invalid TOML"],
		["知らない項目", message("max_fires = 3"), "max_fires"],
		["知らないイベント", message("").replace("chat.message.v1", "chat.x"), "unknown event type"],
		["知らない条件の項目", message("").replace("content", "body"), "unknown field body"],
		["unlessの知らない項目", message('unless = { x = "1" }'), "unknown field x"],
		["空の条件", message("").replace('content = "hi"', ""), "at least one condition"],
		["空のmemo", message("").replace("話す", " "), "must not be blank"],
		["期限のないonce", message("once = true"), "expires_at"],
		[
			"届け先のないon_expire",
			message('expires_at = "2027-01-01T00:00:00Z"\non_expire = "x"'),
			"is required for on_expire",
		],
		["期限のないon_expire", home('to = { kind = "new" }\non_expire = "x"'), "expires_at"],
		["オフセットのない期限", message('expires_at = "2027-01-01T00:00:00"'), "expires_at"],
		["届け先が要るイベントでの省略", home(""), "is required for home.changed.v1"],
		["重複したid", `${message("")}${message("")}`, "duplicate id: a"],
	])("%s内容を、理由を添えて拒否する", (_label, source, reason) => {
		expect(() => parseTriggers(source, EVENT_TYPES)).toThrow(reason);
	});

	it("どのtriggerが不正かをidで示す", () => {
		expect(() => parseTriggers(message("once = 1"), EVENT_TYPES)).toThrow("invalid at a:");
	});
});

describe("TriggerDefinitionFile", () => {
	it("ファイルがなければ空とし、あれば読む", async () => {
		const directory = await mkdtemp(join(tmpdir(), "luna-triggers-"));
		onTestFinished(async () => await rm(directory, { recursive: true, force: true }));
		const path = join(directory, "triggers.toml");
		const file = new TriggerDefinitionFile(path, EVENT_TYPES);

		await expect(file.read()).resolves.toEqual([]);
		await writeFile(path, message(""));
		await expect(file.read()).resolves.toHaveLength(1);
	});
});

function message(extra: string): string {
	return `[[triggers]]
id = "a"
on = "chat.message.v1"
where = { content = "hi" }
memo = "話す"
${extra}
`;
}

function home(extra: string): string {
	return `[[triggers]]
id = "a"
on = "home.changed.v1"
where = { new_state = "home" }
memo = "話す"
${extra}
`;
}
