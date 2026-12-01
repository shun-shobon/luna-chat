import type { Minecraft } from "../../api/snapshot-types";
import { Card, CardGrid, CardTop, Fact, Facts } from "../../components/card";
import { Panel } from "../../components/panel";
import { StatusBadge } from "../../components/status-badge";
import { CodeBlock, TextBlock } from "../../components/text-block";
import { formatClock } from "../../format/clock";
import { MINECRAFT_CONNECTION_LABELS } from "../../labels/status-labels";
import { useToday } from "../../time/use-now";

// 新しい順の1行ずつのテキストにする。なければ「（なし）」と書く。
function newestFirstLines<T>(items: readonly T[], toLine: (item: T) => string): string {
	if (items.length === 0) {
		return "（なし）";
	}
	return items.toReversed().map(toLine).join("\n");
}

function PlayCard({ minecraft }: Readonly<{ minecraft: Minecraft }>) {
	const { goal, goalStatus } = minecraft;

	return (
		<Card>
			<CardTop title={`ワールド ${minecraft.world}`}>
				<StatusBadge status={MINECRAFT_CONNECTION_LABELS[minecraft.connection]} />
			</CardTop>

			<Facts>
				{minecraft.taskId == null ? null : <Fact label="タスク">{minecraft.taskId}</Fact>}
				{goalStatus == null ? null : (
					<Fact label="目標の状態">
						{`${goalStatus.status}（${goalStatus.probability.toFixed(2)}）`}
					</Fact>
				)}
				{minecraft.lastDecisionMs == null ? null : (
					<Fact label="判断の待ち時間">{`${String(minecraft.lastDecisionMs)}ms`}</Fact>
				)}
			</Facts>

			{goal == null ? null : <TextBlock>{`目標: ${goal.objective}`}</TextBlock>}
		</Card>
	);
}

export function MinecraftPanel({ minecraft }: Readonly<{ minecraft: Minecraft }>) {
	const today = useToday();

	const actions = newestFirstLines(minecraft.recentActions, (action) => {
		const time = formatClock(action.at, today);
		return `${time} ${action.result} ${action.action}: ${action.detail}`;
	});

	const events = newestFirstLines(minecraft.recentEvents, (event) => {
		const time = formatClock(event.at, today);
		return `${time} ${event.type}: ${event.detail}`;
	});

	return (
		<Panel title="Minecraft" wide>
			<CardGrid>
				<PlayCard minecraft={minecraft} />

				<Card>
					<CardTop title="直近の行動" />
					<CodeBlock text={actions} />
				</Card>

				<Card>
					<CardTop title="直近の出来事" />
					<CodeBlock text={events} />
				</Card>
			</CardGrid>
		</Panel>
	);
}
