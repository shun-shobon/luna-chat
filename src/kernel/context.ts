import { Context } from "@deepseek-ai/cordis";

import type { InputBus } from "./input-bus";
import { LifecycleService } from "./lifecycle";
import { LogService } from "./log-service";
import type { LogServiceConfig } from "./log-service";
import { PromptRegistry } from "./prompt-registry";
import { ToolRegistry } from "./tool-registry";

// Cordis 自身が events・logger・reflect・registry を持つため、luna のサービスはそれと重ならない名前にする。
declare module "@deepseek-ai/cordis" {
	interface Context {
		log: LogService;
		lifecycle: LifecycleService;
		tools: ToolRegistry;
		prompt: PromptRegistry;
		inputs: InputBus;
	}
}

// 他のサービスに依存しない土台のサービスを読み込んだルートの Context を作る。
// 入力のバスは会話の受け口が要るため、それを作った側で読み込む。
export async function createLunaContext(
	config: Readonly<{ log: LogServiceConfig }>,
): Promise<Context> {
	const root = new Context();

	await root.plugin(LogService, config.log);
	await root.plugin(LifecycleService);
	await root.plugin(ToolRegistry);
	await root.plugin(PromptRegistry);

	return root;
}
