import { randomUUID } from "node:crypto";

import type { Context } from "@deepseek-ai/cordis";

import { PROMPT_ORDER } from "../../kernel/prompt-order";
import { ASSIST_ROUTE_PATH, createAssistRouteHandler } from "./adapters/assist-route";
import { createAssistToolProvider } from "./adapters/assist-tool-provider";
import { AssistResponseRegistry } from "./application/assist-response-registry";
import { AssistService } from "./application/assist-service";
import { ASSIST_REQUESTED_EVENT_TYPE } from "./domain/home-assistant-event";
import { ASSIST_INSTRUCTIONS } from "./home-assistant-instructions";

export const assistInstructionsPlugin = {
	name: "assist-instructions",
	inject: ["prompt"],
	apply(ctx: Context): void {
		ctx.prompt.add("assist", ASSIST_INSTRUCTIONS, {
			profiles: ["conversation"],
			order: PROMPT_ORDER.assist,
		});
	},
};

// Home Assistant の音声アシスタント（Assist）の会話エージェント。HA への接続がなくても受け付ける。
export const assistPlugin = {
	name: "assist",
	inject: ["lifecycle", "http", "tools", "prompt", "conversation"],
	async apply(ctx: Context): Promise<void> {
		const responses = new AssistResponseRegistry();
		const service = new AssistService({
			conversation: ctx.conversation,
			createId: randomUUID,
			now: () => new Date(),
			responses,
		});

		ctx.http.route("POST", ASSIST_ROUTE_PATH, createAssistRouteHandler(service));
		ctx.tools.register(createAssistToolProvider(responses), {
			profiles: ["conversation", "event"],
		});
		ctx.conversation.immediate(ASSIST_REQUESTED_EVENT_TYPE);
		ctx.on("conversation/batch-settled", (eventIds, succeeded) => {
			for (const eventId of eventIds) responses.complete(eventId, succeeded);
		});
		await ctx.plugin(assistInstructionsPlugin);

		ctx.lifecycle.register({
			stopIntake: () => service.stopIntake(),
			close: () => responses.failAll(),
		});
	},
};
