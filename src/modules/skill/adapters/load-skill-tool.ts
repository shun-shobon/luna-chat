import { readFile } from "node:fs/promises";
import { dirname } from "node:path";

import { stripFrontmatter } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

import type { AgentTool, AgentToolResult } from "../../agent/ports/outbound/agent-session-port";
import type { SkillCatalog } from "./skill-catalog";

const argumentsSchema = z.strictObject({ name: z.string().min(1) });

export function createLoadSkillTool(
	input: Readonly<{ catalog: SkillCatalog; onLoaded: (name: string) => void }>,
): AgentTool {
	return {
		name: "load_skill",
		description:
			"Load a skill's instructions by its name from the skill list. Call it before starting work the skill covers. The result gives the location of its SKILL.md, and paths inside the skill are relative to that directory.",
		parameters: {
			type: "object",
			properties: { name: { type: "string", description: "Skill name from the skill list" } },
			required: ["name"],
			additionalProperties: false,
		},
		execute: async (argumentsValue): Promise<AgentToolResult> => {
			const { name } = argumentsSchema.parse(argumentsValue);
			const { skills, problems } = input.catalog.scan();
			const skill = skills.find((candidate) => candidate.name === name);
			// 書いたばかりのskillが壊れていた時に、その場で直せるよう理由も返す。
			if (skill === undefined) {
				const reasons = problems.length === 0 ? "" : `\n\nProblems found:\n${problems.join("\n")}`;
				throw new Error(`Unknown skill: ${name}${reasons}`);
			}
			const body = stripFrontmatter(await readFile(skill.filePath, "utf8")).trim();
			input.onLoaded(name);
			return {
				text: `<skill name="${skill.name}" location="${skill.filePath}">\nPaths in this skill are relative to ${dirname(skill.filePath)}.\n\n${body}\n</skill>`,
				images: [],
				isError: false,
			};
		},
	};
}
