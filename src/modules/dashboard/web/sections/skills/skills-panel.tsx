import type { Skill, SkillLibrary } from "../../api/snapshot-types";
import { Card, CardList, CardTop, MonoLine } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { Panel } from "../../components/panel";
import { CodeBlock } from "../../components/text-block";
import { Elapsed } from "../../components/time-text";
import { sessionLimitLabel } from "./session-limit-label";
import { groupSkills } from "./skill-groups";

function SkillUsageText({ usage }: Readonly<{ usage: Skill["usage"] }>) {
	if (usage == null) {
		return "記録なし";
	}

	return (
		<>
			{`${usage.uses.toLocaleString("ja-JP")}回`}・<Elapsed since={usage.lastUsedAt} suffix="前" />
		</>
	);
}

function SkillRow({ skill }: Readonly<{ skill: Skill }>) {
	const sessionLimit = sessionLimitLabel(skill.sessions);

	return (
		<details className="skill">
			<summary className="schedule-row">
				<b>{skill.name}</b>
				<span className="sublabel">
					{sessionLimit == null ? null : `${sessionLimit}・`}
					<SkillUsageText usage={skill.usage} />
				</span>
				<span className="skill-description">{skill.description}</span>
			</summary>
			<div className="details-body">
				<MonoLine>{skill.filePath}</MonoLine>
			</div>
		</details>
	);
}

export function SkillsPanel({ library }: Readonly<{ library: SkillLibrary }>) {
	const { skills, problems } = library;

	return (
		<Panel title="スキル" count={`${String(skills.length)}件`} wide>
			<CardList>
				{problems.length === 0 ? null : (
					<Card>
						<CardTop title={`読み込みの問題（${String(problems.length)}件）`} />
						<CodeBlock text={problems.join("\n")} />
					</Card>
				)}
				{skills.length === 0 ? <EmptyState message="使えるスキルはありません" /> : null}
				{groupSkills(skills).map((group) => (
					<Card key={group.label}>
						<CardTop title={`${group.label}（${String(group.skills.length)}件）`} />
						<CardList>
							{group.skills.map((skill) => (
								<SkillRow key={skill.name} skill={skill} />
							))}
						</CardList>
					</Card>
				))}
			</CardList>
		</Panel>
	);
}
