import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

export type LifecycleStages = Readonly<{
	start?(): void | Promise<void>;
	stopIntake?(): void | Promise<void>;
	drain?(): Promise<void>;
	close?(): void | Promise<void>;
}>;

type StageName = keyof LifecycleStages;
type StopStageName = Exclude<StageName, "start">;

const STOP_STAGE_ORDER: readonly StopStageName[] = ["stopIntake", "drain", "close"];

// 段ごとに一度だけ実行する。アプリ全体の終了で済んだ段を、後の dispose でやり直さないため。
// 失敗は最初に段を走らせた側だけが受け取り、同じ失敗を二重に報告しない。
class StageRunner {
	private readonly runs = new Map<StageName, Promise<void>>();
	private readonly stages: LifecycleStages;

	constructor(stages: LifecycleStages) {
		this.stages = stages;
	}

	async run(name: StageName): Promise<readonly unknown[]> {
		try {
			await this.runOrThrow(name);
			return [];
		} catch (error: unknown) {
			return [error];
		}
	}

	async runOrThrow(name: StageName): Promise<void> {
		const existing = this.runs.get(name);
		if (existing !== undefined) {
			await existing;
			return;
		}

		const stage = this.stages[name];
		const run = (async () => {
			await stage?.call(this.stages);
		})();
		// 後から待つ側には失敗を渡さないため、記録する約束は失敗を握る。
		this.runs.set(
			name,
			run.catch(() => undefined),
		);
		await run;
	}

	// 走らせずに済んだことにする。後の dispose でもその段を行わない。
	skip(name: StageName): void {
		if (!this.runs.has(name)) this.runs.set(name, Promise.resolve());
	}
}

// Cordis の dispose は逆順・並行に走り、全体で揃えた段の順序を守れない。
// そのため、起動 → 受付停止 → 完了待ち → 後片付けの段を持つ後片付けはここに登録する。
export class LifecycleService extends Service {
	private readonly runners = new Set<StageRunner>();

	constructor(ctx: Context) {
		super(ctx, "lifecycle");
	}

	// this.ctx は呼び出し元のプラグインの ctx に解決される。そのプラグインを外すと、自分の段を順に行う。
	register(stages: LifecycleStages): () => Promise<void> {
		return this.ctx.effect(() => {
			const runner = new StageRunner(stages);
			this.runners.add(runner);

			return async () => {
				// 起動しないまま外れた登録は、起動の段を行わない。
				runner.skip("start");
				const failures: unknown[] = [];
				for (const name of STOP_STAGE_ORDER) failures.push(...(await runner.run(name)));
				this.runners.delete(runner);
				if (failures.length > 0) {
					throw new AggregateError(failures, "Lifecycle cleanup failed");
				}
			};
		}, "ctx.lifecycle.register()");
	}

	// まだ起動していない登録を、登録した順に1つずつ起動する。起動の順序はプラグインを読み込んだ順に従う。
	// 後から読み込んだプラグインは、読み込んだ側がもう一度呼んで起動する。
	async start(signal?: AbortSignal): Promise<void> {
		for (const runner of this.runners) {
			signal?.throwIfAborted();
			await runner.runOrThrow("start");
		}
		signal?.throwIfAborted();
	}

	// アプリ全体の終了。全員の受付停止を待ってから全員の完了待ち、最後に全員の後片付けへ進む。
	// 1つの段が失敗しても残りを止めないよう、失敗は集めて返す。
	// 起動の失敗では、受け付けた入力の完了や記憶の保存を待たずに閉じるため、完了待ちを飛ばす。
	async shutdown(options: Readonly<{ drain: boolean }>): Promise<readonly unknown[]> {
		const failures: unknown[] = [];
		for (const name of STOP_STAGE_ORDER) {
			const runners = [...this.runners];
			for (const runner of runners) runner.skip("start");
			if (name === "drain" && !options.drain) {
				for (const runner of runners) runner.skip("drain");
				continue;
			}
			const results = await Promise.all(runners.map(async (runner) => await runner.run(name)));
			failures.push(...results.flat());
		}
		return failures;
	}
}
