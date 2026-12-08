import type { Context } from "@deepseek-ai/cordis";

import { createWaitToolProvider } from "./adapters/wait-tool-provider";

export const waitPlugin = {
	name: "wait",
	inject: ["tools"],
	apply(ctx: Context): void {
		ctx.tools.register(createWaitToolProvider(), {
			profiles: ["conversation", "event", "worker"],
		});
	},
};
