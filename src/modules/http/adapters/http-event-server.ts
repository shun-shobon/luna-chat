import { Hono } from "hono";

import { listenHono, readJsonRequestBody } from "../../../shared/hono-server";
import type { HonoServerHandle, HttpRouteHandler } from "../../../shared/hono-server";
import type { HttpEventService } from "../application/http-event-service";
import { httpEventRequestSchema } from "../domain/http-event";

export async function startHttpEventServer(
	input: Readonly<{
		hostname: string;
		port: number;
		service: HttpEventService;
		onError(error: Error): void;
		findRoute(method: string, path: string): HttpRouteHandler | undefined;
	}>,
): Promise<HonoServerHandle> {
	const app = new Hono();
	app.onError((error, context) => {
		input.onError(error);
		return context.json({ error: "internal_error" }, 500);
	});
	app.post("/events", async (context) => {
		const body = await readJsonRequestBody(context);
		if (body.kind === "rejected") return body.response;
		const parsed = httpEventRequestSchema.safeParse(body.body);
		if (!parsed.success) return context.json({ error: "invalid_request" }, 400);
		const result = await input.service.submit(parsed.data);
		if (result.kind === "unavailable") return context.json({ error: "unavailable" }, 503);
		if (result.kind === "accepted") return context.json({ request_id: result.requestId }, 202);
		if (result.outcome.kind === "failed") {
			return context.json({ error: "execution_failed", request_id: result.requestId }, 500);
		}
		if (result.outcome.kind === "no_content") return context.body(null, 204);
		return new Response(JSON.stringify(result.outcome.body), {
			status: result.outcome.status,
			headers: { "content-type": "application/json; charset=UTF-8" },
		});
	});

	app.all("*", async (context) => {
		const handle = input.findRoute(context.req.method, context.req.path);
		if (handle === undefined) return await context.notFound();
		return await handle(context);
	});

	return await listenHono(app, input);
}
