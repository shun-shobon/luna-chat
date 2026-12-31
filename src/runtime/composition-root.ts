import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { resolve } from "node:path";

import type { Models } from "@earendil-works/pi-ai";
import type { Client } from "discord.js";

import { PiModelStreams } from "../modules/agent/adapters/outbound/pi/pi-model-stream";
import type { ModelSelection } from "../modules/agent/ports/outbound/agent-session-port";
import { ChildProcessCheckRunner } from "../modules/automation/adapters/child-process-check-runner";
import {
	randomIntegerInclusive,
	SystemAutomationClock,
} from "../modules/automation/adapters/system-clock";
import { AutomationService } from "../modules/automation/application/automation-service";
import { HeartbeatController } from "../modules/automation/application/heartbeat-controller";
import { MemoryMaintenanceController } from "../modules/automation/application/memory-maintenance-controller";
import { RetentionCleaner } from "../modules/automation/application/retention-cleaner";
import { ScheduleController } from "../modules/automation/application/schedule-controller";
import type { AutomationWorkspacePort } from "../modules/automation/ports/automation-workspace-port";
import { MemoryFileViews } from "../modules/conversation/adapters/memory-file-views";
import { ConversationCoordinator } from "../modules/conversation/application/conversation-coordinator";
import type { AcceptedConversationEvent } from "../modules/conversation/domain/conversation-session";
import { SessionTokenUsage } from "../modules/dashboard/adapters/session-token-usage";
import { SessionUsageFile } from "../modules/dashboard/adapters/session-usage-file";
import { DashboardService } from "../modules/dashboard/application/dashboard-service";
import { DiscordActionAdapter } from "../modules/discord/adapters/discord-action-adapter";
import {
	createDiscordCommandClient,
	DiscordCommandAdapter,
} from "../modules/discord/adapters/discord-command-adapter";
import { DiscordConversationController } from "../modules/discord/adapters/discord-conversation-controller";
import { DiscordConversationDelegation } from "../modules/discord/adapters/discord-conversation-delegation";
import { DiscordConversationHistory } from "../modules/discord/adapters/discord-conversation-history";
import {
	createDiscordNameClient,
	DiscordConversationNames,
} from "../modules/discord/adapters/discord-conversation-names";
import { DiscordGatewayAdapter } from "../modules/discord/adapters/discord-gateway-adapter";
import {
	createDiscordReadClient,
	DiscordReadAdapter,
} from "../modules/discord/adapters/discord-read-adapter";
import {
	createConversationDelegationToolProvider,
	createDiscordReadToolProvider,
	createDiscordWriteToolProvider,
} from "../modules/discord/adapters/discord-tool-provider";
import { resolveSendFile } from "../modules/discord/adapters/filesystem-send-file-resolver";
import {
	createDiscordConversationSession,
	isDiscordConversationSession,
	isDiscordGuildSession,
} from "../modules/discord/domain/discord-event";
import { discordIdSchema } from "../modules/discord/domain/discord-id";
import { EventExecutor } from "../modules/event/application/event-executor";
import { registerAssistRoute } from "../modules/home-assistant/adapters/assist-route";
import { createAssistToolProvider } from "../modules/home-assistant/adapters/assist-tool-provider";
import {
	createNodeHomeAssistantSocket,
	HomeAssistantConnection,
} from "../modules/home-assistant/adapters/home-assistant-connection";
import { HomeAssistantRegistry } from "../modules/home-assistant/adapters/home-assistant-registry";
import { HomeAssistantRestClient } from "../modules/home-assistant/adapters/home-assistant-rest-client";
import { createHomeAssistantToolProvider } from "../modules/home-assistant/adapters/home-assistant-tool-provider";
import { WatchConfigFile } from "../modules/home-assistant/adapters/watch-config-file";
import { AssistResponseRegistry } from "../modules/home-assistant/application/assist-response-registry";
import { AssistService } from "../modules/home-assistant/application/assist-service";
import { StateChangeWatcher } from "../modules/home-assistant/application/state-change-watcher";
import {
	HOME_ASSISTANT_EVENT_SOURCE,
	ASSIST_REQUESTED_EVENT_TYPE,
} from "../modules/home-assistant/domain/home-assistant-event";
import { createHttpResponseToolProvider } from "../modules/http/adapters/http-response-tool-provider";
import { HttpEventService } from "../modules/http/application/http-event-service";
import { HttpResponseRegistry } from "../modules/http/application/http-response-registry";
import { HTTP_EVENT_SOURCE } from "../modules/http/domain/http-event";
import { IntentFileStore } from "../modules/intent/adapters/intent-file-store";
import { IntentMatcher } from "../modules/intent/application/intent-matcher";
import { createPinoLogger } from "../modules/observability/adapters/pino-logger";
import { RecentLogBuffer } from "../modules/observability/adapters/recent-log-buffer";
import type { LoggerPort } from "../modules/observability/ports/logger-port";
import { createLoadSkillTool } from "../modules/skill/adapters/load-skill-tool";
import { SkillLibrary } from "../modules/skill/adapters/skill-library";
import { SkillUsageStore } from "../modules/skill/adapters/skill-usage-store";
import { formatSkillList } from "../modules/skill/domain/skill";
import { JsonFileTaskStore } from "../modules/task/adapters/json-file-task-store";
import {
	createTaskBoardToolProvider,
	createTaskReportToolProvider,
} from "../modules/task/adapters/task-tool-provider";
import { TaskService } from "../modules/task/application/task-service";
import { createWaitToolProvider } from "../modules/tool/adapters/wait-tool-provider";
import { DiscordVoiceGateway } from "../modules/voice/adapters/discord-voice-gateway";
import { PiVoiceClassifier } from "../modules/voice/adapters/pi-voice-classifier";
import {
	SpeechCppListener,
	createNodeSpeechSocket,
} from "../modules/voice/adapters/speech-cpp-listener";
import { SpeechCppSynthesizer } from "../modules/voice/adapters/speech-cpp-synthesizer";
import { createVoiceToolProvider } from "../modules/voice/adapters/voice-tool-provider";
import { VoiceChannelService } from "../modules/voice/application/voice-channel-service";
import { DELEGATE_TOOL, VoiceResponder } from "../modules/voice/application/voice-responder";
import {
	VOICE_DELEGATED_EVENT_TYPE,
	VOICE_TRANSCRIPT_EVENT_TYPE,
	VOICE_UTTERANCE_EVENT_TYPE,
} from "../modules/voice/domain/voice-event";
import { voiceFrontInstructions } from "../modules/voice/voice-front-instructions";
import { AllowedChannelSettings } from "../modules/workspace/adapters/allowed-channel-settings";
import { initializeWorkspace } from "../modules/workspace/adapters/initialize-workspace";
import {
	readWorkspaceSchedule,
	removeWorkspaceScheduleJob,
} from "../modules/workspace/adapters/schedule-toml";
import { WorkspaceConfigStore } from "../modules/workspace/adapters/workspace-config-store";
import {
	TRASH_RETENTION_DAYS,
	WorkspaceTrash,
} from "../modules/workspace/adapters/workspace-trash";
import {
	readHeartbeatContext,
	readWorkspaceBaseInstructions,
} from "../modules/workspace/application/workspace-instructions";
import type { VoiceSetting, WorkspaceConfig } from "../modules/workspace/domain/workspace-config";
import {
	createChatGptBackend,
	modelSelectionsOf,
	createPiAgentRuntime,
	createSkillCatalog,
	createUsagePollers,
	validateModelSelections,
	workerCatalogOf,
} from "./agent-runtime";
import type { SkillDirectories } from "./agent-runtime";
import type { RuntimeAdapters } from "./runtime-adapters";
import { readRuntimeEnvironment } from "./runtime-environment";
import { buildSystemPrompt, createSessionFactory } from "./session-factory";
import { createSessionProfiles } from "./session-profiles";

const MEMORY_CHECKPOINT_INTERVAL_MS = 30 * 60_000;
const MEMORY_CHECKPOINT_IDLE_MS = 5 * 60_000;
const SCHEDULE_RELOAD_DEBOUNCE_MS = 250;
const CONFIG_RELOAD_DEBOUNCE_MS = 250;
const SCHEDULE_CHECK_TIMEOUT_MS = 120_000;
const SCHEDULE_CHECK_KILL_GRACE_MS = 5_000;
const RECENT_LOG_CAPACITY = 500;
const TRASH_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RECENT_LOG_MAX_FIELD_LENGTH = 4_000;
const VOICE_EMPTY_JOIN_WAIT_MS = 60_000;
// 声の返事は待てないので、会話のリクエストより短く打ち切る。
const VOICE_FRONT_TIMEOUT_MS = 30_000;
// 判定を待つ間もエージェントは小さな声で話し続ける。これを超えたら割り込みとして扱う。
const VOICE_CLASSIFIER_TIMEOUT_MS = 3_000;
// 1文の合成。別のホストのTTSが落ちている時に、返事を長く止めないため。
const VOICE_TTS_TIMEOUT_MS = 15_000;

interface LunaApplication {
	shutdown(): Promise<void>;
}

export async function startLunaApplication(
	options: Readonly<{
		adapters: RuntimeAdapters;
		startupSignal?: AbortSignal;
		templatesDir: string;
		dashboardAssetsDir: string;
		skillDirectories: SkillDirectories;
	}>,
): Promise<LunaApplication> {
	const { adapters } = options;
	options.startupSignal?.throwIfAborted();
	const startedAt = new Date();
	const environment = readRuntimeEnvironment(process.env);
	const workspace = await initializeWorkspace({
		lunaHome: environment.lunaHome,
		templatesDir: options.templatesDir,
	});
	const recentLogs = new RecentLogBuffer({
		capacity: RECENT_LOG_CAPACITY,
		maxFieldLength: RECENT_LOG_MAX_FIELD_LENGTH,
		now: () => new Date(),
	});
	const logger = createPinoLogger({
		level: environment.logLevel,
		onEntry: (entry) => recentLogs.record(entry),
	});
	// [voice] とDiscordの接続は再起動まで起動時の設定（workspace.config）で動く。ほかは config.current を使う時に読む。
	const config = new WorkspaceConfigStore({
		initial: workspace.config,
		logger,
		path: workspace.configPath,
		reloadDebounceMs: CONFIG_RELOAD_DEBOUNCE_MS,
		watcher: adapters.createFileWatcher(workspace.configPath),
	});
	const allowedChannels = new AllowedChannelSettings(config);
	const client = adapters.createDiscordClient({ voice: workspace.config.voice !== undefined });
	const actionAdapter = new DiscordActionAdapter(client, resolveSendFile);
	let conversation: ConversationCoordinator | undefined;
	const delegation = new DiscordConversationDelegation(client, {
		accept: (input) => conversation?.accept(input) ?? false,
		allowDm: () => config.current.discord.allowDm,
		createId: randomUUID,
		now: () => new Date(),
	});
	const httpResponses = new HttpResponseRegistry();
	const assistResponses = new AssistResponseRegistry();
	const homeAssistant =
		environment.homeAssistant === undefined
			? undefined
			: createHomeAssistant({
					...environment.homeAssistant,
					accept: (input) => conversation?.accept(input) ?? false,
					logger,
					watchConfigPath: resolve(workspace.workspaceDir, "home-assistant.toml"),
				});
	let tasks: TaskService | undefined;
	const taskBoard = {
		cancel: async (...input: Parameters<TaskService["cancel"]>) =>
			await requireTasks(tasks).cancel(...input),
		create: async (...input: Parameters<TaskService["create"]>) =>
			await requireTasks(tasks).create(...input),
		message: async (...input: Parameters<TaskService["message"]>) =>
			await requireTasks(tasks).message(...input),
		report: async (...input: Parameters<TaskService["report"]>) =>
			await requireTasks(tasks).report(...input),
		search: (...input: Parameters<TaskService["search"]>) =>
			Promise.resolve(requireTasks(tasks).search(...input)),
		show: (...input: Parameters<TaskService["show"]>) =>
			Promise.resolve(requireTasks(tasks).show(...input)),
	};
	const models = adapters.createAgentModels(workspace.lunaHomeDir);
	const voice =
		workspace.config.voice === undefined
			? undefined
			: await createVoice({
					setting: workspace.config.voice,
					model: () => config.current.models.voice,
					models,
					workspaceDir: workspace.workspaceDir,
					client,
					accept: (input) => conversation?.accept(input) ?? false,
					logger,
				});
	const readAdapter = new DiscordReadAdapter(createDiscordReadClient(client));
	const discordHistory = new DiscordConversationHistory(readAdapter);
	const conversationNames = new DiscordConversationNames({
		client: createDiscordNameClient(client),
		logger,
		now: () => new Date(),
	});
	const sessionProfiles = createSessionProfiles({
		conversationModel: () => config.current.models.conversation,
		eventModel: () => config.current.models.event,
		logger,
		providers: {
			discordRead: createDiscordReadToolProvider(readAdapter),
			discordWrite: createDiscordWriteToolProvider(actionAdapter),
			conversationDelegation: createConversationDelegationToolProvider(delegation),
			taskBoard: createTaskBoardToolProvider(taskBoard, () =>
				workerCatalogOf(config.current.models.worker),
			),
			taskReport: createTaskReportToolProvider(taskBoard),
			wait: createWaitToolProvider(),
			httpResponse: createHttpResponseToolProvider(httpResponses),
			assistResponse: createAssistToolProvider(assistResponses),
			homeAssistant: homeAssistant?.tools,
			voice: voice === undefined ? undefined : createVoiceToolProvider(voice),
		},
	});
	const releaseTools = sessionProfiles.release;
	const backend = createChatGptBackend(models);
	const skillCatalog = createSkillCatalog({
		logger,
		skillDirectories: options.skillDirectories,
		workspaceDir: workspace.workspaceDir,
	});
	const skillLibrary = new SkillLibrary({
		catalog: skillCatalog,
		logger,
		now: () => new Date(),
		usage: new SkillUsageStore(resolve(workspace.lunaHomeDir, "state", "skill-usage.json")),
	});
	const memoryViews = new MemoryFileViews(workspace.workspaceDir);
	const agent = createPiAgentRuntime({
		backend,
		lunaHomeDir: workspace.lunaHomeDir,
		logger,
		models,
		parentEnvironment: process.env,
		recordToolInput: (sessionId, texts) => memoryViews.recordToolInput(sessionId, texts),
		requestTimeoutMs: () => config.current.agent.requestTimeoutMs,
		loadSkill: createLoadSkillTool({
			catalog: skillCatalog,
			onLoaded: (name) => skillLibrary.recordLoaded(name),
		}),
	});
	validateModelSelections(agent, modelSelectionsOf(workspace.config.models));
	const usagePollers = createUsagePollers({
		agent,
		fetchers: adapters.createUsageFetchers({
			backend,
			lunaHomeDir: workspace.lunaHomeDir,
			logger,
		}),
		logger,
	});
	const stopUsagePollers = async (): Promise<void> => {
		await Promise.all(usagePollers.map(async (poller) => await poller.stop()));
	};
	const sessions = createSessionFactory({
		agent,
		fastMode: (origin) =>
			origin.kind === "conversation" && (voice?.isBound(origin.session.key) ?? false),
		profiles: sessionProfiles.profiles,
		readSkillList: () => formatSkillList(skillCatalog.scan().skills),
		trackConversationMemory: (sessionId, files) => memoryViews.track(sessionId, files),
		workspaceDir: workspace.workspaceDir,
	});

	const startupCleanups: Array<() => Promise<void> | void> = [
		() => httpResponses.failAll(),
		() => assistResponses.failAll(),
		() => homeAssistant?.connection.stop(),
		async () => await voice?.stop(),
		async () => await client.destroy(),
		stopUsagePollers,
	];
	// abort時は待機中の起動処理を解くだけにする。ここで全て閉じるとabort後に生成されたリソースが漏れ、
	// catchで再実行するとHTTPサーバーを二重closeするため、後始末はcatchで1回だけ行う。
	const abortStartup = () => {
		void Promise.allSettled([client.destroy()]).then((results) => {
			logCleanupFailures(results, logger, "application.startup_cleanup_failed");
		});
	};
	options.startupSignal?.addEventListener("abort", abortStartup, { once: true });
	try {
		options.startupSignal?.throwIfAborted();
		for (const poller of usagePollers) poller.start();
		await client.login(environment.discordBotToken);
		options.startupSignal?.throwIfAborted();
		const lunaUserId = discordIdSchema.parse(client.user?.id);
		const taskService = new TaskService({
			createId: randomUUID,
			delivery: {
				deliver: (origin, event) => {
					if (origin.kind === "conversation") {
						return Promise.resolve(
							coordinator.accept({ session: origin.session, event }) ? "accepted" : "rejected",
						);
					}
					// 実行を始めた時点で配送済みとし、失敗しても外部作用の重複を避けて再配送しない。
					return executor.execute(event).then(() => "accepted");
				},
			},
			isPrivateSession: (session) => !isDiscordGuildSession(session),
			logger,
			now: () => new Date(),
			openSession: sessions.open,
			releaseTools,
			restoreSession: sessions.restore,
			store: new JsonFileTaskStore(workspace.tasksDir, (path, error) => {
				logger.error("task.file_invalid", { error, path });
			}),
		});
		tasks = taskService;
		const intentMatcher = new IntentMatcher(
			new IntentFileStore(
				resolve(workspace.workspaceDir, "intents.toml"),
				resolve(workspace.lunaHomeDir, "state", "intents-state.json"),
			),
			logger,
			() => new Date(),
		);
		const coordinator = new ConversationCoordinator(
			{
				intents: intentMatcher,
				history: {
					fetchBefore: async (session, beforeEvent, limit) => {
						if (session.source === HTTP_EVENT_SOURCE) return [];
						if (session.source === HOME_ASSISTANT_EVENT_SOURCE) return [];
						return await discordHistory.fetchBefore(session, beforeEvent, limit);
					},
				},
				logger,
				memory: memoryViews,
				now: () => new Date(),
				onBatchSettled: (eventIds, succeeded) => {
					for (const eventId of eventIds) {
						httpResponses.complete(eventId, succeeded);
						assistResponses.complete(eventId, succeeded);
					}
					voice?.onBatchSettled(eventIds);
				},
				openSession: sessions.open,
				releaseTools,
				tasks: {
					listFor: (session) =>
						taskService.listFor({ kind: "conversation", sessionKey: session.key }),
				},
			},
			{
				isImmediate: (event) =>
					event.type === ASSIST_REQUESTED_EVENT_TYPE || VOICE_EVENT_TYPES.has(event.type),
				memoryCheckpointIntervalMs: MEMORY_CHECKPOINT_INTERVAL_MS,
				memoryCheckpointIdleMs: MEMORY_CHECKPOINT_IDLE_MS,
				settings: () => {
					const { discord, memory } = config.current;
					return {
						debounceMs: discord.debounceMs,
						initialHistoryLimit: discord.initialHistoryLimit,
						sessionMemoryEnabled: memory.enabled,
						sessionIdleMs: discord.sessionIdleMs,
						typingIdleMs: discord.typingIdleMs,
					};
				},
			},
		);
		conversation = coordinator;

		const clock = new SystemAutomationClock();
		const trash = new WorkspaceTrash(workspace.workspaceDir, logger);
		const executor = new EventExecutor({
			logger,
			now: () => new Date(),
			openSession: sessions.open,
			releaseTools,
			tasks: { listAll: () => taskService.listFor({ kind: "event" }) },
		});
		const automationWorkspace: AutomationWorkspacePort = {
			readHeartbeatContext: async () => await readHeartbeatContext(workspace.workspaceDir),
			readSchedule: async () => await readWorkspaceSchedule(workspace.cronPath),
			removeScheduleJob: (jobId) => {
				removeWorkspaceScheduleJob(workspace.cronPath, jobId);
			},
		};
		const httpService = new HttpEventService({
			conversation: coordinator,
			executor,
			responses: httpResponses,
		});
		startupCleanups.push(() => httpService.stopIntake());
		const assistService = new AssistService({
			conversation: coordinator,
			createId: randomUUID,
			now: () => new Date(),
			responses: assistResponses,
		});
		startupCleanups.push(() => assistService.stopIntake());
		if (homeAssistant !== undefined) {
			startupCleanups.push(() => homeAssistant.watcher.stopIntake());
		}
		const scheduleTimer = adapters.createScheduleTimer();
		const heartbeat = new HeartbeatController({
			clock,
			enabled: config.current.heartbeat.enabled,
			executor,
			logger,
			nextDelayMs: () =>
				randomIntegerInclusive(
					config.current.heartbeat.minIntervalMs,
					config.current.heartbeat.maxIntervalMs,
				),
			workspace: automationWorkspace,
		});
		const memoryMaintenance = new MemoryMaintenanceController({
			clock,
			...memoryMaintenanceSettingsOf(config.current),
			executor,
			scheduleTimer,
		});
		const transcriptCleaner = new RetentionCleaner({
			...transcriptCleanupSettingsOf(config.current),
			clock,
			failureEvent: "automation.transcript_retention.prune_failed",
			logger,
			pruner: {
				prune: async (now, retentionMs) => {
					await agent.pruneTranscripts(now, retentionMs);
				},
			},
		});
		const automation = new AutomationService({
			heartbeat,
			memoryMaintenance,
			cleaners: [
				transcriptCleaner,
				new RetentionCleaner({
					cleanupIntervalMs: TRASH_CLEANUP_INTERVAL_MS,
					clock,
					enabled: true,
					failureEvent: "workspace.trash.prune_failed",
					logger,
					pruner: { prune: async (now) => await trash.prune(now) },
					retentionMs: TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000,
				}),
			],
			schedule: new ScheduleController({
				checkRunner: new ChildProcessCheckRunner({
					cwd: workspace.workspaceDir,
					killGraceMs: SCHEDULE_CHECK_KILL_GRACE_MS,
					parentEnvironment: process.env,
					timeoutMs: SCHEDULE_CHECK_TIMEOUT_MS,
				}),
				clock,
				executor,
				logger,
				reloadDebounceMs: SCHEDULE_RELOAD_DEBOUNCE_MS,
				scheduleTimer,
				watcher: adapters.createFileWatcher(workspace.cronPath),
				workspace: automationWorkspace,
			}),
		});
		startupCleanups.push(
			async () => await automation.stopIntake(),
			() => taskService.stopIntake(),
		);
		await taskService.start();
		await automation.startAutomation(workspace.schedule);
		startupCleanups.push(async () => await config.close());
		await config.start({
			validate: (next) => {
				validateModelSelections(agent, modelSelectionsOf(next.models));
			},
			onChange: (previous, next) => {
				heartbeat.setEnabled(next.heartbeat.enabled);
				memoryMaintenance.reconfigure(memoryMaintenanceSettingsOf(next));
				transcriptCleaner.reconfigure(transcriptCleanupSettingsOf(next));
				if (JSON.stringify(previous.voice) !== JSON.stringify(next.voice)) {
					logger.warn("workspace.config_restart_required", { keys: ["voice"] });
				}
			},
		});
		options.startupSignal?.throwIfAborted();

		const gatewayController = new DiscordConversationController(coordinator, lunaUserId, {
			allowDm: () => config.current.discord.allowDm,
			allowedChannelIds: () => allowedChannels.ids,
			createId: randomUUID,
			now: () => new Date(),
			isVoiceBound: (sessionKey) => voice?.isBound(sessionKey) ?? false,
			onAccepted: (event) => {
				logger
					.child({
						conversationScope: JSON.stringify(event.scope),
						conversationSession: createDiscordConversationSession(event.scope).key,
					})
					.info(
						"conversation.message_accepted",
						{ authorId: event.message.author.id, messageId: event.message.id },
						event.message,
					);
			},
			onError: (error, event) => {
				logger.error("discord.gateway_event_failed", { error, event });
			},
		});
		const commands = new DiscordCommandAdapter(
			createDiscordCommandClient(client),
			coordinator,
			agent,
			() => config.current.discord.allowDm,
			allowedChannels,
			(error) => logger.error("discord.command_failed", { error }),
		);
		startupCleanups.push(() => commands.stop());
		await commands.start();
		const gateway = new DiscordGatewayAdapter(client, gatewayController);
		startupCleanups.push(() => gateway.stop());
		gateway.start();
		const httpServer = await adapters.startHttpEventServer({
			hostname: environment.httpHost,
			port: environment.httpPort,
			service: httpService,
			onError: (error) => logger.error("http.server_failed", { error }),
			configure: (app) => registerAssistRoute(app, assistService),
		});
		startupCleanups.push(async () => await httpServer.close());
		const dashboardServer = await adapters.startDashboardServer({
			dashboard: new DashboardService({
				now: () => new Date(),
				sources: {
					activity: () => recentLogs.list(),
					agent: () => agent.status(),
					homeAssistant: () => homeAssistant?.watcher.status() ?? null,
					automation: () => automation.snapshot(),
					skills: () => skillLibrary.status(),
					workspace: () => trash.status(),
					conversationName: (sessionKey) => conversationNames.nameOf(sessionKey),
					conversations: () => coordinator.snapshot(),
					events: () => executor.snapshot(),
					tasks: () => taskService.snapshot(),
				},
				startedAt,
			}),
			assetsDir: options.dashboardAssetsDir,
			usage: new SessionTokenUsage({
				sessionsDir: resolve(workspace.lunaHomeDir, "sessions"),
				openTranscript: async (path) => await open(path, "r"),
				now: () => new Date(),
				usageFile: new SessionUsageFile({
					filePath: resolve(workspace.lunaHomeDir, "state", "token-usage.json"),
					logger,
				}),
			}),
			hostname: environment.dashboardHost,
			port: environment.dashboardPort,
			onError: (error) => logger.error("dashboard.server_failed", { error }),
		});
		startupCleanups.push(async () => await dashboardServer.close());
		homeAssistant?.connection.start();
		options.startupSignal?.throwIfAborted();
		logger.info("application.started");
		let shutdownPromise: Promise<void> | undefined;

		const application = {
			shutdown: async () => {
				shutdownPromise ??= shutdownApplication({
					automation,
					clientDestroy: async () => await client.destroy(),
					configClose: async () => await config.close(),
					conversation: coordinator,
					dashboardClose: () => dashboardServer.close(),
					events: executor,
					gateway: {
						stop: () => {
							gateway.stop();
							commands.stop();
						},
					},
					homeAssistant: {
						stopIntake: () => {
							assistService.stopIntake();
							homeAssistant?.watcher.stopIntake();
						},
						failPending: () => assistResponses.failAll(),
						stop: () => homeAssistant?.connection.stop(),
					},
					http: httpService,
					httpClose: () => httpServer.close(),
					httpFailPending: () => httpResponses.failAll(),
					logger,
					tasks: taskService,
					usageStop: stopUsagePollers,
					voiceStop: async () => await voice?.stop(),
				});
				await shutdownPromise;
			},
		};
		options.startupSignal?.removeEventListener("abort", abortStartup);
		return application;
	} catch (error: unknown) {
		options.startupSignal?.removeEventListener("abort", abortStartup);
		const cleanupResults = await Promise.allSettled(startupCleanups.map(runCleanup));
		logCleanupFailures(cleanupResults, logger, "application.startup_cleanup_failed");
		throw error;
	}
}

export async function shutdownApplication(input: {
	automation: Pick<AutomationService, "drain" | "stopIntake">;
	clientDestroy(): Promise<void>;
	configClose(): Promise<void>;
	conversation: Pick<ConversationCoordinator, "drain" | "stopIntake">;
	dashboardClose(): Promise<void>;
	events: Pick<EventExecutor, "stopBackground">;
	gateway: Pick<DiscordGatewayAdapter, "stop">;
	homeAssistant: Readonly<{ stopIntake(): void; failPending(): void; stop(): void }>;
	http: Pick<HttpEventService, "stopIntake" | "drain">;
	httpClose(): Promise<void>;
	httpFailPending(): void;
	logger: LoggerPort & Readonly<{ flush(): Promise<void> }>;
	tasks: Pick<TaskService, "drain" | "stopIntake">;
	usageStop(): Promise<void>;
	voiceStop(): Promise<void>;
}): Promise<void> {
	input.logger.info("application.shutdown_started");
	const failures: unknown[] = [];
	await settleCleanup(
		[
			runCleanup(() => input.gateway.stop()),
			runCleanup(() => input.conversation.stopIntake()),
			runCleanup(() => input.http.stopIntake()),
			runCleanup(() => input.homeAssistant.stopIntake()),
			runCleanup(() => input.tasks.stopIntake()),
			input.automation.stopIntake(),
			input.configClose(),
			input.events.stopBackground(),
			input.voiceStop(),
		],
		failures,
	);
	await settleCleanup(
		[input.conversation.drain(), input.automation.drain(), input.http.drain(), input.tasks.drain()],
		failures,
	);
	await settleCleanup(
		[
			runCleanup(() => input.httpFailPending()),
			runCleanup(() => input.homeAssistant.failPending()),
			runCleanup(() => input.homeAssistant.stop()),
			input.httpClose(),
			input.dashboardClose(),
			input.usageStop(),
			input.clientDestroy(),
		],
		failures,
	);
	for (const error of failures) {
		input.logger.error("application.shutdown_cleanup_failed", { error });
	}
	input.logger.info("application.shutdown_completed");
	await input.logger.flush().catch((error: unknown) => failures.push(error));
	if (failures.length > 0) throw new AggregateError(failures, "Application shutdown failed");
}

async function runCleanup(cleanup: () => void | Promise<void>): Promise<void> {
	await cleanup();
}

async function settleCleanup(
	promises: readonly Promise<void>[],
	failures: unknown[],
): Promise<void> {
	const results = await Promise.allSettled(promises);
	for (const result of results) {
		if (result.status === "rejected") failures.push(result.reason);
	}
}

function logCleanupFailures(
	results: readonly PromiseSettledResult<void>[],
	logger: LoggerPort,
	event: string,
): void {
	for (const result of results) {
		if (result.status === "rejected") logger.error(event, { error: result.reason });
	}
}

function memoryMaintenanceSettingsOf(config: WorkspaceConfig) {
	return { cron: config.memory.maintenanceCron, enabled: config.memory.enabled };
}

function transcriptCleanupSettingsOf(config: WorkspaceConfig) {
	return {
		cleanupIntervalMs: config.agent.transcriptCleanupIntervalMs,
		enabled: config.agent.transcriptCleanupEnabled,
		retentionMs: config.agent.transcriptRetentionMs,
	};
}

function requireTasks(tasks: TaskService | undefined): TaskService {
	if (tasks === undefined) throw new Error("Task service is not ready");
	return tasks;
}

// 声の集約を待たずに渡す音声の入力。
const VOICE_EVENT_TYPES: ReadonlySet<string> = new Set([
	VOICE_UTTERANCE_EVENT_TYPE,
	VOICE_DELEGATED_EVENT_TYPE,
	VOICE_TRANSCRIPT_EVENT_TYPE,
]);

async function createVoice(
	input: Readonly<{
		setting: VoiceSetting;
		model: () => ModelSelection;
		models: Models;
		workspaceDir: string;
		client: Client;
		accept(input: AcceptedConversationEvent): boolean;
		logger: LoggerPort;
	}>,
): Promise<VoiceChannelService> {
	const { setting, logger } = input;
	const classifier = await PiVoiceClassifier.create({
		...setting.interruptModel,
		timeoutMs: VOICE_CLASSIFIER_TIMEOUT_MS,
		fetch: globalThis.fetch,
	});
	const modelStreams = new PiModelStreams({
		models: input.models,
		requestTimeoutMs: VOICE_FRONT_TIMEOUT_MS,
	});
	return new VoiceChannelService({
		gateway: new DiscordVoiceGateway(input.client, {
			silenceMs: setting.silenceMs,
			openListener: (handlers) =>
				new SpeechCppListener(
					{
						baseUrl: setting.sttUrl,
						silenceMs: setting.silenceMs,
						createSocket: createNodeSpeechSocket,
						now: () => performance.now(),
					},
					handlers,
				),
			logger,
			now: () => performance.now(),
		}),
		synthesizer: new SpeechCppSynthesizer({
			baseUrl: setting.tts.url,
			voice: setting.tts.voice,
			speed: setting.tts.speed,
			timeoutMs: VOICE_TTS_TIMEOUT_MS,
		}),
		speechTags: setting.tts.tags,
		classifier,
		openResponder: async () => {
			const instructions = await readWorkspaceBaseInstructions(input.workspaceDir);
			const stream = modelStreams.open({
				model: input.model(),
				systemPrompt: buildSystemPrompt({
					developerInstructions: [voiceFrontInstructions({ tags: setting.tts.tags })],
					skills: "",
					luna: instructions.luna,
					memory: instructions.memory,
				}),
				tools: [DELEGATE_TOOL],
			});
			return new VoiceResponder(stream, logger);
		},
		conversation: { accept: input.accept },
		isVoiceSession: isDiscordConversationSession,
		createId: randomUUID,
		now: () => new Date(),
		monotonic: () => performance.now(),
		logger,
		emptyJoinWaitMs: VOICE_EMPTY_JOIN_WAIT_MS,
		turn: {
			silenceMs: setting.silenceMs,
			turnWaitMs: setting.turnWaitMs,
			unfinishedTurnWaitMs: setting.unfinishedTurnWaitMs,
		},
	});
}

function createHomeAssistant(
	input: Readonly<{
		url: URL;
		token: string;
		accept(input: AcceptedConversationEvent): boolean;
		logger: LoggerPort;
		watchConfigPath: string;
	}>,
) {
	const clock = new SystemAutomationClock();
	let watcher: StateChangeWatcher | undefined;
	const connection = new HomeAssistantConnection({
		url: input.url,
		token: input.token,
		createSocket: createNodeHomeAssistantSocket,
		logger: input.logger,
		now: () => clock.now(),
		setTimer: (delayMs, callback) => clock.setTimer(delayMs, callback),
		onStateChanged: (change) => watcher?.handle(change),
	});
	watcher = new StateChangeWatcher({
		config: new WatchConfigFile(input.watchConfigPath, input.logger),
		conversation: { accept: input.accept },
		connectionStatus: () => connection.status(),
		createId: randomUUID,
		logger: input.logger,
		now: () => clock.now(),
	});
	const tools = createHomeAssistantToolProvider({
		rest: new HomeAssistantRestClient({ baseUrl: input.url, token: input.token, fetch }),
		registry: new HomeAssistantRegistry({ connection, now: () => clock.now() }),
	});
	return { connection, tools, watcher };
}
