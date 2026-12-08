import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import type { AcceptedConversationEvent } from "../modules/conversation/domain/conversation-session";
import type { EventExecutionPort } from "../modules/event/ports/event-execution-port";

// 入力源が会話とイベント実行へ入力を渡す口。会話へは accept、単発のイベントへは execute で渡す。
export type InputSink = Readonly<{
	accept(input: AcceptedConversationEvent): boolean;
	acceptFollowUp(input: AcceptedConversationEvent, targetId: string): void;
	execute: EventExecutionPort["execute"];
}>;

// 入力源を始め、止める関数を返す。止める関数は入力源が止まる時に一度だけ呼ばれる。
export type InputSourceStart = (sink: InputSink) => () => void | Promise<void>;

export class InputBus extends Service {
	static readonly inject = ["lifecycle"];

	private readonly sink: InputSink;
	private readonly running = new Map<string, () => Promise<void>>();

	constructor(ctx: Context, sink: InputSink) {
		super(ctx, "inputs");
		this.sink = sink;

		// アプリ全体の終了では、入力源を他の受付と同じ段で止める。
		ctx.lifecycle.register({
			stopIntake: async () => {
				await Promise.all([...this.running.values()].map(async (stop) => await stop()));
			},
		});
	}

	// this.ctx は呼び出し元のプラグインの ctx に解決されるため、入力源はそのプラグインを外すと止まる。
	source(name: string, start: InputSourceStart): () => Promise<void> {
		return this.ctx.effect(() => {
			if (this.running.has(name)) throw new Error(`Duplicate input source: ${name}`);
			const stop = stopOnce(start(this.sink));
			this.running.set(name, async () => {
				this.running.delete(name);
				await stop();
			});

			return async () => {
				this.running.delete(name);
				await stop();
			};
		}, "ctx.inputs.source()");
	}

	sources(): readonly string[] {
		return [...this.running.keys()];
	}
}

// アプリ全体の終了で止めた入力源を、後の dispose でもう一度止めない。
function stopOnce(stop: () => void | Promise<void>): () => Promise<void> {
	let stopped = false;
	return async () => {
		if (stopped) return;
		stopped = true;
		await stop();
	};
}
