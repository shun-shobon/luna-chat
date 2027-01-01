import { describe, expect, it } from "vitest";

import type { Skill } from "../../api/snapshot-types";
import { sessionLimitLabel } from "./session-limit-label";

describe("sessionLimitLabel", () => {
	it.each<[Skill["sessions"], string | null]>([
		[["conversation", "event", "worker", "subagent"], null],
		[["worker"], "一覧は作業エージェントのみ"],
		[["event", "conversation"], "一覧は会話・イベント実行のみ"],
	])("%j は %s と示す", (sessions, expected) => {
		expect(sessionLimitLabel(sessions)).toBe(expected);
	});
});
