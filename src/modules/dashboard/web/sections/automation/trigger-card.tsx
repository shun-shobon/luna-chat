import type { TriggerBoard, TriggerView } from "../../api/snapshot-types";
import { Card, CardList, CardTop, Fact, Facts } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { StatusBadge } from "../../components/status-badge";
import { CodeBlock, TextBlock } from "../../components/text-block";
import { Clock, Remaining } from "../../components/time-text";
import { TRIGGER_INVALID_LABEL, TRIGGER_STATUS_LABELS } from "../../labels/status-labels";
import { sortTriggers } from "./trigger-order";

function TriggerRow({ trigger }: Readonly<{ trigger: TriggerView }>) {
	return (
		<details>
			<summary className="schedule-row">
				<span>
					<b>{trigger.id}</b> <span className="mono">{trigger.on}</span>{" "}
					<StatusBadge status={TRIGGER_STATUS_LABELS[trigger.status]} />
				</span>
				<span className="sublabel">{`${String(trigger.fires)}回`}</span>
			</summary>

			<div className="details-body">
				<Facts>
					{trigger.lastFiredAt == null ? null : (
						<Fact label="最後の発火">
							<Clock at={trigger.lastFiredAt} />
						</Fact>
					)}
					{trigger.expiresAt == null || trigger.status !== "waiting" ? null : (
						<Fact label="期限まで">
							<Remaining until={trigger.expiresAt} />
						</Fact>
					)}
				</Facts>
				<TextBlock>{trigger.memo}</TextBlock>
				<CodeBlock text={JSON.stringify(trigger.definition, null, 2)} />
			</div>
		</details>
	);
}

export function TriggerCard({ board }: Readonly<{ board: TriggerBoard }>) {
	const triggers = sortTriggers(board.triggers);

	return (
		<Card>
			<CardTop title={`trigger（${String(triggers.length)}件）`}>
				{board.error == null ? null : <StatusBadge status={TRIGGER_INVALID_LABEL} />}
			</CardTop>
			{board.error == null ? null : <CodeBlock text={board.error} />}
			{triggers.length === 0 ? <EmptyState message="登録されたtriggerはありません" /> : null}
			<CardList>
				{triggers.map((trigger) => (
					<TriggerRow key={trigger.id} trigger={trigger} />
				))}
			</CardList>
		</Card>
	);
}
