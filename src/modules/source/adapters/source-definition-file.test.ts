import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { parseSources, SourceDefinitionFile } from "./source-definition-file";

const GITHUB = `[[sources]]
id = "github"
command = "python3 github.py"
interval_seconds = 60
events = { notification = ["reason"] }
`;

describe("parseSources", () => {
	it("定期実行と、interval_secondsのない常駐を読む", () => {
		const resident = GITHUB.replace('"github"', '"chat"').replace("interval_seconds = 60\n", "");

		expect(parseSources(`${GITHUB}${resident}`)).toEqual([
			{
				id: "github",
				command: "python3 github.py",
				intervalSeconds: 60,
				events: { notification: ["reason"] },
			},
			{
				id: "chat",
				command: "python3 github.py",
				intervalSeconds: null,
				events: { notification: ["reason"] },
			},
		]);
	});

	it.each([
		["TOMLとして読めない", "[[sources]", "invalid TOML"],
		["知らない項目", `${GITHUB}enabled = true`, "enabled"],
		["形に合わないid", GITHUB.replace('"github"', '"git-hub"'), "lowercase"],
		["本体が使うid", GITHUB.replace('"github"', '"discord"'), "reserved"],
		["空のcommand", GITHUB.replace("python3 github.py", " "), "must not be blank"],
		["0秒の間隔", GITHUB.replace("60", "0"), "interval_seconds"],
		["長すぎる間隔", GITHUB.replace("60", "86401"), "interval_seconds"],
		["空のevents", GITHUB.replace('notification = ["reason"]', ""), "at least one event"],
		["項目のないイベント", GITHUB.replace('["reason"]', "[]"), "events.notification"],
		["重複したid", `${GITHUB}${GITHUB}`, "duplicate id: github"],
	])("%s内容を、理由を添えて拒否する", (_label, source, reason) => {
		expect(() => parseSources(source)).toThrow(reason);
	});
});

it("ファイルがなければ空とし、あれば読む", async () => {
	const directory = await mkdtemp(join(tmpdir(), "luna-sources-"));
	onTestFinished(async () => await rm(directory, { recursive: true, force: true }));
	const path = join(directory, "sources.toml");
	const file = new SourceDefinitionFile(path);

	await expect(file.read()).resolves.toEqual([]);
	await writeFile(path, GITHUB);
	await expect(file.read()).resolves.toHaveLength(1);
});
