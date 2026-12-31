import type { AgentInputMessage } from "../../agent/ports/outbound/agent-session-port";
import type { LunaEvent } from "../domain/luna-event";

const MESSAGE_KIND_BY_EVENT_TYPE: Readonly<Record<string, string>> = {
	"discord.message.created.v1": "discord_message",
	"discord.message.edited.v1": "discord_message_edited",
	"discord.message.deleted.v1": "discord_message_deleted",
	"discord.reaction.added.v1": "discord_reaction_added",
	"discord.reaction.removed.v1": "discord_reaction_removed",
	"luna.session.message.v1": "session_message",
	"luna.session.stopped.v1": "session_stopped",
	"system.heartbeat.fired.v1": "heartbeat",
	"system.schedule.fired.v1": "schedule",
	"system.memory_maintenance.fired.v1": "memory_maintenance",
	"luna.trigger.fired.v1": "trigger",
	"luna.conversation.resumed.v1": "conversation_resumed",
	"home_assistant.assist.requested.v1": "assist_request",
	"discord.voice.utterance.v1": "voice_utterance",
	"discord.voice.delegated.v1": "voice_delegation",
	"discord.voice.transcript.v1": "voice_transcript",
};

export function toEventMessage(event: LunaEvent): AgentInputMessage {
	return {
		kind:
			MESSAGE_KIND_BY_EVENT_TYPE[event.type] ??
			(event.source === "http" ? "http_request" : "event"),
		text: JSON.stringify(event),
	};
}
