import { Context } from "@deepseek-ai/cordis";

import type { AgentService } from "./agent-service";
import type { ConversationService } from "./conversation-service";
import type { InputBus } from "./input-bus";
import { LifecycleService } from "./lifecycle";
import { LogService } from "./log-service";
import type { LogServiceConfig } from "./log-service";
import { PromptRegistry } from "./prompt-registry";
import { ToolRegistry } from "./tool-registry";
import type { WorkspaceService } from "./workspace-service";

// Cordis 自身が events・logger・reflect・registry を持つため、luna のサービスはそれと重ならない名前にする。
declare module "@deepseek-ai/cordis" {
	interface Context {
		log: LogService;
		lifecycle: LifecycleService;
		tools: ToolRegistry;
		prompt: PromptRegistry;
		workspace: WorkspaceService;
		agent: AgentService;
		conversation: ConversationService;
		inputs: InputBus;
	}

	interface Events {
		// 会話の実行が終わった入力のイベントID。待機中の応答と音声の依頼はこれを受けて片付ける。
		"conversation/batch-settled"(eventIds: readonly string[], succeeded: boolean): void;
	}
}

// 他のサービスに依存しない土台のサービスを読み込んだルートの Context を作る。
// ワークスペース・エージェント・会話・入力のバスは設定や他のサービスが要るため、それを持つ側で読み込む。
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
