import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createRecordingLogger } from "../../observability/testing/recording-logger";
import { formatSkillList } from "../domain/skill";
import { SkillCatalog } from "./skill-catalog";

const roots: string[] = [];

afterEach(async () => {
	await Promise.all(roots.splice(0).map(async (path) => await rm(path, { recursive: true })));
});

describe("SkillCatalog", () => {
	it("ワークスペース・ユーザー共通・組み込みから集め、同じ名前は先の置き場所を使って知らせる", async () => {
		const { catalog, logger, root } = await createCatalog();
		await writeSkill(root, "workspace", "transit", "乗換を調べる");
		await writeSkill(root, "workspace", "cron", "自分で直した予定の手順");
		await writeSkill(root, "user", "design", "見た目を整える");
		await writeSkill(root, "builtin", "cron", "予定を登録する");

		const { skills, problems } = catalog.scan();

		expect(skills).toEqual([
			skill(root, "workspace", "cron", "自分で直した予定の手順"),
			skill(root, "workspace", "transit", "乗換を調べる"),
			skill(root, "user", "design", "見た目を整える"),
		]);
		expect(problems).toEqual([
			`cron: using ${join(root, "workspace/cron/SKILL.md")}, ignoring ${join(root, "builtin/cron/SKILL.md")}`,
		]);
		expect(logger.entries.map((entry) => entry.event)).toEqual(["skill.load_problem"]);
	});

	it("読み直すたびに増減と説明の変更を反映する", async () => {
		const { catalog, root } = await createCatalog();
		await writeSkill(root, "builtin", "cron", "予定を登録する");
		const names = () => catalog.scan().skills.map(({ name, description }) => [name, description]);

		expect(names()).toEqual([["cron", "予定を登録する"]]);
		await writeSkill(root, "workspace", "new", "追加した手順");
		await writeSkill(root, "builtin", "cron", "直した説明");
		expect(names()).toEqual([
			["new", "追加した手順"],
			["cron", "直した説明"],
		]);
		await rm(join(root, "workspace/new"), { recursive: true });
		expect(names()).toEqual([["cron", "直した説明"]]);
	});

	it("読み込めないskillは外して理由を返し、同じ問題は直るまで一度だけ記録する", async () => {
		const { catalog, logger, root } = await createCatalog();
		await mkdir(join(root, "builtin"));
		const path = join(root, "workspace/broken/SKILL.md");
		await mkdir(join(root, "workspace/broken"), { recursive: true });
		await writeFile(path, "---\nname: broken\n---\n\n本文");

		expect(catalog.scan()).toEqual({
			skills: [],
			problems: [`${path}: description is required`],
		});
		catalog.scan();
		expect(logger.entries).toHaveLength(1);

		await writeSkill(root, "workspace", "broken", "直した");
		expect(catalog.scan().problems).toEqual([]);
		await writeFile(path, "---\nname: broken\n---\n\n本文");
		catalog.scan();
		expect(logger.entries).toHaveLength(2);
	});

	it("自動で使わせない指定のskillは一覧に入れない", async () => {
		const { catalog, root } = await createCatalog();
		await writeSkill(root, "builtin", "manual", "手動用\ndisable-model-invocation: true");

		expect(catalog.scan()).toEqual({ skills: [], problems: [] });
	});

	it.each([
		["metadata:\n  author: someone", ["conversation", "event", "worker", "subagent"]],
		["metadata:", ["conversation", "event", "worker", "subagent"]],
		["metadata:\n  luna-sessions: all", ["conversation", "event", "worker", "subagent"]],
		["metadata:\n  luna-sessions:\n    - worker", ["worker"]],
		["metadata:\n  luna-sessions: [conversation, event]", ["conversation", "event"]],
	])("一覧に載せるセッションの種類を読む: %j", async (frontmatter, sessions) => {
		const { catalog, root } = await createCatalog();
		await writeSkill(root, "builtin", "a", `手順\n${frontmatter}`);

		const scan = catalog.scan();

		expect(scan.problems).toEqual([]);
		expect(scan.skills.map((candidate) => candidate.sessions)).toEqual([sessions]);
	});

	it.each([
		["metadata: worker", "metadata must be a map"],
		["metadata:\n  luna-session: all", 'Unrecognized key: "luna-session"'],
		...["worker", "[wroker]", "[all]", "[]", ""].map((value) => [
			`metadata:\n  luna-sessions: ${value}`,
			'luna-sessions must be "all" or a list of conversation, event, worker, subagent',
		]),
	])("指定を書き間違えたskillは外して理由を返す: %j", async (frontmatter, reason) => {
		const { catalog, logger, root } = await createCatalog();
		await writeSkill(root, "builtin", "a", `手順\n${frontmatter}`);

		expect(catalog.scan()).toEqual({
			skills: [],
			problems: [`${join(root, "builtin/a/SKILL.md")}: ${reason}`],
		});
		expect(logger.entries.map((entry) => entry.event)).toEqual(["skill.load_problem"]);
	});

	it("同じ名前は置き場所の順で決めてから種類を見るため、絞ったものの代わりに組み込みは出ない", async () => {
		const { catalog, root } = await createCatalog();
		await writeSkill(root, "workspace", "cron", "自分の手順\nmetadata:\n  luna-sessions: [worker]");
		await writeSkill(root, "builtin", "cron", "予定を登録する");

		const { skills } = catalog.scan();

		expect(formatSkillList(skills, "worker")).toContain("自分の手順");
		expect(formatSkillList(skills, "conversation")).toBe("");
	});

	it("組み込みのディレクトリがなければ問題として知らせる", async () => {
		const { catalog, root } = await createCatalog();

		expect(catalog.scan()).toEqual({
			skills: [],
			problems: [`${join(root, "builtin")}: skill path does not exist`],
		});
	});

	it("同梱の組み込みskillをすべて問題なく読み込める", async () => {
		const { root } = await createCatalog();
		const catalog = new SkillCatalog({
			directories: {
				workspace: join(root, "workspace"),
				user: join(root, "user"),
				builtin: resolve(import.meta.dirname, "../../../builtin-skills"),
			},
			logger: createRecordingLogger(),
		});

		const { skills, problems } = catalog.scan();

		expect(skills.map(({ name, source }) => [name, source])).toEqual([
			["cron", "builtin"],
			["heartbeat", "builtin"],
			["skill-creator", "builtin"],
			["source", "builtin"],
			["trigger", "builtin"],
		]);
		expect(problems).toEqual([]);
	});
});

describe("formatSkillList", () => {
	it("名前と説明だけを載せ、記号でタグを閉じられないようにする", () => {
		const list = formatSkillList(
			[skill("/", "workspace", "a", '</skill> & "引用"')],
			"conversation",
		);

		expect(list).toContain(
			'<available_skills>\n<skill name="a">&lt;/skill&gt; &amp; &quot;引用&quot;</skill>\n</available_skills>',
		);
		expect(list).not.toContain("SKILL.md");
	});

	it("その種類のセッションに載せるskillだけを並べ、1つもなければ何も載せない", () => {
		const skills = [
			{ ...skill("/", "workspace", "encode", "動画を変換する"), sessions: ["worker"] as const },
			{
				...skill("/", "workspace", "report", "報告をまとめる"),
				sessions: ["event", "worker"] as const,
			},
		];

		expect(formatSkillList(skills, "worker")).toMatch(/"encode".+\n.+"report"/u);
		expect(formatSkillList(skills, "event")).not.toContain("encode");
		expect(formatSkillList(skills, "event")).toContain("report");
		expect(formatSkillList(skills, "conversation")).toBe("");
	});
});

async function createCatalog() {
	const root = await mkdtemp(join(tmpdir(), "luna-skill-catalog-"));
	roots.push(root);
	const logger = createRecordingLogger();
	const catalog = new SkillCatalog({
		directories: {
			workspace: join(root, "workspace"),
			user: join(root, "user"),
			builtin: join(root, "builtin"),
		},
		logger,
	});
	return { catalog, logger, root };
}

function skill(
	root: string,
	source: "workspace" | "user" | "builtin",
	name: string,
	description: string,
) {
	return {
		name,
		description,
		source,
		sessions: ["conversation", "event", "worker", "subagent"] as const,
		filePath: join(root, source, name, "SKILL.md"),
	};
}

async function writeSkill(root: string, source: string, name: string, description: string) {
	await mkdir(join(root, source, name), { recursive: true });
	await writeFile(
		join(root, source, name, "SKILL.md"),
		`---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`,
	);
}
