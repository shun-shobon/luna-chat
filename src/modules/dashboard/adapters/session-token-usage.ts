import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { hasErrorCode } from "../../../shared/error-code";
import { formatLocalDate } from "../../../shared/local-date";
import { UsageGroupTally } from "../domain/token-usage";
import type { UsageDay } from "../domain/token-usage";
import type { TokenUsagePort } from "../ports/token-usage-port";
import { readSessionFileUsage } from "./session-file-usage";
import type { OpenTranscript, SessionFileUsage } from "./session-file-usage";
import type { SessionUsageFile } from "./session-usage-file";

const USAGE_DAYS = 30;

// ページは60秒ごとに取得する。複数のページを開いても集計は1分に1回で済むよう、同じ間隔で結果を使い回す。
const CACHE_TTL_MS = 60_000;

type CachedUsage = Readonly<{
	date: string;
	expiresAt: number;
	days: readonly UsageDay[];
}>;

type SessionTokenUsageInput = Readonly<{
	sessionsDir: string;
	now: () => Date;
	openTranscript: OpenTranscript;
	usageFile: Pick<SessionUsageFile, "load" | "save">;
}>;

type ScanResult = Readonly<{
	days: readonly UsageDay[];
	files: Map<string, SessionFileUsage>;
}>;

function recentLocalDates(now: Date): string[] {
	const dates: string[] = [];

	for (let daysAgo = USAGE_DAYS - 1; daysAgo >= 0; daysAgo--) {
		const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo);
		dates.push(formatLocalDate(day));
	}

	return dates;
}

async function listTranscriptPaths(directory: string): Promise<string[]> {
	try {
		const entries = await readdir(directory, { withFileTypes: true });

		return entries
			.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
			.map((entry) => join(directory, entry.name))
			.toSorted();
	} catch (error: unknown) {
		if (hasErrorCode(error, "ENOENT")) {
			return [];
		}
		throw error;
	}
}

// 変わっていないファイルは前回と同じ集計値のオブジェクトを使い回すため、参照で比べる。
function hasChanged(
	previous: ReadonlyMap<string, SessionFileUsage>,
	current: ReadonlyMap<string, SessionFileUsage>,
): boolean {
	return (
		previous.size !== current.size ||
		[...current].some(([path, usage]) => previous.get(path) !== usage)
	);
}

export class SessionTokenUsage implements TokenUsagePort {
	readonly #sessionsDir: string;
	readonly #now: () => Date;
	readonly #openTranscript: OpenTranscript;
	readonly #usageFile: SessionTokenUsageInput["usageFile"];
	#files: ReadonlyMap<string, SessionFileUsage> | undefined;
	#cached: CachedUsage | undefined;
	#inFlight: Promise<readonly UsageDay[]> | undefined;

	constructor(input: SessionTokenUsageInput) {
		this.#sessionsDir = input.sessionsDir;
		this.#now = input.now;
		this.#openTranscript = input.openTranscript;
		this.#usageFile = input.usageFile;
	}

	async dailyUsage(): Promise<readonly UsageDay[]> {
		const now = this.#now();

		if (this.#cached !== undefined && this.#isFresh(this.#cached, now)) {
			return this.#cached.days;
		}

		this.#inFlight ??= this.#refresh(now).finally(() => {
			this.#inFlight = undefined;
		});

		return await this.#inFlight;
	}

	#isFresh(cached: CachedUsage, now: Date): boolean {
		return cached.date === formatLocalDate(now) && now.getTime() < cached.expiresAt;
	}

	async #refresh(now: Date): Promise<readonly UsageDay[]> {
		const previous = this.#files ?? (await this.#usageFile.load());
		const { days, files } = await this.#scan(recentLocalDates(now), previous);

		this.#files = files;
		this.#cached = {
			date: formatLocalDate(now),
			expiresAt: this.#now().getTime() + CACHE_TTL_MS,
			days,
		};

		if (hasChanged(previous, files)) {
			await this.#usageFile.save(files);
		}

		return days;
	}

	async #scan(
		dates: readonly string[],
		previous: ReadonlyMap<string, SessionFileUsage>,
	): Promise<ScanResult> {
		const files = new Map<string, SessionFileUsage>();
		const days: UsageDay[] = [];

		for (const date of dates) {
			const tally = new UsageGroupTally();
			const paths = await listTranscriptPaths(join(this.#sessionsDir, date));

			for (const path of paths) {
				const fileUsage = await this.#readFile(path, previous.get(path));
				if (fileUsage === undefined) {
					continue;
				}

				files.set(path, fileUsage);
				tally.addAll(fileUsage.usage.groups());
			}

			days.push({ date, groups: tally.groups() });
		}

		return { days, files };
	}

	async #readFile(
		path: string,
		previous: SessionFileUsage | undefined,
	): Promise<SessionFileUsage | undefined> {
		try {
			return await readSessionFileUsage(this.#openTranscript, path, previous);
		} catch (error: unknown) {
			if (hasErrorCode(error, "ENOENT")) {
				return undefined;
			}
			throw error;
		}
	}
}
