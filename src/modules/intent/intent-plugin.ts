import { resolve } from "node:path";

import type { Context } from "@deepseek-ai/cordis";

import { IntentFileStore } from "./adapters/intent-file-store";
import { IntentMatcher } from "./application/intent-matcher";

// 話題をきっかけにする予定を、会話に届いた入力と照合する。
export const intentPlugin = {
	name: "intent",
	inject: ["log", "conversation", "workspace"],
	apply(ctx: Context): void {
		const { workspaceDir, lunaHomeDir } = ctx.workspace;
		const matcher = new IntentMatcher(
			new IntentFileStore(
				resolve(workspaceDir, "intents.toml"),
				resolve(lunaHomeDir, "state", "intents-state.json"),
			),
			ctx.log.logger,
			() => new Date(),
		);
		ctx.conversation.intents(matcher);
	},
};
