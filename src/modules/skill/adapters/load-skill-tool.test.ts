import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createRecordingLogger } from "../../observability/testing/recording-logger";
import { createLoadSkillTool } from "./load-skill-tool";
import { SkillCatalog } from "./skill-catalog";
import { SkillLibrary } from "./skill-library";
import { SkillUsageStore } from "./skill-usage-store";

const NOW = new Date("2026-12-31T00:00:00.000Z");
const roots: string[] = [];

afterEach(async () => {
	await Promise.all(roots.splice(0).map(async (path) => await rm(path, { recursive: true })));
});

describe("load_skill", () => {
	it("frontmatterを除いた本文と場所を返し、読み込みを知らせる", async () => {
		const { catalog, root } = await setup();
		const onLoaded = vi.fn();
		const tool = createLoadSkillTool({ catalog, onLoaded });

		const result = await tool.execute({ name: "transit" }, new AbortController().signal);

		const directory = join(root, "workspace/transit");
		expect(result).toEqual({
			text: `<skill name="transit" location="${directory}/SKILL.md">\nPaths in this skill are relative to ${directory}.\n\n# 乗換\n\nscripts/route.py を使う。\n</skill>`,
			images: [],
			isError: false,
		});
		expect(onLoaded.mock.calls).toEqual([["transit"]]);
	});

	it("知らない名前は読み込めなかった理由を添えて失敗し、数えない", async () => {
		const { catalog, root } = await setup();
		await mkdir(join(root, "workspace/broken"));
		await writeFile(join(root, "workspace/broken/SKILL.md"), "---\nname: broken\n---\n");
		const onLoaded = vi.fn();
		const tool = createLoadSkillTool({ catalog, onLoaded });

		await expect(tool.execute({ name: "broken" }, new AbortController().signal)).rejects.toThrow(
			/^Unknown skill: broken\n\nProblems found:\n.+broken\/SKILL\.md: description is required$/u,
		);
		await expect(tool.execute({}, new AbortController().signal)).rejects.toThrow("name");
		expect(onLoaded).not.toHaveBeenCalled();
	});
});

describe("SkillLibrary", () => {
	it("使えるskillに読み込みの記録を合わせ、記録のないものは null にする", async () => {
		const { library, usage } = await setup();
		await usage.record("transit", NOW);
		await usage.record("archived", NOW);

		expect(library.status()).toMatchObject({
			skills: [
				{ name: "transit", usage: { uses: 1, lastUsedAt: NOW.toISOString() } },
				{ name: "cron", usage: null },
			],
			problems: [],
		});
	});

	it("使用記録が壊れていても一覧を返し、記録の失敗はログに残して上書きしない", async () => {
		const { library, logger, usagePath } = await setup();
		await writeFile(usagePath, "{");
		const failed = Promise.withResolvers<void>();
		vi.spyOn(logger, "error").mockImplementation((event) => {
			if (event === "skill.usage_write_failed") failed.resolve();
		});

		library.recordLoaded("cron");
		await failed.promise;

		const status = library.status();
		expect(status.skills.map((skill) => skill.usage)).toEqual([null, null]);
		expect(status.problems).toEqual([expect.stringMatching(/^usage record is unreadable: /u)]);
		expect(await readFile(usagePath, "utf8")).toBe("{");
	});
});

async function setup() {
	const root = await mkdtemp(join(tmpdir(), "luna-load-skill-"));
	roots.push(root);
	await mkdir(join(root, "workspace/transit"), { recursive: true });
	await writeFile(
		join(root, "workspace/transit/SKILL.md"),
		"---\nname: transit\ndescription: 乗換を調べる\n---\n\n# 乗換\n\nscripts/route.py を使う。\n",
	);
	await mkdir(join(root, "builtin/cron"), { recursive: true });
	await writeFile(
		join(root, "builtin/cron/SKILL.md"),
		"---\nname: cron\ndescription: 予定を登録する\n---\n",
	);
	const logger = createRecordingLogger();
	const catalog = new SkillCatalog({
		directories: {
			workspace: join(root, "workspace"),
			user: join(root, "user"),
			builtin: join(root, "builtin"),
		},
		logger,
	});
	const usagePath = join(root, "skill-usage.json");
	const usage = new SkillUsageStore(usagePath);
	const library = new SkillLibrary({ catalog, logger, now: () => NOW, usage });
	return { catalog, library, logger, root, usage, usagePath };
}
