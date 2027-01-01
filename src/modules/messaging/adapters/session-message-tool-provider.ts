import { z } from "zod";

import { defineTool } from "../../tool/ports/tool-provider";
import type { ToolProvider } from "../../tool/ports/tool-provider";
import type { SessionMessenger } from "../application/session-messenger";
import { sessionAddressSchema } from "../domain/session-address";

const MAX_TEXT_LENGTH = 20_000;

const messageInputSchema = z.strictObject({
	to: sessionAddressSchema,
	text: z.string().trim().min(1).max(MAX_TEXT_LENGTH),
});

export function createSessionMessageToolProvider(
	messenger: Pick<SessionMessenger, "send">,
): ToolProvider {
	return Object.freeze({
		definitions: Object.freeze([
			defineTool({
				name: "session_message",
				description:
					"Send a message to another session: the conversation of a Discord channel, thread, or DM, the conversation of a home voice device, or a worker. It returns once the message is accepted; any answer arrives later as a new input. A message to a stopped worker makes it continue from its earlier conversation.",
				inputSchema: messageInputSchema,
				parseInput: (input) => input,
				execute: async (input, execution) => {
					await messenger.send(execution, input.to, input.text);
					return { accepted: true };
				},
				describeTarget: (input) => input.to,
			}),
		]),
		release: async () => {},
	});
}
