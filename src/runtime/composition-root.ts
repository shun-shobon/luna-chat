import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { Models } from "@earendil-works/pi-ai";
import type { Client } from "discord.js";

import type { PrepareRequest } from "../modules/agent/adapters/outbound/pi/cli/provider";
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
import { ConversationStateFile } from "../modules/conversation/adapters/conversation-state-file";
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
import { DiscordConversationAddresses } from "../modules/discord/adapters/discord-conversation-addresses";
import { DiscordConversationController } from "../modules/discord/adapters/discord-conversation-controller";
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
	createDiscordReadToolProvider,
	createDiscordWriteToolProvider,
} from "../modules/discord/adapters/discord-tool-provider";
import { resolveSendFile } from "../modules/discord/adapters/filesystem-send-file-resolver";
import {
	DISCORD_MESSAGE_CREATED_EVENT_TYPE,
	discordSpeakersOf,
	createDiscordConversationSession,
	isDiscordConversationSession,
} from "../modules/discord/domain/discord-event";
import { discordIdSchema } from "../modules/discord/domain/discord-id";
import { DISCORD_TRIGGER_EVENTS } from "../modules/discord/domain/discord-trigger-event";
import { EventExecutor } from "../modules/event/application/event-executor";
import { AssistConversationAddresses } from "../modules/home-assistant/adapters/assist-conversation-addresses";
import { registerAssistRoute } from "../modules/home-assistant/adapters/assist-route";
import { createAssistToolProvider } from "../modules/home-assistant/adapters/assist-tool-provider";
import {
	createNodeHomeAssistantSocket,
	HomeAssistantConnection,
} from "../modules/home-assistant/adapters/home-assistant-connection";
import { HomeAssistantRegistry } from "../modules/home-assistant/adapters/home-assistant-registry";
import { HomeAssistantRestClient } from "../modules/home-assistant/adapters/home-assistant-rest-client";
import { createHomeAssistantToolProvider } from "../modules/home-assistant/adapters/home-assistant-tool-provider";
import { AssistDevices } from "../modules/home-assistant/application/assist-devices";
import { AssistHome } from "../modules/home-assistant/application/assist-home";
import { AssistResponseRegistry } from "../modules/home-assistant/application/assist-response-registry";
import { AssistService } from "../modules/home-assistant/application/assist-service";
import { AssistSpeaker } from "../modules/home-assistant/application/assist-speaker";
import { StateChangeSource } from "../modules/home-assistant/application/state-change-source";
import { isAssistSession } from "../modules/home-assistant/domain/assist-request";
import { HOME_ASSISTANT_EVENT_SOURCE } from "../modules/home-assistant/domain/home-assistant-event";
import { STATE_CHANGED_TRIGGER_EVENT } from "../modules/home-assistant/domain/state-change";
import type { StateChange } from "../modules/home-assistant/domain/state-change";
import { createHttpResponseToolProvider } from "../modules/http/adapters/http-response-tool-provider";
import { HttpEventService } from "../modules/http/application/http-event-service";
import { HttpResponseRegistry } from "../modules/http/application/http-response-registry";
import { HTTP_EVENT_SOURCE } from "../modules/http/domain/http-event";
import { createSessionMessageToolProvider } from "../modules/messaging/adapters/session-message-tool-provider";
import { SessionMessenger } from "../modules/messaging/application/session-messenger";
import { createPinoLogger } from "../modules/observability/adapters/pino-logger";
import { RecentLogBuffer } from "../modules/observability/adapters/recent-log-buffer";
import type { LoggerPort } from "../modules/observability/ports/logger-port";
import { createLoadSkillTool } from "../modules/skill/adapters/load-skill-tool";
import { SkillLibrary } from "../modules/skill/adapters/skill-library";
import { SkillUsageStore } from "../modules/skill/adapters/skill-usage-store";
import { formatSkillList } from "../modules/skill/domain/skill";
import { ChildProcessSource } from "../modules/source/adapters/child-process-source";
import { SourceDefinitionFile } from "../modules/source/adapters/source-definition-file";
import { SourceStateFile } from "../modules/source/adapters/source-state-file";
import { SourceService } from "../modules/source/application/source-service";
import { SOURCE_FAILED_TRIGGER_EVENT } from "../modules/source/domain/source-event";
import { createWaitToolProvider } from "../modules/tool/adapters/wait-tool-provider";
import { TriggerDefinitionFile } from "../modules/trigger/adapters/trigger-definition-file";
import { TriggerStateFile } from "../modules/trigger/adapters/trigger-state-file";
import { TriggerService } from "../modules/trigger/application/trigger-service";
import type { TriggerEventType } from "../modules/trigger/domain/trigger-event";
import type { TriggerEventPort } from "../modules/trigger/ports/trigger-event-port";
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
import { JsonFileWorkerStore } from "../modules/worker/adapters/json-file-worker-store";
import { createWorkerToolProvider } from "../modules/worker/adapters/worker-tool-provider";
import { WorkerService } from "../modules/worker/application/worker-service";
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
	withoutSecrets,
	workerCatalogOf,
} from "./agent-runtime";
import type { SkillDirectories } from "./agent-runtime";
import { ConversationAddresses } from "./conversation-addresses";
import type { RuntimeAdapters } from "./runtime-adapters";
import { readRuntimeEnvironment } from "./runtime-environment";
import { buildSystemPrompt, createSessionFactory } from "./session-factory";
import { createSessionProfiles } from "./session-profiles";

const MEMORY_CHECKPOINT_INTERVAL_MS = 30 * 60_000;
const MEMORY_CHECKPOINT_IDLE_MS = 5 * 60_000;
const PREPARED_IDLE_MS = 5 * 60_000;
const SCHEDULE_RELOAD_DEBOUNCE_MS = 250;
const CONFIG_RELOAD_DEBOUNCE_MS = 250;
const SCHEDULE_CHECK_TIMEOUT_MS = 120_000;
const SCHEDULE_CHECK_KILL_GRACE_MS = 5_000;
const RECENT_LOG_CAPACITY = 500;
const TRASH_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RECENT_LOG_MAX_FIELD_LENGTH = 4_000;
const TRIGGER_RELOAD_DEBOUNCE_MS = 250;
const SOURCE_RELOAD_DEBOUNCE_MS = 250;
const SOURCE_KILL_GRACE_MS = 5_000;
const VOICE_EMPTY_JOIN_WAIT_MS = 60_000;
const VOICE_FRONT_TIMEOUT_MS = 30_000;
const VOICE_CLASSIFIER_TIMEOUT_MS = 3_000;
const VOICE_TTS_TIMEOUT_MS = 15_000;

const BUILTIN_TRIGGER_EVENTS: readonly TriggerEventType[] = [
	...DISCORD_TRIGGER_EVENTS,
	STATE_CHANGED_TRIGGER_EVENT,
	SOURCE_FAILED_TRIGGER_EVENT,
];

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
	const triggersPath = resolve(workspace.workspaceDir, "triggers.toml");
	const sourcesPath = resolve(workspace.workspaceDir, "sources.toml");
	const allowedChannels = new AllowedChannelSettings(config);
	const client = adapters.createDiscordClient();
	const actionAdapter = new DiscordActionAdapter(client, resolveSendFile);
	let conversation: ConversationCoordinator | undefined;
	let triggers: TriggerService | undefined;
	let assist: AssistService | undefined;
	const httpResponses = new HttpResponseRegistry();
	const assistResponses = new AssistResponseRegistry();
	const homeAssistant =
		environment.homeAssistant === undefined
			? undefined
			: createHomeAssistant({
					...environment.homeAssistant,
					logger,
					onStateChanged: (change) => void assist?.onStateChanged(change),
					triggers: { publish: (event) => triggers?.publish(event) },
				});
	let workers: WorkerService | undefined;
	const messenger = new SessionMessenger({
		addresses: new ConversationAddresses(
			new DiscordConversationAddresses(client, () => config.current.discord.allowDm),
			homeAssistant === undefined
				? undefined
				: new AssistConversationAddresses(homeAssistant.devices),
		),
		conversation: { accept: (input) => conversation?.accept(input) ?? false },
		createId: randomUUID,
		now: () => new Date(),
		workers: {
			titleOfCaller: (caller) => requireWorkers(workers).titleOfCaller(caller),
			receive: async (workerId, mail) => await requireWorkers(workers).receive(workerId, mail),
			receiveEvent: (workerId, event) => requireWorkers(workers).receiveEvent(workerId, event),
			recordSent: (caller, sent) => requireWorkers(workers).recordSent(caller, sent),
		},
	});
	const { models, prepareRequest } = adapters.createAgentModels(workspace.lunaHomeDir);
	const voice =
		workspace.config.voice === undefined
			? undefined
			: await createVoice({
					setting: workspace.config.voice,
					model: () => config.current.models.voice,
					models,
					prepareRequest,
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
		assistModel: () => config.current.models.voice,
		subagentModel: (kind) => config.current.models.subagent[kind],
		describeHome:
			homeAssistant === undefined ? undefined : async () => await homeAssistant.overview.describe(),
		logger,
		providers: {
			discordRead: createDiscordReadToolProvider(readAdapter),
			discordWrite: createDiscordWriteToolProvider(actionAdapter),
			sessionMessage: createSessionMessageToolProvider(messenger),
			workers: createWorkerToolProvider({
				tools: {
					begin: async (...input) => await requireWorkers(workers).begin(...input),
					stop: async (...input) => await requireWorkers(workers).stop(...input),
					search: (search) => Promise.resolve(requireWorkers(workers).search(search)),
					show: (workerId) => Promise.resolve(requireWorkers(workers).show(workerId)),
				},
				partyOf: (origin) => messenger.partyOf(origin),
				catalog: () => workerCatalogOf(config.current.models.worker),
			}),
			wait: createWaitToolProvider(),
			httpResponse: createHttpResponseToolProvider(httpResponses),
			assistResponse: createAssistToolProvider(assistResponses, homeAssistant),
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
		prepareRequest,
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
		readSkillList: (session) => formatSkillList(skillCatalog.scan().skills, session),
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
		const workerService = new WorkerService({
			createId: randomUUID,
			logger,
			notifier: messenger,
			now: () => new Date(),
			openSession: sessions.open,
			releaseTools,
			restoreSession: sessions.restore,
			store: new JsonFileWorkerStore(workspace.workersDir, (path, error) => {
				logger.error("worker.file_invalid", { error, path });
			}),
		});
		workers = workerService;
		const conversationStates = new ConversationStateFile(
			resolve(workspace.lunaHomeDir, "state", "conversations.json"),
		);
		const coordinator = new ConversationCoordinator(
			{
				createId: randomUUID,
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
				restoreSession: sessions.restore,
				speakersOf: discordSpeakersOf,
				states: conversationStates,
				workers: workerService,
			},
			{
				isImmediate: (event) => VOICE_EVENT_TYPES.has(event.type),
				isLightweight: isAssistSession,
				isResumable: isDiscordConversationSession,
				memoryCheckpointIntervalMs: MEMORY_CHECKPOINT_INTERVAL_MS,
				memoryCheckpointIdleMs: MEMORY_CHECKPOINT_IDLE_MS,
				preparedIdleMs: PREPARED_IDLE_MS,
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
			workers: workerService,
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
			home: homeAssistant,
			logger,
			now: () => new Date(),
			responses: assistResponses,
		});
		assist = assistService;
		startupCleanups.push(() => assistService.stopIntake());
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
			() => workerService.stopIntake(),
		);
		await workerService.start();
		const sourceService = new SourceService({
			clock,
			createId: randomUUID,
			definitions: new SourceDefinitionFile(sourcesPath),
			logger,
			onEventTypesChanged: async () => await triggers?.reload(),
			process: new ChildProcessSource({
				cwd: workspace.workspaceDir,
				environment: withoutSecrets(process.env),
				killGraceMs: SOURCE_KILL_GRACE_MS,
			}),
			reloadDebounceMs: SOURCE_RELOAD_DEBOUNCE_MS,
			states: new SourceStateFile(resolve(workspace.lunaHomeDir, "state", "sources.json")),
			triggers: { publish: (event) => triggers?.publish(event) },
			watcher: adapters.createFileWatcher(sourcesPath),
		});
		await sourceService.load();
		const triggerService = new TriggerService({
			clock,
			conversation: coordinator,
			createId: randomUUID,
			definitions: new TriggerDefinitionFile(triggersPath, [DISCORD_MESSAGE_CREATED_EVENT_TYPE]),
			eventTypes: () => [...BUILTIN_TRIGGER_EVENTS, ...sourceService.eventTypes()],
			executor,
			logger,
			reloadDebounceMs: TRIGGER_RELOAD_DEBOUNCE_MS,
			sessions: messenger,
			states: new TriggerStateFile(resolve(workspace.lunaHomeDir, "state", "triggers.json")),
			watcher: adapters.createFileWatcher(triggersPath),
		});
		triggers = triggerService;
		startupCleanups.push(async () => await triggerService.drain());
		await triggerService.start();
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
			triggers: triggerService,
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
		// Gatewayの受信より先に再開し、届いた投稿が別の新しいセッションを開かないようにする。
		const stopped = await conversationStates.take().catch((error: unknown) => {
			logger.error("conversation.state_invalid", { error });
			return undefined;
		});
		if (stopped !== undefined) coordinator.resume(stopped);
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
					homeAssistant: () =>
						homeAssistant === undefined ? null : { connection: homeAssistant.connection.status() },
					automation: () => automation.snapshot(),
					skills: () => skillLibrary.status(),
					workspace: () => trash.status(),
					conversationName: (sessionKey) => conversationNames.nameOf(sessionKey),
					conversations: () => coordinator.snapshot(),
					events: () => executor.snapshot(),
					eventSources: () => sourceService.snapshot(),
					triggers: () => triggerService.snapshot(),
					workers: () => workerService.snapshot(),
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
		startupCleanups.push(async () => await sourceService.stop());
		await sourceService.start();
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
						stopIntake: () => assistService.stopIntake(),
						failPending: () => assistResponses.failAll(),
						stop: () => homeAssistant?.connection.stop(),
					},
					http: httpService,
					httpClose: () => httpServer.close(),
					httpFailPending: () => httpResponses.failAll(),
					logger,
					sources: sourceService,
					workers: workerService,
					triggers: triggerService,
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
	sources: Pick<SourceService, "stop">;
	workers: Pick<WorkerService, "drain" | "stopIntake">;
	triggers: Pick<TriggerService, "drain" | "settleDeliveries" | "stopIntake">;
	usageStop(): Promise<void>;
	voiceStop(): Promise<void>;
}): Promise<void> {
	input.logger.info("application.shutdown_started");
	const failures: unknown[] = [];
	// source のプログラムは知らせた出来事を次から送らないため、受付を止める前に届け先へ渡し終える。
	await settleCleanup([input.sources.stop()], failures);
	await settleCleanup([input.triggers.settleDeliveries()], failures);
	await settleCleanup(
		[
			runCleanup(() => input.gateway.stop()),
			runCleanup(() => input.conversation.stopIntake()),
			runCleanup(() => input.http.stopIntake()),
			runCleanup(() => input.homeAssistant.stopIntake()),
			runCleanup(() => input.triggers.stopIntake()),
			runCleanup(() => input.workers.stopIntake()),
			input.automation.stopIntake(),
			input.configClose(),
			input.events.stopBackground(),
			input.voiceStop(),
		],
		failures,
	);
	await settleCleanup(
		[
			input.conversation.drain(),
			input.automation.drain(),
			input.http.drain(),
			input.triggers.drain(),
			input.workers.drain(),
		],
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

function requireWorkers(workers: WorkerService | undefined): WorkerService {
	if (workers === undefined) throw new Error("Worker service is not ready");
	return workers;
}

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
		prepareRequest: PrepareRequest;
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
		prepareRequest: input.prepareRequest,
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
		// Irodori-TTS は0.5秒に満たない読み上げを断る。話速を上げると「うん。」が読めないので等速で作る。
		openerSynthesizer: new SpeechCppSynthesizer({
			baseUrl: setting.tts.url,
			voice: setting.tts.voice,
			speed: 1,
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
		logger: LoggerPort;
		onStateChanged: (change: StateChange) => void;
		triggers: TriggerEventPort;
	}>,
) {
	const clock = new SystemAutomationClock();
	const source = new StateChangeSource(input.triggers, randomUUID);
	const connection = new HomeAssistantConnection({
		url: input.url,
		token: input.token,
		createSocket: createNodeHomeAssistantSocket,
		logger: input.logger,
		now: () => clock.now(),
		setTimer: (delayMs, callback) => clock.setTimer(delayMs, callback),
		onStateChanged: (change) => {
			source.handle(change);
			input.onStateChanged(change);
		},
	});
	const rest = new HomeAssistantRestClient({ baseUrl: input.url, token: input.token, fetch });
	const registry = new HomeAssistantRegistry({ connection, now: () => clock.now() });
	const devices = new AssistDevices(registry);
	return {
		connection,
		devices,
		overview: new AssistHome({ rest, registry }),
		rest,
		speaker: new AssistSpeaker({
			devices,
			rest,
			now: () => performance.now(),
			sleep: async (milliseconds, signal) => await sleep(milliseconds, undefined, { signal }),
		}),
		tools: createHomeAssistantToolProvider({ rest, registry }),
	};
}
