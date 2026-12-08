import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import type { HonoServerHandle, HttpRouteHandler } from "../../shared/hono-server";
import { startHttpEventServer } from "./adapters/http-event-server";
import { createHttpResponseToolProvider } from "./adapters/http-response-tool-provider";
import { HttpEventService } from "./application/http-event-service";
import { HttpResponseRegistry } from "./application/http-response-registry";

declare module "@deepseek-ai/cordis" {
	interface Context {
		http: HttpService;
	}
}

// /events のほかに、プラグインが足し外しする HTTP のルート。
class HttpService extends Service {
	private readonly routes: Map<string, HttpRouteHandler>;

	constructor(ctx: Context, routes: Map<string, HttpRouteHandler>) {
		super(ctx, "http");
		this.routes = routes;
	}

	// this.ctx は呼び出し元のプラグインの ctx に解決されるため、ルートはそのプラグインを外すと消える。
	route(method: string, path: string, handler: HttpRouteHandler): () => Promise<void> {
		return this.ctx.effect(() => {
			const key = routeKey(method, path);
			if (this.routes.has(key)) throw new Error(`Duplicate HTTP route: ${key}`);
			this.routes.set(key, handler);
			return () => {
				this.routes.delete(key);
			};
		}, "ctx.http.route()");
	}
}

function routeKey(method: string, path: string): string {
	return `${method.toUpperCase()} ${path}`;
}

export type HttpPluginConfig = Readonly<{ hostname: string; port: number }>;

export const httpPlugin = {
	name: "http",
	provide: "http",
	inject: ["log", "lifecycle", "tools", "conversation"],
	async apply(ctx: Context, config: HttpPluginConfig): Promise<void> {
		const logger = ctx.log.logger;
		const responses = new HttpResponseRegistry();
		const service = new HttpEventService({
			conversation: ctx.conversation,
			executor: ctx.conversation,
			responses,
		});

		ctx.tools.register(createHttpResponseToolProvider(responses), {
			profiles: ["conversation", "event"],
		});
		ctx.on("conversation/batch-settled", (eventIds, succeeded) => {
			for (const eventId of eventIds) responses.complete(eventId, succeeded);
		});
		const routes = new Map<string, HttpRouteHandler>();
		await ctx.plugin(HttpService, routes);

		ctx.lifecycle.register({
			stopIntake: () => service.stopIntake(),
			drain: async () => await service.drain(),
			close: () => responses.failAll(),
		});
		let server: HonoServerHandle | undefined;
		ctx.lifecycle.register({
			start: async () => {
				server = await startHttpEventServer({
					hostname: config.hostname,
					port: config.port,
					service,
					onError: (error) => logger.error("http.server_failed", { error }),
					findRoute: (method, path) => routes.get(routeKey(method, path)),
				});
			},
			close: async () => await server?.close(),
		});
	},
};
