import type { EventExecution } from "../../api/snapshot-types";
import { Card, CardList, CardTop, Fact, Facts, MonoLine } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { Panel } from "../../components/panel";
import { PhaseBadge } from "../../components/status-badge";
import { Clock, Elapsed } from "../../components/time-text";
import { eventLabel } from "../../labels/event-label";
import { EVENT_PHASE_LABELS } from "../../labels/status-labels";

function EventCard({ event }: Readonly<{ event: EventExecution }>) {
	const identifiers = [event.eventType, event.eventId];
	if (event.sessionId != null) {
		identifiers.push(`session ${event.sessionId}`);
	}

	return (
		<Card>
			<CardTop title={eventLabel(event)}>
				<PhaseBadge status={EVENT_PHASE_LABELS[event.phase]} />
			</CardTop>

			<Facts>
				<Fact label="経過">
					<Elapsed since={event.startedAt} />
				</Fact>
				<Fact label="開始">
					<Clock at={event.startedAt} />
				</Fact>
			</Facts>

			<MonoLine>{identifiers.join(" · ")}</MonoLine>
		</Card>
	);
}

export function EventsPanel({ events }: Readonly<{ events: readonly EventExecution[] }>) {
	return (
		<Panel title="イベント実行" count={`${String(events.length)}件`}>
			<CardList>
				{events.length === 0 ? <EmptyState message="実行中のイベントはありません" /> : null}
				{events.map((event) => (
					<EventCard key={event.eventId} event={event} />
				))}
			</CardList>
		</Panel>
	);
}
