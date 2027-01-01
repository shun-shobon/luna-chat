import { readFileSync } from "node:fs";

import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

import { SKILL_SESSIONS } from "../domain/skill";
import type { SkillSession } from "../domain/skill";

const LUNA_KEY_PREFIX = "luna-";
const SESSIONS_ERROR = `must be "all" or a list of ${SKILL_SESSIONS.join(", ")}`;

const frontmatterSchema = z.object({
	metadata: z.record(z.string(), z.unknown(), { error: "must be a map" }).nullish(),
});

// 書き間違いを無視すると、絞ったつもりのskillがすべてのセッションの一覧に載るため、知らないキーも拒む。
const lunaMetadataSchema = z.strictObject({
	"luna-sessions": z
		.union([z.literal("all"), z.array(z.enum(SKILL_SESSIONS)).min(1, { error: SESSIONS_ERROR })], {
			error: SESSIONS_ERROR,
		})
		.default("all"),
});

// SKILL.md の metadata から、skillを一覧に載せるセッションの種類を読む。
export function readSkillSessions(filePath: string): readonly SkillSession[] {
	const { frontmatter } = parseFrontmatter(readFileSync(filePath, "utf8"));
	const { metadata } = parseOrThrow(frontmatterSchema, frontmatter);
	const lunaEntries = Object.entries(metadata ?? {}).filter(([key]) =>
		key.startsWith(LUNA_KEY_PREFIX),
	);
	const sessions = parseOrThrow(lunaMetadataSchema, Object.fromEntries(lunaEntries))[
		"luna-sessions"
	];
	return sessions === "all" ? SKILL_SESSIONS : sessions;
}

// 問題の一覧で1行に収まるよう、Zodの失敗を短くまとめる。
function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
	const result = schema.safeParse(value);
	if (result.success) return result.data;
	throw new Error(
		result.error.issues.map((issue) => [...issue.path, issue.message].join(" ")).join("; "),
	);
}
