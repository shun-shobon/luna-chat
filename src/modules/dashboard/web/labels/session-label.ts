import type { JsonObject, JsonValue } from "../../../../shared/json";
import type { ConversationName, ConversationNames } from "../api/snapshot-types";

const HTTP_PREFIX = "http:";
const ASSIST_PREFIX = "home_assistant:assist:";
const STATE_CHANGES_KEY = "home_assistant:state_changes";

function isJsonObject(value: JsonValue): value is JsonObject {
	return value != null && typeof value === "object" && !Array.isArray(value);
}

function readString(context: JsonObject, field: string): string | undefined {
	const value = context[field];
	return typeof value === "string" ? value : undefined;
}

function withIdentifier(label: string, identifier: string | undefined): string | undefined {
	return identifier === undefined ? undefined : `${label} ${identifier}`;
}

function conversationNameLabel(name: ConversationName): string {
	switch (name.kind) {
		case "guild_channel":
			return `#${name.channelName}（${name.guildName}）`;
		case "guild_thread": {
			const parent = name.parentChannelName == null ? "スレッド" : `#${name.parentChannelName} ›`;
			return `${parent} ${name.threadName}（${name.guildName}）`;
		}
		case "dm":
			return `DM ${name.userName}`;
		default: {
			const unexpected: never = name;
			throw new Error(`Unexpected conversation name: ${JSON.stringify(unexpected)}.`);
		}
	}
}

// 名前が分からないDiscordの会話は、文脈（DM・スレッド・チャンネル）のIDで表す。
function discordIdLabel(context: JsonObject): string | undefined {
	switch (readString(context, "kind")) {
		case "dm":
			return withIdentifier("DM", readString(context, "userId"));
		case "guild_thread":
			return withIdentifier("スレッド", readString(context, "threadId"));
		case "guild_channel":
			return withIdentifier("チャンネル", readString(context, "channelId"));
		default:
			return undefined;
	}
}

function assistLabel(key: string, context: JsonObject | undefined): string {
	const device = context === undefined ? undefined : readString(context, "device_name");
	const area = context === undefined ? undefined : readString(context, "area_name");
	const where = device ?? area ?? key.slice(ASSIST_PREFIX.length);
	return `Assist ${where}`;
}

// 会話セッションのキーと文脈から、人が読める名前を作る。どれにも当たらなければキーをそのまま返す。
// 出来事のように文脈が分からない場合は、context に null を渡す。
export function sessionLabel(key: string, context: JsonValue, names: ConversationNames): string {
	const name = names[key];
	if (name !== undefined) {
		return conversationNameLabel(name);
	}

	const contextObject = isJsonObject(context) ? context : undefined;

	const discord = contextObject === undefined ? undefined : discordIdLabel(contextObject);
	if (discord !== undefined) {
		return discord;
	}

	if (key.startsWith(HTTP_PREFIX)) {
		return `HTTP ${key.slice(HTTP_PREFIX.length)}`;
	}
	if (key === STATE_CHANGES_KEY) {
		return "Home Assistantの状態変化";
	}
	if (key.startsWith(ASSIST_PREFIX)) {
		return assistLabel(key, contextObject);
	}

	return key;
}
