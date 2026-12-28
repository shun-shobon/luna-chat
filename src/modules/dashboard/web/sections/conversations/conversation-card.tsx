import type { Conversation, ConversationNames } from "../../api/snapshot-types";
import { Card, CardTop, Fact, Facts, MonoLine } from "../../components/card";
import { PhaseBadge } from "../../components/status-badge";
import { Elapsed, Remaining } from "../../components/time-text";
import { sessionLabel } from "../../labels/session-label";
import { conversationStatus } from "./conversation-state";

type ConversationCardProps = Readonly<{
	conversation: Conversation;
	names: ConversationNames;
	onShowActivity: (sessionKey: string) => void;
}>;

export function ConversationCard({ conversation, names, onShowActivity }: ConversationCardProps) {
	const { modelSettings, sessionId } = conversation;
	const identifiers =
		sessionId == null ? conversation.key : `${conversation.key} · session ${sessionId}`;

	return (
		<Card>
			<CardTop title={sessionLabel(conversation.key, conversation.context, names)}>
				<PhaseBadge status={conversationStatus(conversation)} />
				<button
					type="button"
					className="link"
					onClick={() => {
						onShowActivity(conversation.key);
					}}
				>
					出来事を見る
				</button>
			</CardTop>

			<Facts>
				<Fact label="この状態">
					<Elapsed since={conversation.phaseSince} />
				</Fact>
				{conversation.queuedEvents > 0 ? (
					<Fact label="未処理">{`${String(conversation.queuedEvents)}件`}</Fact>
				) : null}
				{conversation.retries > 0 ? (
					<Fact label="再試行">{`${String(conversation.retries)}回目`}</Fact>
				) : null}
				{conversation.idleDeadlineAt == null ? null : (
					<Fact label="終了まで">
						<Remaining until={conversation.idleDeadlineAt} />
					</Fact>
				)}
				{modelSettings == null ? null : (
					<Fact label="モデル">{`${modelSettings.model} / ${modelSettings.thinking}`}</Fact>
				)}
			</Facts>

			<MonoLine>{identifiers}</MonoLine>
		</Card>
	);
}
