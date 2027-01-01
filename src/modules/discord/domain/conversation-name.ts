export type DiscordConversationName =
	| Readonly<{ kind: "guild_channel"; guildName: string; channelName: string }>
	| Readonly<{
			kind: "guild_thread";
			guildName: string;
			parentChannelName: string | null;
			threadName: string;
	  }>
	| Readonly<{ kind: "dm"; userName: string }>;
