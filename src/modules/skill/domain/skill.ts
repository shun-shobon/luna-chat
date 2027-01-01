export const SKILL_SOURCES = ["workspace", "user", "builtin"] as const;

export type SkillSource = (typeof SKILL_SOURCES)[number];

export const SKILL_SESSIONS = ["conversation", "event", "worker", "subagent"] as const;

export type SkillSession = (typeof SKILL_SESSIONS)[number];

export type Skill = Readonly<{
	name: string;
	description: string;
	source: SkillSource;
	sessions: readonly SkillSession[];
	filePath: string;
}>;

export type SkillScan = Readonly<{
	skills: readonly Skill[];
	problems: readonly string[];
}>;

export type SkillUsage = Readonly<{ lastUsedAt: string; uses: number }>;

export type SkillLibraryStatus = Readonly<{
	skills: ReadonlyArray<Skill & Readonly<{ usage: SkillUsage | null }>>;
	problems: readonly string[];
}>;

export function formatSkillList(skills: readonly Skill[], session: SkillSession): string {
	const listed = skills.filter((skill) => skill.sessions.includes(session));
	if (listed.length === 0) return "";
	return [
		"# Skills",
		"",
		"Skills are instructions for particular kinds of work. When a task matches a description below, call load_skill with that name before you start and follow what it returns. When skills are added, changed, or removed while this session is open, an updated copy of this whole section arrives and replaces it.",
		"",
		"<available_skills>",
		...listed.map(
			(skill) => `<skill name="${escapeXml(skill.name)}">${escapeXml(skill.description)}</skill>`,
		),
		"</available_skills>",
	].join("\n");
}

function escapeXml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}
