import { createProvider } from "@earendil-works/pi-ai";
import type {
	Model,
	Provider,
	SimpleStreamOptions,
	TranscriptContext,
} from "@earendil-works/pi-ai";

import { checkAntigravityLogin } from "./agy-cli";
import { AGY_PROCESS_IDLE_TIMEOUT_MS, AgyProcessPool } from "./agy-pool";
import type { AgyProcess } from "./agy-process";
import { ANTIGRAVITY_MODELS, BASE_URL, PROVIDER_ID } from "./model-catalog";
import type { API_ID } from "./model-catalog";
import { streamAntigravity } from "./stream";
import type { AntigravityRuntime } from "./stream";

export type AntigravityProviderOptions = Readonly<{
	// agy の --gemini-dir。luna のシェルから人やエージェントが使う agy と、ログインや設定を混ぜない。
	dataDir: string;
	// agy の生成の転送先。本番は CLOUD_CODE_UPSTREAM。
	upstream: string;
}>;

// 資格情報は agy が持つ。luna は読みも保存もせず、agy が中継に送る要求の認証ヘッダーを転送するだけ。
export function antigravityProvider(options: AntigravityProviderOptions): Provider<typeof API_ID> {
	const runtime: AntigravityRuntime = {
		dataDir: options.dataDir,
		upstream: options.upstream,
		pool: new AgyProcessPool<AgyProcess>({ idleTimeoutMs: AGY_PROCESS_IDLE_TIMEOUT_MS }),
	};
	const stream = (
		model: Model<typeof API_ID>,
		context: TranscriptContext,
		streamOptions?: SimpleStreamOptions,
	) => streamAntigravity(model, context, streamOptions, runtime);
	return createProvider<typeof API_ID>({
		id: PROVIDER_ID,
		name: "Antigravity",
		baseUrl: BASE_URL,
		auth: {
			apiKey: {
				name: "Antigravity CLI login",
				async check({ signal }) {
					const state = await checkAntigravityLogin({
						dataDir: runtime.dataDir,
						upstream: runtime.upstream,
						signal,
					});
					return state === "ready" ? { type: "oauth", source: "Antigravity CLI" } : undefined;
				},
				resolve({ signal }) {
					signal.throwIfAborted();
					// agy の子プロセスが自分で認証するため、pi へ渡す鍵は形だけの値でよい。
					return Promise.resolve({
						auth: { apiKey: "external-process" },
						source: "Antigravity CLI",
					});
				},
			},
		},
		models: ANTIGRAVITY_MODELS,
		api: { stream, streamSimple: stream },
	});
}
