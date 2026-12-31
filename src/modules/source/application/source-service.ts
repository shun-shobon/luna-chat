import { isDeepStrictEqual } from "node:util";

import { SerialQueue } from "../../../shared/serial-queue";
import type { LoggerPort } from "../../observability/ports/logger-port";
import type { TriggerEventType } from "../../trigger/domain/trigger-event";
import type { TriggerEventPort } from "../../trigger/ports/trigger-event-port";
import { sourceEventTypes } from "../domain/source";
import type { SourceDefinition, SourceSnapshot, SourceStatus } from "../domain/source";
import { createSourceFailedEvent, parseSourceLine } from "../domain/source-event";
import type { SourceProcessPort } from "../ports/source-process-port";
import type { SourceDefinitionPort, SourceStatePort } from "../ports/source-storage-port";
import { SourceRunner } from "./source-runner";
import type { SourceClock } from "./source-runner";

type SourceServiceDependencies = Readonly<{
	clock: SourceClock;
	createId: () => string;
	definitions: SourceDefinitionPort;
	logger: LoggerPort;
	// 使えるイベントの種類が変わった時に、trigger の検証をやり直させる。
	onEventTypesChanged(): Promise<void>;
	process: SourceProcessPort;
	reloadDebounceMs: number;
	states: SourceStatePort;
	triggers: TriggerEventPort;
	watcher: Readonly<{
		start(input: { onChange: () => void; onError: (error: unknown) => void }): Promise<void>;
		close(): Promise<void>;
	}>;
}>;

type LineStatus = Pick<SourceStatus, "lastEvent" | "lastInvalidLine">;

type Registered = { readonly runner: SourceRunner; lines: LineStatus };

export class SourceService {
	readonly #reloads = new SerialQueue();
	readonly #writes = new SerialQueue();
	#definitions: readonly SourceDefinition[] = [];
	#error: string | null = null;
	#loadedAt: string | null = null;
	#registered = new Map<string, Registered>();
	#reloadTimer: Readonly<{ cancel(): void }> | undefined;
	#running = false;
	#savePending = false;

	constructor(private readonly dependencies: SourceServiceDependencies) {}

	// trigger の検証にイベントの種類が要るため、プログラムを動かす前に設定だけを読む。
	async load(): Promise<void> {
		this.#definitions = (await this.#read()) ?? [];
	}

	async start(): Promise<void> {
		const { logger, watcher } = this.dependencies;
		this.#running = true;
		for (const definition of this.#definitions) this.#startSource(definition);
		this.#save();
		await watcher.start({
			onChange: () => this.#scheduleReload(),
			onError: (error) => logger.error("source.watcher_failed", { error }),
		});
	}

	// 止まるまでに書かれた行は、解決する前に trigger へ渡し終える。
	async stop(): Promise<void> {
		this.#running = false;
		this.#reloadTimer?.cancel();
		await this.dependencies.watcher.close();
		await this.#reloads.run(async () => await this.#stopSources([...this.#registered.keys()]));
		await this.#writes.run(() => undefined);
	}

	reload(): Promise<void> {
		return this.#reloads.run(async () => {
			if (!this.#running) return;
			const definitions = await this.#read();
			if (definitions !== undefined && !isDeepStrictEqual(definitions, this.#definitions)) {
				await this.#apply(definitions);
			}
			this.#save();
		});
	}

	eventTypes(): readonly TriggerEventType[] {
		return this.#definitions.flatMap(sourceEventTypes);
	}

	snapshot(): SourceSnapshot {
		return {
			loadedAt: this.#loadedAt,
			error: this.#error,
			sources: [...this.#registered.values()].map(({ runner, lines }) => {
				const { definition, status } = runner;
				const { lastFailure } = status;
				return {
					id: definition.id,
					command: definition.command,
					intervalSeconds: definition.intervalSeconds,
					eventTypes: sourceEventTypes(definition).map(({ type }) => type),
					status: status.status,
					startedAt: status.startedAt,
					nextRunAt: status.nextRunAt,
					consecutiveFailures: status.consecutiveFailures,
					lastFailure:
						lastFailure == null ? null : { at: lastFailure.at, reason: lastFailure.reason },
					lastEvent: lines.lastEvent,
					lastInvalidLine: lines.lastInvalidLine,
				};
			}),
		};
	}

	// 不正なら undefined。
	async #read(): Promise<readonly SourceDefinition[] | undefined> {
		this.#loadedAt = this.#now().toISOString();
		try {
			const definitions = await this.dependencies.definitions.read();
			this.#error = null;
			return definitions;
		} catch (error: unknown) {
			this.#error = error instanceof Error ? error.message : String(error);
			this.dependencies.logger.error("source.config_invalid", { error: this.#error });
			return undefined;
		}
	}

	async #apply(definitions: readonly SourceDefinition[]): Promise<void> {
		const unchanged = new Set(
			definitions
				.filter((definition) =>
					isDeepStrictEqual(this.#registered.get(definition.id)?.runner.definition, definition),
				)
				.map(({ id }) => id),
		);
		await this.#stopSources([...this.#registered.keys()].filter((id) => !unchanged.has(id)));
		this.#definitions = definitions;
		await this.dependencies.onEventTypesChanged();
		// 止めるのを待つ間に終了処理が始まっていれば、新しく始めない。
		if (!this.#running) return;
		for (const definition of definitions) {
			if (!unchanged.has(definition.id)) this.#startSource(definition);
		}
	}

	#startSource(definition: SourceDefinition): void {
		const { clock, createId, logger, process, triggers } = this.dependencies;
		const { id } = definition;
		const recordInvalidLine = (reason: string): void => {
			logger.warn("source.line_invalid", { id, reason });
			registered.lines = {
				...registered.lines,
				lastInvalidLine: { at: this.#now().toISOString(), reason },
			};
			this.#save();
		};
		const runner = new SourceRunner(definition, {
			clock,
			process,
			output: {
				onLine: (line) => {
					const parsed = parseSourceLine(definition, line, { id: createId(), at: this.#now() });
					if (parsed.status === "invalid") {
						recordInvalidLine(parsed.reason);
						return;
					}
					const { event } = parsed.event;
					registered.lines = {
						...registered.lines,
						lastEvent: {
							at: this.#now().toISOString(),
							type: event.type,
							subject: event.subject ?? "",
						},
					};
					this.#save();
					triggers.publish(parsed.event);
				},
				onOversizedLine: () => recordInvalidLine("line is too long"),
			},
			onChange: () => this.#save(),
			onFailure: (reason, consecutiveFailures) => {
				logger.error("source.failed", { id, reason, consecutiveFailures });
			},
			onKeepsFailing: (reason) => {
				triggers.publish(
					createSourceFailedEvent({
						id: createId(),
						sourceId: id,
						reason,
						occurredAt: this.#now(),
					}),
				);
			},
		});
		const registered: Registered = { runner, lines: { lastEvent: null, lastInvalidLine: null } };
		this.#registered.set(id, registered);
		runner.start();
	}

	async #stopSources(ids: readonly string[]): Promise<void> {
		await Promise.all(ids.map(async (id) => await this.#registered.get(id)?.runner.stop()));
		for (const id of ids) this.#registered.delete(id);
		this.#save();
	}

	// 続けて届く行ごとに書き出しを積み上げないよう、待っている書き出しがあればそれに任せる。
	#save(): void {
		if (this.#savePending) return;
		this.#savePending = true;
		void this.#writes
			.run(async () => {
				this.#savePending = false;
				await this.dependencies.states.save({
					loadedAt: this.#loadedAt,
					error: this.#error,
					sources: [...this.#registered.values()].map(({ runner, lines }) =>
						Object.assign({ id: runner.definition.id }, runner.status, lines),
					),
				});
			})
			.catch((error: unknown) => {
				this.dependencies.logger.error("source.state_save_failed", { error });
			});
	}

	#scheduleReload(): void {
		if (!this.#running) return;
		this.#reloadTimer?.cancel();
		this.#reloadTimer = this.dependencies.clock.setTimer(this.dependencies.reloadDebounceMs, () => {
			this.#reloadTimer = undefined;
			void this.reload();
		});
	}

	#now(): Date {
		return this.dependencies.clock.now();
	}
}
