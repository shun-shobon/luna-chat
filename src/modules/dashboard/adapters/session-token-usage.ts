import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { hasErrorCode } from "../../../shared/error-code";
import { formatLocalDate } from "../../../shared/local-date";
import { UsageGroupTally } from "../domain/token-usage";
import type { UsageDay } from "../domain/token-usage";
import type { TokenUsagePort } from "../ports/token-usage-port";
import { readSessionFileUsage } from "./session-file-usage";
import type { OpenTranscript, SessionFileUsage } from "./session-file-usage";

const USAGE_DAYS = 30;

// ページは60秒ごとに取得する。複数のページを開いても集計は1分に1回で済むよう、同じ間隔で結果を使い回す。
const CACHE_TTL_MS = 60_000;

type CachedUsage = Readonly<{
	date: string;
	expiresAt: number;
	days: readonly UsageDay[];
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

// LUNA_HOME/sessions/YYYY-MM-DD/*.jsonl から日別のトークン使用量を集計する。
// 前回読んだファイルの読み取り位置と集計値を持ち、再集計では追記された分だけを読む。
export class SessionTokenUsage implements TokenUsagePort {
	readonly #sessionsDir: string;
	readonly #now: () => Date;
	readonly #openTranscript: OpenTranscript;
	#files = new Map<string, SessionFileUsage>();
	#cached: CachedUsage | undefined;
	#inFlight: Promise<readonly UsageDay[]> | undefined;

	constructor(
		input: Readonly<{ sessionsDir: string; now: () => Date; openTranscript: OpenTranscript }>,
	) {
		this.#sessionsDir = input.sessionsDir;
		this.#now = input.now;
		this.#openTranscript = input.openTranscript;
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
		const { days, files } = await this.#scan(recentLocalDates(now));

		// 期間外になったファイルや消えたファイルは、ここで手放す。
		this.#files = files;
		this.#cached = {
			date: formatLocalDate(now),
			expiresAt: this.#now().getTime() + CACHE_TTL_MS,
			days,
		};

		return days;
	}

	async #scan(dates: readonly string[]): Promise<ScanResult> {
		const files = new Map<string, SessionFileUsage>();
		const days: UsageDay[] = [];

		for (const date of dates) {
			const tally = new UsageGroupTally();
			const paths = await listTranscriptPaths(join(this.#sessionsDir, date));

			for (const path of paths) {
				const fileUsage = await this.#readFile(path);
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

	async #readFile(path: string): Promise<SessionFileUsage | undefined> {
		try {
			return await readSessionFileUsage(this.#openTranscript, path, this.#files.get(path));
		} catch (error: unknown) {
			// 一覧を取ってから開くまでの間に消えたファイルは、記録がないものとして扱う。
			if (hasErrorCode(error, "ENOENT")) {
				return undefined;
			}
			throw error;
		}
	}
}
