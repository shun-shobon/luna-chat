import { DISCORD_EVENT_SOURCE } from "../modules/discord/domain/discord-event";
import { isAssistSession } from "../modules/home-assistant/domain/assist-request";
import { STATE_CHANGES_SESSION } from "../modules/home-assistant/domain/home-assistant-event";
import { HTTP_EVENT_SOURCE } from "../modules/http/domain/http-event";
import type { ToolOrigin } from "../modules/tool/domain/tool";

export type ConversationAudience = "discord" | "http" | "assist" | "other";
export type EventAudience = "http" | "other";

export type SessionAudience =
	| Readonly<{ kind: "conversation"; audience: ConversationAudience }>
	| Readonly<{ kind: "event"; audience: EventAudience }>
	| Readonly<{ kind: "worker" }>;

export function sessionAudienceOf(origin: ToolOrigin): SessionAudience {
	if (origin.kind === "worker") return { kind: "worker" };
	if (origin.kind === "event") {
		return { kind: "event", audience: origin.eventSource === HTTP_EVENT_SOURCE ? "http" : "other" };
	}
	const { session } = origin;
	if (session.source === DISCORD_EVENT_SOURCE) return { kind: "conversation", audience: "discord" };
	if (session.source === HTTP_EVENT_SOURCE) return { kind: "conversation", audience: "http" };
	if (isAssistSession(session)) return { kind: "conversation", audience: "assist" };
	if (session.key === STATE_CHANGES_SESSION.key) return { kind: "conversation", audience: "other" };
	// 知らない会話に推測でツールを渡すと、書き込めてはいけない場所へ書き込めてしまう。
	throw new Error(`Unknown conversation session: ${session.key}`);
}
