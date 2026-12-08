import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import type {
	AgentTool,
	AgentToolResult,
} from "../modules/agent/ports/outbound/agent-session-port";
import type { LoggerPort } from "../modules/observability/ports/logger-port";
import {
	failTool,
	invokeTool,
	releaseToolProviders,
	toToolParameters,
} from "../modules/tool/application/tool-invocation";
import type { ToolExecution } from "../modules/tool/domain/tool";
import type { ToolDefinition, ToolProvider } from "../modules/tool/ports/tool-provider";
import { compareCodePoints } from "../shared/code-point-order";
import type { JsonObject } from "../shared/json";
import { profileIncludes, profilesOverlap } from "./tool-profile";
import type { ToolProfile } from "./tool-profile";

export type ToolRegistrationOptions = Readonly<{
	profiles: readonly ToolProfile[];
	// 遅延ツールは、セッションを開いた時の先頭の tools に入れず、後ろで宣言させる。
	deferred?: boolean;
}>;

export type BoundToolList = Readonly<{
	tools: readonly AgentTool[];
	deferred: readonly AgentTool[];
}>;

export interface BoundTools {
	// 登録が変わらない限り同じオブジェクトを返す。セッションは参照の比較だけで差し替えの要否を決める。
	current(): BoundToolList;
}

type Registration = {
	readonly provider: ToolProvider;
	readonly profiles: readonly ToolProfile[];
	readonly deferred: boolean;
	readonly tools: readonly RegisteredTool[];
	readonly abort: AbortController;
	readonly calls: Set<Promise<AgentToolResult>>;
	active: boolean;
};

type RegisteredTool = Readonly<{ definition: ToolDefinition; parameters: JsonObject }>;

export class ToolRegistry extends Service {
	static readonly inject = ["log"];

	private readonly logger: LoggerPort;
	private readonly registrations = new Set<Registration>();
	private revision = 0;

	constructor(ctx: Context) {
		super(ctx, "tools");
		this.logger = ctx.log.logger;
	}

	get version(): number {
		return this.revision;
	}

	// this.ctx は呼び出し元のプラグインの ctx に解決されるため、登録はそのプラグインを外すと消える。
	register(provider: ToolProvider, options: ToolRegistrationOptions): () => Promise<void> {
		return this.ctx.effect(() => {
			const registration = this.createRegistration(provider, options);
			this.registrations.add(registration);
			this.revision += 1;

			return async () => {
				registration.active = false;
				this.registrations.delete(registration);
				this.revision += 1;
				registration.abort.abort(new Error("Tool provider was unregistered."));
				await Promise.allSettled(registration.calls);
			};
		}, "ctx.tools.register()");
	}

	bind(profile: ToolProfile, execution: Omit<ToolExecution, "signal">): BoundTools {
		let cached: Readonly<{ version: number; list: BoundToolList }> | undefined;

		return {
			current: () => {
				if (cached?.version === this.revision) return cached.list;
				cached = { version: this.revision, list: this.listFor(profile, execution) };
				return cached.list;
			},
		};
	}

	async release(ownerId: string): Promise<void> {
		const providers = new Set([...this.registrations].map((registration) => registration.provider));
		await releaseToolProviders([...providers], ownerId, this.logger);
	}

	private createRegistration(
		provider: ToolProvider,
		options: ToolRegistrationOptions,
	): Registration {
		const names = new Set<string>();
		for (const definition of provider.definitions) {
			if (names.has(definition.name) || this.isRegistered(definition.name, options.profiles)) {
				throw new Error(`Duplicate tool name: ${definition.name}`);
			}
			names.add(definition.name);
		}

		return {
			provider,
			profiles: options.profiles,
			deferred: options.deferred ?? false,
			tools: provider.definitions.map((definition) => ({
				definition,
				parameters: toToolParameters(definition),
			})),
			abort: new AbortController(),
			calls: new Set(),
			active: true,
		};
	}

	private isRegistered(name: string, profiles: readonly ToolProfile[]): boolean {
		return [...this.registrations].some(
			(registration) =>
				profilesOverlap(registration.profiles, profiles) &&
				registration.tools.some((tool) => tool.definition.name === name),
		);
	}

	private listFor(profile: ToolProfile, execution: Omit<ToolExecution, "signal">): BoundToolList {
		const matched = [...this.registrations].filter((registration) =>
			registration.profiles.some((registered) => profileIncludes(profile, registered)),
		);
		const toAgentTools = (deferred: boolean): readonly AgentTool[] =>
			matched
				.filter((registration) => registration.deferred === deferred)
				.flatMap((registration) =>
					registration.tools.map((tool) => this.toAgentTool(registration, tool, execution)),
				)
				.toSorted((left, right) => compareCodePoints(left.name, right.name));

		return { tools: toAgentTools(false), deferred: toAgentTools(true) };
	}

	private toAgentTool(
		registration: Registration,
		tool: RegisteredTool,
		execution: Omit<ToolExecution, "signal">,
	): AgentTool {
		const logger = this.logger;
		const { definition } = tool;

		return {
			name: definition.name,
			description: definition.description,
			parameters: tool.parameters,
			execute: async (value: unknown, signal: AbortSignal): Promise<AgentToolResult> => {
				// ターン中は古い一覧のまま呼ばれ得る。外されたツールは実行せず、エージェントへ失敗として返す。
				if (!registration.active) {
					const message = `Tool ${definition.name} is no longer available.`;
					return failTool(definition.name, value, execution.ownerId, message, logger);
				}

				const call = invokeTool(
					definition,
					value,
					{ ...execution, signal: AbortSignal.any([signal, registration.abort.signal]) },
					logger,
				);
				registration.calls.add(call);
				try {
					return await call;
				} finally {
					registration.calls.delete(call);
				}
			},
		};
	}
}
