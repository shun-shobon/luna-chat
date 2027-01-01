import { existsSync } from "node:fs";
import { sep } from "node:path";

import { loadSkills } from "@earendil-works/pi-coding-agent";

import type { LoggerPort } from "../../observability/ports/logger-port";
import { SKILL_SOURCES } from "../domain/skill";
import type { Skill, SkillScan, SkillSource } from "../domain/skill";
import { readSkillSessions } from "./skill-sessions";

type LoadedSkills = ReturnType<typeof loadSkills>;

// Agent Skills の SKILL.md を探す。増減と書き換えに追従できるよう、呼ばれるたびに読み直す。
export class SkillCatalog {
	readonly #directories: Readonly<Record<SkillSource, string>>;
	readonly #logger: LoggerPort;
	#reported: ReadonlySet<string> = new Set();

	constructor(
		input: Readonly<{ directories: Readonly<Record<SkillSource, string>>; logger: LoggerPort }>,
	) {
		this.#directories = input.directories;
		this.#logger = input.logger;
	}

	scan(): SkillScan {
		const { workspace, builtin } = this.#directories;
		const { skills, diagnostics } = loadSkills({
			cwd: workspace,
			agentDir: workspace,
			includeDefaults: false,
			// 組み込みは必ずあるはずなので、なければ問題として知らせる。
			skillPaths: SKILL_SOURCES.map((source) => this.#directories[source]).filter(
				(directory) => directory === builtin || existsSync(directory),
			),
		});
		const problems = diagnostics.map(describeDiagnostic);
		const usable: Skill[] = [];
		for (const { name, description, filePath, disableModelInvocation } of skills) {
			if (disableModelInvocation) continue;
			const source = this.#sourceOf(filePath);
			try {
				usable.push({ name, description, source, sessions: readSkillSessions(filePath), filePath });
			} catch (error: unknown) {
				problems.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		this.#report(problems);
		return { skills: usable, problems };
	}

	#sourceOf(filePath: string): SkillSource {
		const source = SKILL_SOURCES.find((candidate) =>
			filePath.startsWith(`${this.#directories[candidate]}${sep}`),
		);
		if (source === undefined)
			throw new Error(`Skill is outside the skill directories: ${filePath}`);
		return source;
	}

	// 読み直すたびに同じ警告を出さないよう、前回なかった問題だけを記録する。
	#report(problems: readonly string[]): void {
		for (const problem of problems) {
			if (!this.#reported.has(problem)) this.#logger.warn("skill.load_problem", { problem });
		}
		this.#reported = new Set(problems);
	}
}

function describeDiagnostic(diagnostic: LoadedSkills["diagnostics"][number]): string {
	const { collision, message, path } = diagnostic;
	if (collision !== undefined) {
		return `${collision.name}: using ${collision.winnerPath}, ignoring ${collision.loserPath}`;
	}
	return path === undefined ? message : `${path}: ${message}`;
}
