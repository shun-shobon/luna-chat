import type { HomeAssistant } from "../../api/snapshot-types";
import { Card, CardGrid, CardTop, Fact, Facts, MonoLine } from "../../components/card";
import { Panel } from "../../components/panel";
import { StatusBadge } from "../../components/status-badge";
import { CodeBlock, TextBlock } from "../../components/text-block";
import { Clock, Elapsed, Remaining } from "../../components/time-text";
import { HOME_ASSISTANT_PHASE_LABELS, WATCH_CONFIG_LABELS } from "../../labels/status-labels";

function patternList(patterns: readonly string[]): string {
	return patterns.length === 0 ? "（なし）" : patterns.join(", ");
}

function ConnectionCard({ connection }: Readonly<{ connection: HomeAssistant["connection"] }>) {
	return (
		<Card>
			<CardTop title="WebSocket">
				<StatusBadge status={HOME_ASSISTANT_PHASE_LABELS[connection.phase]} />
			</CardTop>

			<Facts>
				<Fact label="この状態になって">
					<Elapsed since={connection.phaseSince} />
				</Fact>
				{connection.nextRetryAt == null ? null : (
					<Fact label="再接続">
						<Remaining until={connection.nextRetryAt} />
					</Fact>
				)}
			</Facts>

			{connection.lastError == null ? null : (
				<TextBlock>
					<MonoLine>
						<Clock at={connection.lastError.at} />
					</MonoLine>
					{connection.lastError.message}
				</TextBlock>
			)}
		</Card>
	);
}

function WatchConfigDetail({
	watchConfig,
}: Readonly<{ watchConfig: HomeAssistant["watchConfig"] }>) {
	switch (watchConfig.status) {
		case "missing":
			return null;
		case "valid": {
			const { watch, ignore } = watchConfig.config;
			return <CodeBlock text={`watch: ${patternList(watch)}\nignore: ${patternList(ignore)}`} />;
		}
		case "invalid":
			return <CodeBlock text={watchConfig.error} />;
		default: {
			const unexpected: never = watchConfig;
			throw new Error(`Unexpected watch config: ${JSON.stringify(unexpected)}.`);
		}
	}
}

function WatchCard({ homeAssistant }: Readonly<{ homeAssistant: HomeAssistant }>) {
	const { watchConfig, triggered } = homeAssistant;

	return (
		<Card>
			<CardTop title="状態変化の監視">
				<StatusBadge status={WATCH_CONFIG_LABELS[watchConfig.status]} />
			</CardTop>

			<Facts>
				<Fact label="起動">{`${String(triggered.count)}回`}</Fact>
				{triggered.lastAt == null ? null : (
					<Fact label="最後">
						<Clock at={triggered.lastAt} />
					</Fact>
				)}
				{watchConfig.status === "valid" ? (
					<Fact label="cooldown">{`${String(watchConfig.config.cooldownSeconds)}秒`}</Fact>
				) : null}
			</Facts>

			<WatchConfigDetail watchConfig={watchConfig} />
		</Card>
	);
}

export function HomeAssistantPanel({ homeAssistant }: Readonly<{ homeAssistant: HomeAssistant }>) {
	return (
		<Panel title="Home Assistant" wide>
			<CardGrid>
				<ConnectionCard connection={homeAssistant.connection} />
				<WatchCard homeAssistant={homeAssistant} />
			</CardGrid>
		</Panel>
	);
}
