// 同じ名前のskillがあれば、workspace、user、builtin の順で先にあるものを使う。
export const SKILL_SOURCES = ["workspace", "user", "builtin"] as const;

export type SkillSource = (typeof SKILL_SOURCES)[number];

export type Skill = Readonly<{
	name: string;
	description: string;
	source: SkillSource;
	// SKILL.md の絶対パス。
	filePath: string;
}>;

export type SkillScan = Readonly<{
	skills: readonly Skill[];
	// 読み込めなかったskillや、同じ名前で使われなかったskillの説明。
	problems: readonly string[];
}>;

export type SkillUsage = Readonly<{ lastUsedAt: string; uses: number }>;

export type SkillLibraryStatus = Readonly<{
	skills: ReadonlyArray<Skill & Readonly<{ usage: SkillUsage | null }>>;
	problems: readonly string[];
}>;

// システムプロンプトへ載せる一覧。skillがなければ空文字列を返す。
export function formatSkillList(skills: readonly Skill[]): string {
	if (skills.length === 0) return "";
	return [
		"# Skills",
		"",
		"Skills are instructions for particular kinds of work. When a task matches a description below, call load_skill with that name before you start and follow what it returns. When skills are added, changed, or removed while this session is open, an updated copy of this whole section arrives and replaces it.",
		"",
		"<available_skills>",
		...skills.map(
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
