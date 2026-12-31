import type { DashboardSourcePort } from "../ports/dashboard-source-port";

type ConversationName = NonNullable<ReturnType<DashboardSourcePort["conversationName"]>>;

export type DashboardSnapshot = Readonly<{
	activity: ReturnType<DashboardSourcePort["activity"]>;
	agent: ReturnType<DashboardSourcePort["agent"]>;
	automation: ReturnType<DashboardSourcePort["automation"]>;
	// 応答に現れる会話セッションのうち、名前が分かるもの。
	conversationNames: Readonly<Record<string, ConversationName>>;
	conversations: ReturnType<DashboardSourcePort["conversations"]>;
	events: ReturnType<DashboardSourcePort["events"]>;
	generatedAt: string;
	homeAssistant: ReturnType<DashboardSourcePort["homeAssistant"]>;
	skills: ReturnType<DashboardSourcePort["skills"]>;
	startedAt: string;
	tasks: ReturnType<DashboardSourcePort["tasks"]>;
	workspace: ReturnType<DashboardSourcePort["workspace"]>;
}>;

export class DashboardService {
	constructor(
		private readonly dependencies: Readonly<{
			now: () => Date;
			sources: DashboardSourcePort;
			startedAt: Date;
		}>,
	) {}

	snapshot(): DashboardSnapshot {
		const { now, sources, startedAt } = this.dependencies;
		const activity = sources.activity();
		const conversations = sources.conversations();
		const tasks = sources.tasks();

		// 閉じた会話もタスクの依頼元や出来事に残るため、開いている会話だけでなく全体から集める。
		const sessionKeys = new Set([
			...conversations.map((conversation) => conversation.key),
			...tasks.tasks.flatMap(({ origin }) =>
				origin.kind === "conversation" ? [origin.session.key] : [],
			),
			...activity.flatMap(({ context }) => context.conversationSession ?? []),
		]);

		return {
			activity,
			agent: sources.agent(),
			automation: sources.automation(),
			conversationNames: this.#conversationNames(sessionKeys),
			conversations,
			events: sources.events(),
			generatedAt: now().toISOString(),
			homeAssistant: sources.homeAssistant(),
			skills: sources.skills(),
			startedAt: startedAt.toISOString(),
			tasks,
			workspace: sources.workspace(),
		};
	}

	#conversationNames(sessionKeys: ReadonlySet<string>): Record<string, ConversationName> {
		const names: Record<string, ConversationName> = {};

		for (const sessionKey of sessionKeys) {
			const name = this.dependencies.sources.conversationName(sessionKey);
			if (name != null) {
				names[sessionKey] = name;
			}
		}

		return names;
	}
}
