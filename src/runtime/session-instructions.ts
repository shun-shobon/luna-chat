import { SUBAGENT_INSTRUCTIONS } from "../modules/agent/subagent-instructions";
import {
	DISCORD_CONVERSATION_INSTRUCTIONS,
	DISCORD_REMOTE_INSTRUCTIONS,
} from "../modules/discord/discord-capability-instructions";
import { ASSIST_INSTRUCTIONS } from "../modules/home-assistant/home-assistant-instructions";
import { HTTP_RESPONSE_INSTRUCTIONS } from "../modules/http/http-instructions";
import {
	SESSION_MESSAGING_INSTRUCTIONS,
	UNREACHABLE_SESSION_INSTRUCTIONS,
	WORKER_INSTRUCTIONS,
} from "../modules/worker/worker-instructions";
import {
	CONVERSATION_RESUMED_INSTRUCTIONS,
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
		discord: [
			...CONVERSATION_BASE,
			CONVERSATION_RESUMED_INSTRUCTIONS,
			DISCORD_CONVERSATION_INSTRUCTIONS,
			SESSION_MESSAGING_INSTRUCTIONS,
			SUBAGENT_INSTRUCTIONS,
		],
		http: [
			...CONVERSATION_BASE,
			DISCORD_REMOTE_INSTRUCTIONS,
			SESSION_MESSAGING_INSTRUCTIONS,
			UNREACHABLE_SESSION_INSTRUCTIONS,
			HTTP_RESPONSE_INSTRUCTIONS,
		],
		// 声の速さで返すため、共通の指示も使わず、要ることだけを1つにまとめる。
		assist: [ASSIST_INSTRUCTIONS],
	},
	event: {
		http: [
			...EVENT_BASE,
			DISCORD_REMOTE_INSTRUCTIONS,
			SESSION_MESSAGING_INSTRUCTIONS,
			UNREACHABLE_SESSION_INSTRUCTIONS,
			HTTP_RESPONSE_INSTRUCTIONS,
		],
		other: [
			...EVENT_BASE,
			DISCORD_REMOTE_INSTRUCTIONS,
			SESSION_MESSAGING_INSTRUCTIONS,
			UNREACHABLE_SESSION_INSTRUCTIONS,
			SUBAGENT_INSTRUCTIONS,
		],
	},
	worker: [WORKER_INSTRUCTIONS, SUBAGENT_INSTRUCTIONS],
};
