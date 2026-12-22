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

// 今日を含む直近の日付を古い順に返す。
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
		// 記録のない日は日付のディレクトリ自体がない。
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

// LUNA_HOME/sessions/YYYY-MM-DD/*.jsonl から日別のトークン使用量を集計する。
// 前回読んだファイルの読み取り位置と集計値を持って保存もし、再集計では、再起動の後でも追記された分だけを読む。
export class SessionTokenUsage implements TokenUsagePort {
	readonly #sessionsDir: string;
	readonly #now: () => Date;
	readonly #openTranscript: OpenTranscript;
	readonly #usageFile: SessionTokenUsageInput["usageFile"];
	// 最初の集計で保存済みの集計値を読み込むまでは undefined。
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

		// 同時に来た取得は、進行中の集計を共有する。
		this.#inFlight ??= this.#refresh(now).finally(() => {
			this.#inFlight = undefined;
		});

		return await this.#inFlight;
	}

	#isFresh(cached: CachedUsage, now: Date): boolean {
		return cached.date === formatLocalDate(now) && now.getTime() < cached.expiresAt;
	}

	async #refresh(now: Date): Promise<readonly UsageDay[]> {
		// 途中で失敗したら、前回の読み取り位置と結果を残したまま例外にし、次の取得で読み直す。
		const previous = this.#files ?? (await this.#usageFile.load());
		const { days, files } = await this.#scan(recentLocalDates(now), previous);

		// 期間外になったファイルや消えたファイルは、ここで手放す。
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
			// 一覧を取ってから開くまでの間に消えたファイルは、記録がないものとして扱う。
			if (hasErrorCode(error, "ENOENT")) {
				return undefined;
			}
			throw error;
		}
	}
}
