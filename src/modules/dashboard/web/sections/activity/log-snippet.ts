import type { ActivityRecord } from "../../api/snapshot-types";

type JsonRecord = Readonly<Record<string, unknown>>;

const TEXT_FIELDS = ["content", "summary", "brief", "title", "text", "prompt"] as const;

function parseJsonText(text: string | null): unknown {
	if (text == null) {
		return undefined;
	}

	try {
		return JSON.parse(text);
	} catch {
		// ログは4000文字で切り詰めるため、JSONとして読めない本文もある。その場合は要約を作らない。
		return undefined;
	}
}

function isRecord(value: unknown): value is JsonRecord {
	return value != null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

function pickText(value: unknown): string | undefined {
	if (!isRecord(value)) {
		return undefined;
	}

	for (const field of TEXT_FIELDS) {
		const text = nonEmptyString(value[field]);
		if (text !== undefined) {
			return text;
		}
	}

	return undefined;
}

function acceptedMessageSnippet(payload: JsonRecord): string {
	const author = isRecord(payload["author"]) ? payload["author"] : undefined;
	const authorName =
		nonEmptyString(author?.["displayName"]) ?? nonEmptyString(author?.["username"]) ?? "";
	const content = nonEmptyString(payload["content"]) ?? "（本文なし）";

	return `${authorName}: ${content}`;
}

function itemsSnippet(items: readonly unknown[]): string | undefined {
	const summaries: string[] = [];

	for (const item of items) {
		if (!isRecord(item)) {
			continue;
		}

		const name = nonEmptyString(item["type"]) ?? "";
		const text =
			pickText(item["input"]) ?? pickText(item["value"]) ?? nonEmptyString(item["error"]);
		const summary = text === undefined ? name : `${name} ${text}`;

		if (summary !== "") {
			summaries.push(summary);
		}
	}

	return summaries.length > 0 ? summaries.join(" / ") : undefined;
}

function errorMessage(details: JsonRecord): string | undefined {
	const error = details["error"];

	if (isRecord(error)) {
		return nonEmptyString(error["message"]);
	}

	return nonEmptyString(error);
}

function primitiveFields(details: JsonRecord): string {
	return Object.entries(details)
		.filter(([, value]) => value != null && typeof value !== "object")
		.map(([key, value]) => `${key}=${String(value)}`)
		.join(" ");
}

export function logSnippet(record: ActivityRecord): string {
	const payload = parseJsonText(record.payload);
	const details = parseJsonText(record.details);

	if (record.event === "conversation.message_accepted" && isRecord(payload)) {
		return acceptedMessageSnippet(payload);
	}

	if (Array.isArray(payload)) {
		const items = itemsSnippet(payload);
		if (items !== undefined) {
			return items;
		}
	}

	if (isRecord(details)) {
		return errorMessage(details) ?? pickText(payload) ?? primitiveFields(details);
	}

	return pickText(payload) ?? "";
}
