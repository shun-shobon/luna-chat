import type { Context } from "@deepseek-ai/cordis";

import { PROMPT_ORDER } from "../kernel/prompt-order";
import {
	EVENT_INSTRUCTIONS,
	LUNA_CONVERSATION_GUIDE,
	LUNA_CORE_INSTRUCTIONS,
	SESSION_END_INSTRUCTIONS,
} from "./developer-instructions";

// 会話とイベントのセッションに共通する、ルナの振る舞いの指示。
export const coreInstructionsPlugin = {
	name: "core-instructions",
	inject: ["prompt"],
	apply(ctx: Context): void {
		ctx.prompt.add("luna-core", LUNA_CORE_INSTRUCTIONS, {
			profiles: ["conversation", "event"],
			order: PROMPT_ORDER.lunaCore,
		});
		ctx.prompt.add("luna-conversation-guide", LUNA_CONVERSATION_GUIDE, {
			profiles: ["conversation", "event"],
			order: PROMPT_ORDER.lunaConversationGuide,
		});
		ctx.prompt.add("session-end", SESSION_END_INSTRUCTIONS, {
			profiles: ["conversation"],
			order: PROMPT_ORDER.sessionEnd,
		});
		ctx.prompt.add("event", EVENT_INSTRUCTIONS, {
			profiles: ["event"],
			order: PROMPT_ORDER.event,
		});
	},
};
