import { readFile } from "node:fs/promises";

import { parse } from "smol-toml";
import { z } from "zod";

import { hasErrorCode } from "../../../shared/error-code";
import { jsonObjectSchema } from "../../../shared/json";
import { sessionAddressSchema } from "../../messaging/domain/session-address";
import type { FieldCondition, Trigger } from "../domain/trigger";
import type { TriggerDefinitionPort } from "../ports/trigger-storage-port";

// 既定値と長さの上限は docs/triggers.md で定めたもの。
const DEFAULT_COOLDOWN_SECONDS = 30;
const MAX_TEXT_LENGTH = 20_000;

const nonBlank = z.string().refine((value) => value.trim().length > 0, "must not be blank");
const memoText = nonBlank.max(MAX_TEXT_LENGTH);
const oneOrMore = z.union([z.string().transform((value) => [value]), z.array(z.string()).min(1)]);
const parts = z.union([nonBlank.transform((value) => [value]), z.array(nonBlank).min(1)]);

const conditionSchema = z.union([
	oneOrMore.transform((values): FieldCondition => ({ kind: "equals", values })),
	z
		.strictObject({ contains: parts })
		.transform(({ contains }): FieldCondition => ({ kind: "contains", values: contains })),
	z
		.strictObject({ matches: parts })
		.transform(({ matches }): FieldCondition => ({ kind: "matches", values: matches })),
]);
const conditionsSchema = z
	.record(z.string(), conditionSchema)
	.refine((conditions) => Object.keys(conditions).length > 0, "needs at least one condition");

const triggerSchema = z.strictObject({
	id: nonBlank,
	on: z.string(),
	where: conditionsSchema,
	unless: conditionsSchema.optional(),
	to: z
		.discriminatedUnion("kind", [
			...sessionAddressSchema.options,
			z.strictObject({ kind: z.literal("new") }),
		])
		.optional(),
	memo: memoText,
	cooldown_seconds: z.number().int().nonnegative().default(DEFAULT_COOLDOWN_SECONDS),
	once: z.boolean().default(false),
	expires_at: z.iso.datetime({ offset: true }).optional(),
	on_expire: memoText.optional(),
});

const fileSchema = z.strictObject({ triggers: z.array(z.unknown()).default([]) });

class TriggerDefinitionError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "TriggerDefinitionError";
	}
}

export class TriggerDefinitionFile implements TriggerDefinitionPort {
	constructor(
		private readonly path: string,
		// 受け付けた会話が決まり、届け先を省略できるイベントの種類。
		private readonly receivableTypes: readonly string[],
	) {}

	async read(): Promise<readonly Trigger[]> {
		let source: string;
		try {
			source = await readFile(this.path, "utf8");
		} catch (error: unknown) {
			if (hasErrorCode(error, "ENOENT")) return [];
			throw new TriggerDefinitionError("triggers.toml must be readable.", { cause: error });
		}
		return parseTriggers(source, this.receivableTypes);
	}
}

export function parseTriggers(
	source: string,
	receivableTypes: readonly string[],
): readonly Trigger[] {
	let toml: unknown;
	try {
		toml = parse(source);
	} catch (error: unknown) {
		const detail = error instanceof Error ? error.message : String(error);
		throw new TriggerDefinitionError(`triggers.toml is invalid TOML: ${detail}`, { cause: error });
	}

	const file = fileSchema.safeParse(toml);
	if (!file.success) {
		throw new TriggerDefinitionError(`triggers.toml is invalid: ${z.prettifyError(file.error)}`);
	}
	const ids = new Set<string>();
	return file.data.triggers.map((entry, index) => {
		const trigger = parseTrigger(entry, index, receivableTypes);
		if (ids.has(trigger.id)) {
			throw new TriggerDefinitionError(`triggers.toml has a duplicate id: ${trigger.id}`);
		}
		ids.add(trigger.id);
		return trigger;
	});
}

function parseTrigger(entry: unknown, index: number, receivableTypes: readonly string[]): Trigger {
	const parsed = triggerSchema
		.superRefine((trigger, context) => {
			const report = (path: string, message: string): void => {
				context.addIssue({ code: "custom", message, path: [path] });
			};
			if (trigger.to === undefined && !receivableTypes.includes(trigger.on)) {
				report("to", `is required for ${trigger.on}`);
			}
			if (trigger.once && trigger.expires_at === undefined) {
				report("expires_at", "is required when once is true");
			}
			if (trigger.on_expire !== undefined) {
				if (trigger.to === undefined) report("to", "is required for on_expire");
				if (trigger.expires_at === undefined) report("expires_at", "is required for on_expire");
			}
		})
		.safeParse(entry);
	if (!parsed.success) {
		throw new TriggerDefinitionError(
			`triggers.toml is invalid at ${nameOf(entry, index)}: ${z.prettifyError(parsed.error)}`,
		);
	}

	const { data } = parsed;
	return {
		id: data.id,
		on: data.on,
		where: data.where,
		unless: data.unless,
		to: data.to,
		memo: data.memo,
		cooldownSeconds: data.cooldown_seconds,
		once: data.once,
		expiresAt: data.expires_at ?? null,
		onExpire: data.on_expire ?? null,
		definition: jsonObjectSchema.parse(entry),
	};
}

function nameOf(entry: unknown, index: number): string {
	const named = z.looseObject({ id: z.string() }).safeParse(entry);
	return named.success ? named.data.id : `triggers[${String(index)}]`;
}
