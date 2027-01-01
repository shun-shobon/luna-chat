import type { ConversationNames, Subagent } from "../../api/snapshot-types";
import { Card, CardList, CardTop, Fact, Facts, MonoLine } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { Panel } from "../../components/panel";
import { Elapsed } from "../../components/time-text";
import { partyLabel } from "../workers/party-label";
import { toolCallsLabel } from "./tool-calls-label";

type SubagentCardProps = Readonly<{ subagent: Subagent; names: ConversationNames }>;

function SubagentCard({ subagent, names }: SubagentCardProps) {
	const { model } = subagent;

	return (
		<Card>
			<CardTop title={subagent.title} />

			<Facts>
				<Fact label="種類">{subagent.agent}</Fact>
				<Fact label="親">{partyLabel(subagent.parentLabel, names)}</Fact>
				<Fact label="経過">
					<Elapsed since={subagent.startedAt} />
				</Fact>
				<Fact label="ツール">{toolCallsLabel(subagent.toolCalls)}</Fact>
				{subagent.lastTool == null ? null : <Fact label="最後">{subagent.lastTool}</Fact>}
				<Fact label="モデル">{`${model.provider}/${model.model} / ${model.thinking}`}</Fact>
			</Facts>

			<MonoLine>{`session ${subagent.id}`}</MonoLine>
		</Card>
	);
}

type SubagentsPanelProps = Readonly<{
	subagents: readonly Subagent[];
	names: ConversationNames;
}>;

export function SubagentsPanel({ subagents, names }: SubagentsPanelProps) {
	return (
		<Panel title="サブエージェント" count={`${String(subagents.length)}件`}>
			<CardList>
				{subagents.length === 0 ? (
					<EmptyState message="動いているサブエージェントはありません" />
				) : null}
				{subagents.map((subagent) => (
					<SubagentCard key={subagent.id} subagent={subagent} names={names} />
				))}
			</CardList>
		</Panel>
	);
}
