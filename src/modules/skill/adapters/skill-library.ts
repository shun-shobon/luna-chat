import type { LoggerPort } from "../../observability/ports/logger-port";
import type { SkillLibraryStatus, SkillUsage } from "../domain/skill";
import type { SkillCatalog } from "./skill-catalog";
import type { SkillUsageStore } from "./skill-usage-store";

// 使えるskillと、load_skill で読み込んだ記録を合わせて扱う。
export class SkillLibrary {
	constructor(
		private readonly dependencies: Readonly<{
			catalog: SkillCatalog;
			logger: LoggerPort;
			now: () => Date;
			usage: SkillUsageStore;
		}>,
	) {}

	// 記録に失敗しても、読み込んだskillでの作業は止めない。
	recordLoaded(name: string): void {
		const { logger, now, usage } = this.dependencies;
		usage.record(name, now()).catch((error: unknown) => {
			logger.error("skill.usage_write_failed", { error });
		});
	}

	status(): SkillLibraryStatus {
		const { skills, problems } = this.dependencies.catalog.scan();
		const usage = this.#readUsage();
		return {
			skills: skills.map((skill) =>
				Object.assign({}, skill, { usage: usage.records.get(skill.name) ?? null }),
			),
			problems: [...problems, ...usage.problems],
		};
	}

	// 使用記録が壊れていても、ダッシュボードのほかの表示まで止めない。
	#readUsage(): Readonly<{
		records: ReadonlyMap<string, SkillUsage>;
		problems: readonly string[];
	}> {
		try {
			return { records: this.dependencies.usage.read(), problems: [] };
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : String(error);
			return { records: new Map(), problems: [`usage record is unreadable: ${message}`] };
		}
	}
}
