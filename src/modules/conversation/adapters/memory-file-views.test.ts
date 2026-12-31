import { appendFile, chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { MemoryFileViews } from "./memory-file-views";

const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(
		temporaryDirectories.splice(0).map(async (path) => {
			await rm(path, { force: true, recursive: true });
		}),
	);
});

const MEMORY = "- 猫が好き\n- 週末は山へ行く\n- 珈琲は浅煎り\n- 朝は弱い";
const files = { luna: "私はルナ", memory: MEMORY };

describe("MemoryFileViews", () => {
	it("覚えた版から変わった分を一度だけ返す", async () => {
		const { workspaceDir, views } = await setup({ "LUNA.md": "私はルナ", "MEMORY.md": MEMORY });
		views.track("session-1", files);
		expect(views.changesFor("session-1")).toEqual([]);

		await writeFile(join(workspaceDir, "MEMORY.md"), `${MEMORY}\n- 犬も好き`);

		expect(views.changesFor("session-1")).toEqual([
			{ file: "MEMORY.md", added: ["- 犬も好き"], removed: [] },
		]);
		expect(views.changesFor("session-1")).toEqual([]);
	});

	it("自分のツール呼び出しで書いた行は、そのセッションには戻さない", async () => {
		const { workspaceDir, views } = await setup({ "LUNA.md": "私はルナ", "MEMORY.md": MEMORY });
		views.track("writer", files);
		views.track("reader", files);

		views.recordToolInput("writer", ["cat >> MEMORY.md <<'EOF'\n- 犬も好き\nEOF"]);
		views.recordToolInput("unknown", ["- 犬も好き"]);
		await appendFile(join(workspaceDir, "MEMORY.md"), "\n- 犬も好き");

		expect(views.changesFor("writer")).toEqual([]);
		expect(views.changesFor("reader")).toEqual([
			{ file: "MEMORY.md", added: ["- 犬も好き"], removed: [] },
		]);
	});

	it("memory/ 以下の .md は開いた時の版からの変化を渡し、ほかのファイルは見ない", async () => {
		const { workspaceDir, views } = await setup({
			"LUNA.md": "私はルナ",
			"MEMORY.md": MEMORY,
			"memory/2026-12-13.md": "## 朝の会話\n- 起きた",
			"memory/topics/cats.md": "- 猫は三毛",
		});
		views.track("session-1", files);
		expect(views.changesFor("session-1")).toEqual([]);

		await appendFile(join(workspaceDir, "memory/2026-12-13.md"), "\n## 夜の会話\n- 寝る");
		await writeFile(join(workspaceDir, "memory/2026-12-14.md"), "## 深夜\n- まだ起きてる");
		await writeFile(join(workspaceDir, "memory/topics/cats.md"), "- 猫は黒");
		await writeFile(join(workspaceDir, "memory/heartbeat-state.json"), "{}");

		expect(views.changesFor("session-1")).toEqual([
			{ file: "memory/2026-12-13.md", added: ["## 夜の会話", "- 寝る"], removed: [] },
			{ file: "memory/2026-12-14.md", added: ["## 深夜", "- まだ起きてる"], removed: [] },
			{ file: "memory/topics/cats.md", content: "- 猫は黒" },
		]);
		await rm(join(workspaceDir, "memory/topics/cats.md"));
		expect(views.changesFor("session-1")).toEqual([
			{ file: "memory/topics/cats.md", content: null },
		]);
	});

	it("人のメモを、短ければ全文、長ければ文字数だけで、1度だけ渡す", async () => {
		const { views } = await setup({
			"LUNA.md": "私はルナ",
			"MEMORY.md": MEMORY,
			"users/1.md": "あ".repeat(3_000),
			"users/2.md": "あ".repeat(3_001),
		});
		views.track("session-1", files);

		expect(views.notesFor("session-1", ["1", "1", "2", "3"])).toEqual([
			{ userId: "1", file: "users/1.md", content: "あ".repeat(3_000) },
			{ userId: "2", file: "users/2.md", characters: 3_001 },
		]);
		expect(views.notesFor("session-1", ["1", "2", "3"])).toEqual([]);
		expect(views.changesFor("session-1")).toEqual([]);
		expect(views.notesFor("unknown", ["1"])).toEqual([]);
	});

	it("全文を渡したメモの変化だけを、ほかの記憶と同じく渡す", async () => {
		const { workspaceDir, views } = await setup({
			"LUNA.md": "私はルナ",
			"MEMORY.md": MEMORY,
			"users/1.md": "- 猫が好き",
			"users/2.md": "あ".repeat(3_001),
			"users/3.md": "- 鳥が好き",
		});
		views.track("session-1", files);
		views.notesFor("session-1", ["1", "2"]);

		await appendFile(join(workspaceDir, "users/1.md"), "\n- 犬も好き");
		await appendFile(join(workspaceDir, "users/2.md"), "\n- 魚も好き");
		await appendFile(join(workspaceDir, "users/3.md"), "\n- 虫も好き");
		expect(views.changesFor("session-1")).toEqual([
			{ file: "users/1.md", added: ["- 犬も好き"], removed: [] },
		]);

		views.recordToolInput("session-1", ["- 自分で書いた"]);
		await appendFile(join(workspaceDir, "users/1.md"), "\n- 自分で書いた");
		expect(views.changesFor("session-1")).toEqual([]);
		await rm(join(workspaceDir, "users/1.md"));
		expect(views.changesFor("session-1")).toEqual([{ file: "users/1.md", content: null }]);
		expect(views.changesFor("session-1")).toEqual([]);
	});

	it("消えたファイルは null にし、忘れたセッションや知らないセッションには何も返さない", async () => {
		const { workspaceDir, views } = await setup({ "MEMORY.md": MEMORY });
		views.track("session-1", files);

		expect(views.changesFor("session-1")).toEqual([{ file: "LUNA.md", content: null }]);
		views.forget("session-1");
		await writeFile(join(workspaceDir, "MEMORY.md"), "別物");
		expect(views.changesFor("session-1")).toEqual([]);
		expect(views.changesFor("unknown")).toEqual([]);
	});

	it.skipIf(process.getuid?.() === 0)("無いこと以外で読めなければ例外にする", async () => {
		const { workspaceDir, views } = await setup({ "LUNA.md": "私はルナ", "MEMORY.md": MEMORY });
		views.track("session-1", files);
		await writeFile(join(workspaceDir, "MEMORY.md"), `${MEMORY}\n- 犬も好き`);
		await chmod(join(workspaceDir, "MEMORY.md"), 0o000);

		expect(() => views.changesFor("session-1")).toThrow("EACCES");
	});
});

async function setup(
	initial: Readonly<Record<string, string>>,
): Promise<{ workspaceDir: string; views: MemoryFileViews }> {
	const workspaceDir = await mkdtemp(join(tmpdir(), "luna-memory-views-"));
	temporaryDirectories.push(workspaceDir);
	await Promise.all(
		Object.entries(initial).map(async ([name, content]) => {
			const path = join(workspaceDir, name);
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, content);
		}),
	);
	return { workspaceDir, views: new MemoryFileViews(workspaceDir) };
}
