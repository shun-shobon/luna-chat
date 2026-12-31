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

const agentSchema = z.object({
	auth: z.enum(["ready", "auth_required", "missing"]),
	usage: z.array(providerUsageSchema).readonly(),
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
	phase: z.enum(["collecting", "opening", "running", "retry_wait", "idle", "closing"]),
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
	phase: z.enum(["opening", "running", "retry_wait"]),
	startedAt: z.string(),
	subject: z.string().nullable(),
	sessionId: z.string().nullable(),
});

const taskOriginSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("conversation"),
		session: z.object({ key: z.string(), context: z.json() }),
	}),
	z.object({
		kind: z.literal("event"),
		eventType: z.string(),
	}),
]);

const taskReportSchema = z.object({
	seq: z.number(),
	kind: z.enum(["progress", "milestone", "question", "result", "failure"]),
	summary: z.string(),
	artifacts: z.array(z.string()).readonly(),
	reportedAt: z.string(),
	deliveredAt: z.string().nullable(),
});

const taskMessageSchema = z.object({
	id: z.string(),
	text: z.string(),
	receivedAt: z.string(),
	deliveredAt: z.string().nullable(),
});

const taskSchema = z.object({
	id: z.string(),
	title: z.string(),
	instructions: z.string(),
	worker: z.object({ name: z.string() }),
	origin: taskOriginSchema,
	private: z.boolean(),
	status: z.enum(["queued", "running", "waiting_input", "completed", "failed", "cancelled"]),
	attempts: z.number(),
	createdAt: z.string(),
	updatedAt: z.string(),
	reports: z.array(taskReportSchema).readonly(),
	messages: z.array(taskMessageSchema).readonly(),
	outcome: z.string().nullable(),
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

const watchConfigSchema = z.discriminatedUnion("status", [
	z.object({ status: z.literal("missing") }),
	z.object({
		status: z.literal("valid"),
		config: z.object({
			watch: z.array(z.string()).readonly(),
			ignore: z.array(z.string()).readonly(),
			cooldownSeconds: z.number(),
		}),
	}),
	z.object({ status: z.literal("invalid"), error: z.string() }),
]);

const homeAssistantSchema = z.object({
	connection: z.object({
		phase: z.enum(["connecting", "connected", "waiting_retry"]),
		phaseSince: z.string(),
		nextRetryAt: z.string().nullable(),
		lastError: errorRecordSchema.nullable(),
	}),
	watchConfig: watchConfigSchema,
	triggered: z.object({
		count: z.number(),
		lastAt: z.string().nullable(),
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
		taskId: z.string().optional(),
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
	tasks: z.object({
		running: z.number(),
		tasks: z.array(taskSchema).readonly(),
	}),
	automation: automationSchema,
	homeAssistant: homeAssistantSchema.nullable(),
	skills: skillLibrarySchema,
	workspace: workspaceSchema,
	activity: z.array(activityRecordSchema).readonly(),
});

export type SnapshotResponse = z.infer<typeof snapshotResponseSchema>;
