import type { Skill } from "../../api/snapshot-types";

export type SkillGroup = Readonly<{ label: string; skills: readonly Skill[] }>;

const SOURCE_LABELS = [
	["workspace", "ワークスペース"],
	["user", "ユーザー共通（~/.agents/skills）"],
	["builtin", "組み込み"],
] as const satisfies ReadonlyArray<readonly [Skill["source"], string]>;

// 置き場所ごとに分け、よく読み込まれるものから並べる。skillのない置き場所は出さない。
export function groupSkills(skills: readonly Skill[]): SkillGroup[] {
	return SOURCE_LABELS.flatMap(([source, label]) => {
		const group = skills
			.filter((skill) => skill.source === source)
			.toSorted(
				(left, right) =>
					(right.usage?.uses ?? 0) - (left.usage?.uses ?? 0) || left.name.localeCompare(right.name),
			);
		return group.length === 0 ? [] : [{ label, skills: group }];
	});
}
