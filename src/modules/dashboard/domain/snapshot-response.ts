import { z } from "zod";

// GET /api/snapshot の応答のうち、ページが読む項目を定める。ページはこのスキーマで検証してから表示し、
// サーバーは応答の型がこのスキーマを満たすことを型検査で確かめる。日時はすべて ISO 8601 の文字列。

const errorRecordSchema = z.object({
	at: z.string(),
	message: z.string(),
});

const usageWindowSchema = z.object({
	usedPercent: z.number(),
	windowMinutes: z.number(),
	resetsAt: z.string().nullable(),
});

const providerUsageSchema = z.object({
	provider: z.enum(["openai-codex", "claude-code", "antigravity"]),
	usage: z
		.discriminatedUnion("status", [
			z.object({
				status: z.literal("available"),
				fetchedAt: z.string(),
				planType: z.string().nullable(),
				limits: z
					.array(
						z.object({
							name: z.string().nullable(),
							windows: z.array(usageWindowSchema).readonly(),
						}),
					)
					.readonly(),
			}),
			z.object({
				status: z.literal("unavailable"),
				reason: z.enum(["not_installed", "logged_out", "no_plan_limits"]),
			}),
		])
		.nullable(),
	lastError: errorRecordSchema.nullable(),
});

const subagentSchema = z.object({
	id: z.string(),
	agent: z.enum(["explore", "general"]),
	title: z.string(),
	parentLabel: z.string(),
	model: z.object({ provider: z.string(), model: z.string(), thinking: z.string() }),
	startedAt: z.string(),
	toolCalls: z.record(z.string(), z.number()),
	lastTool: z.string().nullable(),
});

const agentSchema = z.object({
	auth: z.enum(["ready", "auth_required", "missing"]),
	usage: z.array(providerUsageSchema).readonly(),
	subagents: z.array(subagentSchema).readonly(),
	lastFailure: errorRecordSchema.nullable(),
});

const conversationNameSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("guild_channel"), guildName: z.string(), channelName: z.string() }),
	z.object({
		kind: z.literal("guild_thread"),
		guildName: z.string(),
		parentChannelName: z.string().nullable(),
		threadName: z.string(),
	}),
	z.object({ kind: z.literal("dm"), userName: z.string() }),
]);

const conversationSchema = z.object({
	key: z.string(),
	context: z.json(),
	phase: z.enum([
		"collecting",
		"opening",
		"running",
		"retry_wait",
		"compacting",
		"idle",
		"closing",
	]),
	phaseSince: z.string(),
	purpose: z.enum(["conversation", "memory_checkpoint", "session_memory"]).nullable(),
	queuedEvents: z.number(),
	retries: z.number(),
	idleDeadlineAt: z.string().nullable(),
	modelSettings: z.object({ model: z.string(), thinking: z.string() }).nullable(),
	sessionId: z.string().nullable(),
});

const eventSchema = z.object({
	eventId: z.string(),
	eventSource: z.string(),
	eventType: z.string(),
	phase: z.enum(["opening", "running", "retry_wait", "compacting"]),
	startedAt: z.string(),
	subject: z.string().nullable(),
	sessionId: z.string().nullable(),
});

const sessionPartySchema = z.object({ label: z.string() });

const workerMessageSchema = z.object({
	id: z.string(),
	from: sessionPartySchema,
	to: sessionPartySchema,
	text: z.string(),
	sentAt: z.string(),
	deliveredAt: z.string().nullable(),
});

const workerSchema = z.object({
	id: z.string(),
	title: z.string(),
	instructions: z.string(),
	worker: z.object({ name: z.string() }),
	startedBy: sessionPartySchema,
	running: z.boolean(),
	createdAt: z.string(),
	updatedAt: z.string(),
	messages: z.array(workerMessageSchema).readonly(),
	lastStop: z
		.object({
			at: z.string(),
			reason: z.enum(["finished", "run_failed", "interrupted", "stopped"]),
			detail: z.string().nullable(),
			lastText: z.string().nullable(),
			by: z.string().nullable(),
		})
		.nullable(),
});

const automationSchema = z.object({
	heartbeat: z.object({
		enabled: z.boolean(),
		nextFireAt: z.string().nullable(),
	}),
	memoryMaintenance: z.object({
		cron: z.string(),
		enabled: z.boolean(),
		nextFireAt: z.string().nullable(),
	}),
	schedule: z
		.array(
			z.object({
				id: z.string(),
				kind: z.enum(["recurring", "one_shot"]),
				cron: z.string().nullable(),
				check: z.string().nullable(),
				nextFireAt: z.string().nullable(),
				prompt: z.string(),
			}),
		)
		.readonly(),
});

const triggerBoardSchema = z.object({
	error: z.string().nullable(),
	triggers: z
		.array(
			z.object({
				id: z.string(),
				on: z.string(),
				memo: z.string(),
				expiresAt: z.string().nullable(),
				status: z.enum(["waiting", "done", "expired"]),
				problem: z.string().nullable(),
				fires: z.number(),
				lastFiredAt: z.string().nullable(),
				definition: z.record(z.string(), z.json()),
			}),
		)
		.readonly(),
});

const sourceBoardSchema = z.object({
	error: z.string().nullable(),
	sources: z
		.array(
			z.object({
				id: z.string(),
				command: z.string(),
				intervalSeconds: z.number().nullable(),
				eventTypes: z.array(z.string()).readonly(),
				status: z.enum(["running", "waiting"]),
				startedAt: z.string().nullable(),
				nextRunAt: z.string().nullable(),
				consecutiveFailures: z.number(),
				lastFailure: z.object({ at: z.string(), reason: z.string() }).nullable(),
				lastInvalidLine: z.object({ at: z.string(), reason: z.string() }).nullable(),
				lastEvent: z.object({ at: z.string(), type: z.string(), subject: z.string() }).nullable(),
			}),
		)
		.readonly(),
});

const homeAssistantSchema = z.object({
	connection: z.object({
		phase: z.enum(["connecting", "connected", "waiting_retry"]),
		phaseSince: z.string(),
		nextRetryAt: z.string().nullable(),
		lastError: errorRecordSchema.nullable(),
	}),
});

const workspaceSchema = z.object({
	disk: z.object({
		totalBytes: z.number(),
		freeBytes: z.number(),
	}),
	trash: z
		.array(
			z.object({
				date: z.string(),
				deleteOn: z.string(),
				entries: z.array(z.string()).readonly(),
			}),
		)
		.readonly(),
});

const skillLibrarySchema = z.object({
	skills: z
		.array(
			z.object({
				name: z.string(),
				description: z.string(),
				source: z.enum(["workspace", "user", "builtin"]),
				sessions: z.array(z.enum(["conversation", "event", "worker", "subagent"])).readonly(),
				filePath: z.string(),
				usage: z.object({ lastUsedAt: z.string(), uses: z.number() }).nullable(),
			}),
		)
		.readonly(),
	problems: z.array(z.string()).readonly(),
});

const activityRecordSchema = z.object({
	seq: z.number(),
	timestamp: z.string(),
	level: z.enum(["trace", "debug", "info", "warn", "error"]),
	event: z.string(),
	context: z.object({
		conversationSession: z.string().optional(),
		eventId: z.string().optional(),
		jobId: z.string().optional(),
		workerId: z.string().optional(),
	}),
	details: z.string().nullable(),
	payload: z.string().nullable(),
});

export const snapshotResponseSchema = z.object({
	startedAt: z.string(),
	agent: agentSchema,
	// 会話セッションのキーごとの名前。名前が分からない会話は含まない。
	conversationNames: z.record(z.string(), conversationNameSchema),
	conversations: z.array(conversationSchema).readonly(),
	events: z.array(eventSchema).readonly(),
	workers: z.object({
		running: z.number(),
		workers: z.array(workerSchema).readonly(),
	}),
	automation: automationSchema,
	triggers: triggerBoardSchema,
	sources: sourceBoardSchema,
	homeAssistant: homeAssistantSchema.nullable(),
	skills: skillLibrarySchema,
	workspace: workspaceSchema,
	activity: z.array(activityRecordSchema).readonly(),
});

export type SnapshotResponse = z.infer<typeof snapshotResponseSchema>;
