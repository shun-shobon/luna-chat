import type { HomeAssistant } from "../../api/snapshot-types";
import { Card, CardGrid, CardTop, Fact, Facts, MonoLine } from "../../components/card";
import { Panel } from "../../components/panel";
import { StatusBadge } from "../../components/status-badge";
import { TextBlock } from "../../components/text-block";
import { Clock, Elapsed, Remaining } from "../../components/time-text";
import { HOME_ASSISTANT_PHASE_LABELS } from "../../labels/status-labels";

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

export function HomeAssistantPanel({ homeAssistant }: Readonly<{ homeAssistant: HomeAssistant }>) {
	return (
		<Panel title="Home Assistant" wide>
			<CardGrid>
				<ConnectionCard connection={homeAssistant.connection} />
			</CardGrid>
		</Panel>
	);
}
