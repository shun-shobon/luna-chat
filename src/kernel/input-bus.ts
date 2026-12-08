import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import type { AcceptedConversationEvent } from "../modules/conversation/domain/conversation-session";
import type { LunaEvent } from "../modules/event/domain/luna-event";

// 入力源が会話とイベント実行へ入力を渡す口。会話へは accept、単発のイベントへは execute で渡す。
export type InputSink = Readonly<{
	accept(input: AcceptedConversationEvent): boolean;
	acceptFollowUp(input: AcceptedConversationEvent, targetId: string): void;
	execute(event: LunaEvent): Promise<void>;
}>;

// 入力源を始め、止める関数を返す。止める関数は入力源が外れる時に一度だけ呼ばれる。
export type InputSourceStart = (sink: InputSink) => () => void | Promise<void>;

export class InputBus extends Service {
	private readonly sink: InputSink;
	private readonly running = new Set<string>();

	constructor(ctx: Context, sink: InputSink) {
		super(ctx, "inputs");
		this.sink = sink;
	}

	// this.ctx は呼び出し元のプラグインの ctx に解決されるため、入力源はそのプラグインを外すと止まる。
	source(name: string, start: InputSourceStart): () => Promise<void> {
		return this.ctx.effect(() => {
			if (this.running.has(name)) throw new Error(`Duplicate input source: ${name}`);
			const stop = start(this.sink);
			this.running.add(name);

			return async () => {
				this.running.delete(name);
				await stop();
			};
		}, "ctx.inputs.source()");
	}

	sources(): readonly string[] {
		return [...this.running];
	}
}
