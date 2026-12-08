import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

export type LifecycleStages = Readonly<{
	stopIntake?(): void | Promise<void>;
	drain?(): Promise<void>;
	close?(): void | Promise<void>;
}>;

type StageName = keyof LifecycleStages;

const STAGE_ORDER: readonly StageName[] = ["stopIntake", "drain", "close"];

// 段ごとに一度だけ実行する。アプリ全体の終了で済んだ段を、後の dispose でやり直さないため。
// 失敗は最初に段を走らせた側だけが受け取り、同じ失敗を二重に報告しない。
class StageRunner {
	readonly #runs = new Map<StageName, Promise<void>>();
	readonly #stages: LifecycleStages;

	constructor(stages: LifecycleStages) {
		this.#stages = stages;
	}

	async run(name: StageName): Promise<readonly unknown[]> {
		const existing = this.#runs.get(name);
		if (existing !== undefined) {
			await existing;
			return [];
		}

		const stage = this.#stages[name];
		const run = (async () => {
			await stage?.call(this.#stages);
		})();
		// 後から待つ側には失敗を渡さないため、記録する約束は失敗を握る。
		this.#runs.set(
			name,
			run.catch(() => undefined),
		);
		try {
			await run;
			return [];
		} catch (error: unknown) {
			return [error];
		}
	}
}

// Cordis の dispose は逆順・並行に走り、全体で揃えた段の順序を守れない。
// そのため、受付停止 → 完了待ち → 後片付けの段を持つ後片付けはここに登録する。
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
				const failures: unknown[] = [];
				for (const name of STAGE_ORDER) failures.push(...(await runner.run(name)));
				this.runners.delete(runner);
				if (failures.length > 0) {
					throw new AggregateError(failures, "Lifecycle cleanup failed");
				}
			};
		}, "ctx.lifecycle.register()");
	}

	// アプリ全体の終了。全員の受付停止を待ってから全員の完了待ち、最後に全員の後片付けへ進む。
	// 1つの段が失敗しても残りを止めないよう、失敗は集めて返す。
	async shutdown(): Promise<readonly unknown[]> {
		const failures: unknown[] = [];
		for (const name of STAGE_ORDER) {
			const results = await Promise.all(
				[...this.runners].map(async (runner) => await runner.run(name)),
			);
			failures.push(...results.flat());
		}
		return failures;
	}
}
