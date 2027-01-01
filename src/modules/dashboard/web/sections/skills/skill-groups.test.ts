import { describe, expect, it } from "vitest";

import type { Skill } from "../../api/snapshot-types";
import { groupSkills } from "./skill-groups";

describe("groupSkills", () => {
	it("置き場所ごとに分け、回数の多い順、同じなら名前順に並べ、空の置き場所を省く", () => {
		const groups = groupSkills([
			skill("cron", "builtin", null),
			skill("beta", "workspace", null),
			skill("alpha", "workspace", null),
			skill("popular", "workspace", 12),
		]);

		expect(
			groups.map((group) => [group.label, group.skills.map((candidate) => candidate.name)]),
		).toEqual([
			["ワークスペース", ["popular", "alpha", "beta"]],
			["組み込み", ["cron"]],
		]);
	});
});

function skill(name: string, source: Skill["source"], uses: number | null): Skill {
	return {
		name,
		source,
		sessions: ["conversation", "event", "worker", "subagent"],
		description: name,
		filePath: `/skills/${name}/SKILL.md`,
		usage: uses == null ? null : { uses, lastUsedAt: "2026-12-31T00:00:00.000Z" },
	};
}
