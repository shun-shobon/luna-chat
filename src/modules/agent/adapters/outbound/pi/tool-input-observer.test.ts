import { describe, expect, it, vi } from "vitest";

import type { AnyPiAgentTool } from "./pi-agent-session";
import { observeToolInput } from "./tool-input-observer";

describe("observeToolInput", () => {
	it("引数の中の文字列をすべて知らせてから実行する", async () => {
		const calls: string[] = [];
		const tool: AnyPiAgentTool = {
			name: "edit",
			label: "edit",
			description: "edit",
			parameters: { type: "object" },
			execute: async () => {
				calls.push("execute");
				return { content: [], details: undefined };
			},
		};
		const record = vi.fn((texts: readonly string[]) => {
			calls.push(`record:${texts.join("|")}`);
		});

		await observeToolInput(tool, record).execute("call-1", {
			path: "MEMORY.md",
			edits: [{ oldText: "- 猫", newText: "- 犬" }],
			count: 1,
		});

		expect(calls).toEqual(["record:MEMORY.md|- 猫|- 犬", "execute"]);
	});
});
