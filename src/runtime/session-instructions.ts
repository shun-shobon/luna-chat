import {
	DISCORD_CONVERSATION_INSTRUCTIONS,
	DISCORD_DELEGATION_INSTRUCTIONS,
} from "../modules/discord/discord-capability-instructions";
import { ASSIST_INSTRUCTIONS } from "../modules/home-assistant/home-assistant-instructions";
import { HTTP_RESPONSE_INSTRUCTIONS } from "../modules/http/http-instructions";
import {
	TASK_BOARD_INSTRUCTIONS,
	TASK_WORKER_INSTRUCTIONS,
} from "../modules/task/task-instructions";
import {
	EVENT_INSTRUCTIONS,
	LUNA_CONVERSATION_GUIDE,
	LUNA_CORE_INSTRUCTIONS,
	SESSION_END_INSTRUCTIONS,
} from "./developer-instructions";
import type { ConversationAudience, EventAudience } from "./session-audience";

const CONVERSATION_BASE = [
	LUNA_CORE_INSTRUCTIONS,
	LUNA_CONVERSATION_GUIDE,
	SESSION_END_INSTRUCTIONS,
];
const EVENT_BASE = [LUNA_CORE_INSTRUCTIONS, LUNA_CONVERSATION_GUIDE, EVENT_INSTRUCTIONS];

export const SESSION_DEVELOPER_INSTRUCTIONS: Readonly<{
	conversation: Readonly<Record<ConversationAudience, readonly string[]>>;
	event: Readonly<Record<EventAudience, readonly string[]>>;
	worker: readonly string[];
}> = {
	conversation: {
		discord: [...CONVERSATION_BASE, DISCORD_CONVERSATION_INSTRUCTIONS, TASK_BOARD_INSTRUCTIONS],
		http: [
			...CONVERSATION_BASE,
			DISCORD_DELEGATION_INSTRUCTIONS,
			TASK_BOARD_INSTRUCTIONS,
			HTTP_RESPONSE_INSTRUCTIONS,
		],
		assist: [
			...CONVERSATION_BASE,
			DISCORD_DELEGATION_INSTRUCTIONS,
			TASK_BOARD_INSTRUCTIONS,
			ASSIST_INSTRUCTIONS,
		],
		other: [...CONVERSATION_BASE, DISCORD_DELEGATION_INSTRUCTIONS, TASK_BOARD_INSTRUCTIONS],
	},
	event: {
		http: [
			...EVENT_BASE,
			DISCORD_DELEGATION_INSTRUCTIONS,
			TASK_BOARD_INSTRUCTIONS,
			HTTP_RESPONSE_INSTRUCTIONS,
		],
		other: [...EVENT_BASE, DISCORD_DELEGATION_INSTRUCTIONS, TASK_BOARD_INSTRUCTIONS],
	},
	worker: [TASK_WORKER_INSTRUCTIONS],
};
