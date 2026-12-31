import { z } from "zod";

import { jsonValueSchema } from "../../../shared/json";
import type { TriggerEvent, TriggerEventType } from "../../trigger/domain/trigger-event";
import { sourceEventType } from "./source";
import type { SourceDefinition } from "./source";

const SOURCE_FAILED_EVENT_TYPE = "luna.source.failed.v1";
const SOURCE_FAILED_EVENT_SOURCE = "luna/source";

export const SOURCE_FAILED_TRIGGER_EVENT: TriggerEventType = {
	type: SOURCE_FAILED_EVENT_TYPE,
	fields: ["source_id"],
};

const lineSchema = z.strictObject({
	event: z.string(),
	subject: z.string().refine((value) => value.trim().length > 0, "must not be blank"),
	fields: z.record(z.string(), z.string().nullable()),
	detail: jsonValueSchema.default(null),
	occurred_at: z.iso.datetime({ offset: true }).optional(),
});

type ParsedLine =
	| Readonly<{ status: "valid"; event: TriggerEvent }>
	| Readonly<{ status: "invalid"; reason: string }>;

export function parseSourceLine(
	definition: SourceDefinition,
	line: string,
	received: Readonly<{ id: string; at: Date }>,
): ParsedLine {
	let json: unknown;
	try {
		json = JSON.parse(line);
	} catch (error: unknown) {
		const detail = error instanceof Error ? error.message : String(error);
		return { status: "invalid", reason: `not JSON: ${detail}` };
	}
	const parsed = lineSchema.safeParse(json);
	if (!parsed.success) return { status: "invalid", reason: z.prettifyError(parsed.error) };

	const { event, subject, fields, detail, occurred_at: occurredAt } = parsed.data;
	const names = Object.hasOwn(definition.events, event) ? definition.events[event] : undefined;
	if (names === undefined) {
		const known = Object.keys(definition.events).join(", ");
		return { status: "invalid", reason: `unknown event ${event}; use one of ${known}` };
	}
	const unknown = Object.keys(fields).find((field) => !names.includes(field));
	if (unknown !== undefined) {
		return {
			status: "invalid",
			reason: `unknown field ${unknown}; use one of ${names.join(", ")}`,
		};
	}

	const complete = Object.fromEntries(names.map((name) => [name, fields[name] ?? null]));
	return {
		status: "valid",
		event: {
			event: {
				id: received.id,
				type: sourceEventType(definition, event),
				source: `source/${definition.id}`,
				subject,
				occurredAt: occurredAt ?? received.at.toISOString(),
				data: { fields: complete, detail },
			},
			fields: complete,
		},
	};
}

export function createSourceFailedEvent(
	input: Readonly<{ id: string; sourceId: string; reason: string; occurredAt: Date }>,
): TriggerEvent {
	return {
		event: {
			id: input.id,
			type: SOURCE_FAILED_EVENT_TYPE,
			source: SOURCE_FAILED_EVENT_SOURCE,
			subject: input.sourceId,
			occurredAt: input.occurredAt.toISOString(),
			data: { source_id: input.sourceId, reason: input.reason },
		},
		fields: { source_id: input.sourceId },
	};
}
