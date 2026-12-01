import { z } from "zod";

// GET /api/snapshot の応答のうち、ページが読む項目を定める。ページはこのスキーマで検証してから表示し、
// サーバーは応答の型がこのスキーマを満たすことを型検査で確かめる。日時はすべて ISO 8601 の文字列。

const errorRecordSchema = z.object({
	at: z.string(),
	message: z.string(),
});

const agentSchema = z.object({
	auth: z.enum(["ready", "auth_required", "missing"]),
	usage: z
		.object({
			fetchedAt: z.string(),
			limits: z
				.array(
					z.object({
						primary: z
							.object({
								usedPercent: z.number(),
								resetsAt: z.string().nullable(),
							})
							.nullable(),
					}),
				)
				.readonly(),
		})
		.nullable(),
	lastFailure: errorRecordSchema.nullable(),
});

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
	purpose: z.enum(["conversation", "session_memory"]).nullable(),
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

const minecraftSchema = z.object({
	taskId: z.string().nullable(),
	connection: z.enum(["idle", "connected", "reconnecting"]),
	world: z.string(),
	goal: z.object({ objective: z.string() }).nullable(),
	goalStatus: z
		.object({
			status: z.enum(["done", "in_progress", "stuck"]),
			probability: z.number(),
		})
		.nullable(),
	recentActions: z
		.array(
			z.object({
				action: z.string(),
				result: z.enum(["succeeded", "failed", "interrupted"]),
				detail: z.string(),
				at: z.string(),
			}),
		)
		.readonly(),
	recentEvents: z
		.array(
			z.object({
				type: z.enum(["goal_done", "goal_stuck", "reflex", "death", "disconnected", "interval"]),
				detail: z.string(),
				at: z.string(),
			}),
		)
		.readonly(),
	lastDecisionMs: z.number().nullable(),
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
	conversations: z.array(conversationSchema).readonly(),
	events: z.array(eventSchema).readonly(),
	tasks: z.object({
		maxConcurrent: z.number(),
		running: z.number(),
		tasks: z.array(taskSchema).readonly(),
	}),
	automation: automationSchema,
	homeAssistant: homeAssistantSchema.nullable(),
	minecraft: minecraftSchema.nullable(),
	workspace: workspaceSchema,
	activity: z.array(activityRecordSchema).readonly(),
});

export type SnapshotResponse = z.infer<typeof snapshotResponseSchema>;
