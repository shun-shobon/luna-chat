import { readFile } from "node:fs/promises";

import { parse } from "smol-toml";
import { z } from "zod";

import { hasErrorCode } from "../../../shared/error-code";
import type { SourceDefinition } from "../domain/source";
import type { SourceDefinitionPort } from "../ports/source-storage-port";

// 本体のイベントの種類の先頭に使っている名前。
const RESERVED_IDS: ReadonlySet<string> = new Set(["discord", "home_assistant", "luna", "system"]);
const MAX_INTERVAL_SECONDS = 86_400;

const name = z
	.string()
	.regex(
		/^[a-z][a-z0-9_]*$/u,
		"must start with a lowercase letter and contain only lowercase letters, digits, and _",
	);

const sourceSchema = z.strictObject({
	id: name.refine((id) => !RESERVED_IDS.has(id), "is reserved for built-in events"),
	command: z.string().refine((value) => value.trim().length > 0, "must not be blank"),
	interval_seconds: z.number().int().min(1).max(MAX_INTERVAL_SECONDS).optional(),
	events: z
		.record(name, z.array(name).min(1))
		.refine((events) => Object.keys(events).length > 0, "needs at least one event"),
});

const fileSchema = z.strictObject({ sources: z.array(sourceSchema).default([]) });

class SourceDefinitionError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "SourceDefinitionError";
	}
}

export class SourceDefinitionFile implements SourceDefinitionPort {
	constructor(private readonly path: string) {}

	async read(): Promise<readonly SourceDefinition[]> {
		let source: string;
		try {
			source = await readFile(this.path, "utf8");
		} catch (error: unknown) {
			if (hasErrorCode(error, "ENOENT")) return [];
			throw new SourceDefinitionError("sources.toml must be readable.", { cause: error });
		}
		return parseSources(source);
	}
}

export function parseSources(source: string): readonly SourceDefinition[] {
	let toml: unknown;
	try {
		toml = parse(source);
	} catch (error: unknown) {
		const detail = error instanceof Error ? error.message : String(error);
		throw new SourceDefinitionError(`sources.toml is invalid TOML: ${detail}`, { cause: error });
	}
	const file = fileSchema.safeParse(toml);
	if (!file.success) {
		throw new SourceDefinitionError(`sources.toml is invalid: ${z.prettifyError(file.error)}`);
	}

	const ids = new Set<string>();
	return file.data.sources.map(({ id, command, interval_seconds: intervalSeconds, events }) => {
		if (ids.has(id)) throw new SourceDefinitionError(`sources.toml has a duplicate id: ${id}`);
		ids.add(id);
		return { id, command, intervalSeconds: intervalSeconds ?? null, events };
	});
}
