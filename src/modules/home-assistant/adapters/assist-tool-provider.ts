import { z } from "zod";

import { defineTool } from "../../tool/ports/tool-provider";
import type { ToolProvider } from "../../tool/ports/tool-provider";
import type { AssistResponseRegistry } from "../application/assist-response-registry";
import type { AssistSpeaker } from "../application/assist-speaker";
import { assistDeviceIdOf } from "../domain/assist-request";
import type {
	HomeAssistantRestPort,
	HomeAssistantServiceCall,
} from "../ports/home-assistant-api-port";
import { serviceCallSchema, toServiceCall } from "./service-call-input";

const speechSchema = z.string().trim().min(1).max(2_000);

const respondInputSchema = z.strictObject({
	request_id: z.uuid(),
	speech: speechSchema,
	actions: z.array(serviceCallSchema).min(1).max(10).optional(),
	continue_conversation: z.boolean().optional(),
});
const announceInputSchema = z.strictObject({ speech: speechSchema });

type HomeAssistantTools = Readonly<{
	rest: Pick<HomeAssistantRestPort, "callService">;
	speaker: Pick<AssistSpeaker, "announce">;
}>;

export function createAssistToolProvider(
	responses: Pick<AssistResponseRegistry, "respond">,
	// HAの接続を設定していなければ undefined。
	home: HomeAssistantTools | undefined,
): ToolProvider {
	const respond = defineTool({
		name: "assist_respond",
		description:
			"Answer an assist_request, and control devices in the same call. actions are Home Assistant service calls that run first, in order; once all of them succeed, speech is read aloud by the device and your run continues. If one fails, the rest are skipped, nothing is said, and the request keeps waiting for you, so answer again with what actually happened. request_id is the event id. Set continue_conversation to true when you asked something: the device then keeps listening without the wake word. Each request accepts one answer.",
		inputSchema: respondInputSchema,
		parseInput: (input) => ({
			requestId: input.request_id,
			speech: input.speech,
			actions: (input.actions ?? []).map((action) => toServiceCall(action, false)),
			continueConversation: input.continue_conversation ?? false,
		}),
		execute: async (input, execution) => {
			await responses.respond(
				input.requestId,
				{ speech: input.speech, continueConversation: input.continueConversation },
				async () => await runActions(home?.rest, input.actions, execution.signal),
			);
			return { request_id: input.requestId };
		},
		describeTarget: (input) => ({
			request_id: input.requestId,
			actions: input.actions.map(serviceNameOf),
		}),
	});
	if (home === undefined) {
		return Object.freeze({ definitions: Object.freeze([respond]), release: async () => {} });
	}
	const announce = defineTool({
		name: "assist_announce",
		description:
			"Say something through the voice device this conversation belongs to when no assist_request is waiting for an answer, such as the result of work you handed to a worker. It waits for the device to finish what it is saying or hearing, and returns when the speech has ended.",
		inputSchema: announceInputSchema,
		parseInput: (input) => input,
		execute: async (input, { origin, signal }) => {
			const deviceId =
				origin.kind === "conversation" ? assistDeviceIdOf(origin.session) : undefined;
			if (deviceId === undefined) {
				throw new Error("assist_announce works only in a conversation that belongs to a device.");
			}
			await home.speaker.announce(deviceId, input.speech, signal);
			return { spoken: true };
		},
		describeTarget: () => null,
	});
	return Object.freeze({
		definitions: Object.freeze([respond, announce]),
		release: async () => {},
	});
}

async function runActions(
	rest: HomeAssistantTools["rest"] | undefined,
	actions: readonly HomeAssistantServiceCall[],
	signal: AbortSignal,
): Promise<void> {
	if (actions.length === 0) return;
	if (rest === undefined) throw new Error("Home Assistant is not connected; actions cannot run.");
	const done: string[] = [];
	for (const action of actions) {
		try {
			await rest.callService(action, signal);
		} catch (error: unknown) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new Error(
				`${serviceNameOf(action)} failed: ${reason} Already done: ${done.length === 0 ? "nothing" : done.join(", ")}. Nothing was said, and the request is still waiting for assist_respond.`,
				{ cause: error },
			);
		}
		done.push(serviceNameOf(action));
	}
}

function serviceNameOf(action: HomeAssistantServiceCall): string {
	return `${action.domain}.${action.service}`;
}
