// 会話の場所を人が読める名前で表したもの。
export type DiscordConversationName =
	| Readonly<{ kind: "guild_channel"; guildName: string; channelName: string }>
	| Readonly<{
			kind: "guild_thread";
			guildName: string;
			// 親チャンネルを読む権限がなければ null になる。
			parentChannelName: string | null;
			threadName: string;
	  }>
	| Readonly<{ kind: "dm"; userName: string }>;
