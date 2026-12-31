import type { ConversationSession } from "../../conversation/domain/conversation-session";
import type { LunaEvent } from "../../event/domain/luna-event";

// source が知らせるイベントの種類と、条件に使える項目の名前。triggers.toml の検証に使う。
export type TriggerEventType = Readonly<{
	type: string;
	fields: readonly string[];
	// 届け先を省略できるか。イベントを受け付けた会話が決まる種類だけが真になる。
	hasReceiver: boolean;
}>;

export type TriggerEvent = Readonly<{
	event: LunaEvent;
	fields: Readonly<Record<string, string | null>>;
	// このイベントを入力として受け付けた会話。
	receiver?: ConversationSession | undefined;
}>;
