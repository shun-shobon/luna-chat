import { Logger, Service } from "@deepseek-ai/cordis";
import type { Context, Exporter, Message } from "@deepseek-ai/cordis";
import type { DestinationStream } from "pino";

import { createPinoLogger } from "../modules/observability/adapters/pino-logger";
import { RecentLogBuffer } from "../modules/observability/adapters/recent-log-buffer";
import type {
	LoggerPort,
	LogLevel,
	RecentLogRecord,
} from "../modules/observability/ports/logger-port";

const RECENT_LOG_CAPACITY = 500;
const RECENT_LOG_MAX_FIELD_LENGTH = 4_000;

export type LogServiceConfig = Readonly<{
	level: LogLevel;
	now: () => Date;
	destination?: DestinationStream;
}>;

// Cordis の Service は this を Proxy で包んで呼び出し元の ctx を差し込む。
// #private は Proxy 越しに読めないため、kernel のサービスは TypeScript の private を使う。
export class LogService extends Service {
	readonly logger: LoggerPort;
	private readonly recentLogs: RecentLogBuffer;
	private readonly rootLogger: ReturnType<typeof createPinoLogger>;

	constructor(ctx: Context, config: LogServiceConfig) {
		super(ctx, "log");

		const recentLogs = new RecentLogBuffer({
			capacity: RECENT_LOG_CAPACITY,
			maxFieldLength: RECENT_LOG_MAX_FIELD_LENGTH,
			now: config.now,
		});
		const rootLogger = createPinoLogger({
			level: config.level,
			onEntry: (entry) => recentLogs.record(entry),
			...(config.destination === undefined ? {} : { destination: config.destination }),
			now: config.now,
		});
		this.recentLogs = recentLogs;
		this.rootLogger = rootLogger;
		this.logger = rootLogger;

		// Cordis はプラグインの起動や後片付けの例外を自分の logger で握る。黙って消えないよう luna のログへ流す。
		const exporter: Exporter = {
			export: (message) => forwardCordisMessage(exporter, message, rootLogger),
		};
		ctx.logger.exporter(exporter);
	}

	recent(): readonly RecentLogRecord[] {
		return this.recentLogs.list();
	}

	async flush(): Promise<void> {
		await this.rootLogger.flush();
	}
}

function forwardCordisMessage(exporter: Exporter, message: Message, logger: LoggerPort): void {
	const args: readonly unknown[] = message.args;
	const [first] = args;
	const error =
		args.length === 1 && first instanceof Error ? first : Logger.format(exporter, message);
	const details = { error, plugin: message.name };

	switch (message.type) {
		case "error":
			logger.error("plugin.failed", details);
			break;
		case "warn":
			logger.warn("plugin.warned", details);
			break;
		case "info":
		case "debug":
			// Cordis 自身の info・debug はプラグインの読み込みの経過で、luna のログには要らない。
			break;
		default: {
			const unknownType: never = message.type;
			throw new Error(`Unknown Cordis log type: ${String(unknownType)}`);
		}
	}
}
