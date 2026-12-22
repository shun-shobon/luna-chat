import type { Conversation } from "../../api/snapshot-types";
import { CardList } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { Panel } from "../../components/panel";
import { ConversationCard } from "./conversation-card";
import { sortConversations } from "./conversation-state";

type ConversationsPanelProps = Readonly<{
	conversations: readonly Conversation[];
	onShowActivity: (sessionKey: string) => void;
}>;

export function ConversationsPanel({ conversations, onShowActivity }: ConversationsPanelProps) {
	const sorted = sortConversations(conversations);

	return (
		<Panel title="会話セッション" count={`${String(conversations.length)}件`}>
			<CardList>
				{sorted.length === 0 ? <EmptyState message="開いている会話はありません" /> : null}
				{sorted.map((conversation) => (
					<ConversationCard
						key={conversation.key}
						conversation={conversation}
						onShowActivity={onShowActivity}
					/>
				))}
			</CardList>
		</Panel>
	);
}
