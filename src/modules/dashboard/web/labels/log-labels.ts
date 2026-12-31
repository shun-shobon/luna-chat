// 直近の出来事に出すログの名前。ここにないイベント名はそのまま見せる。
const LOG_EVENT_LABELS: Readonly<Record<string, string>> = {
	"application.started": "起動完了",
	"application.shutdown_started": "終了開始",
	"application.shutdown_completed": "終了完了",
	"conversation.message_accepted": "メッセージ受信",
	"conversation.session_opened": "会話セッションを開始",
	"conversation.session_restore_failed": "会話セッションを開き直せない",
	"conversation.run_started": "会話の実行開始",
	"conversation.run_finished": "会話の実行完了",
	"conversation.session_closed": "会話セッション終了",
	"conversation.operation_failed": "会話の処理に失敗",
	"event.execution_started": "イベント実行開始",
	"event.execution_completed": "イベント実行完了",
	"event.execution_failed": "イベント実行に失敗",
	"worker.run_failed": "作業エージェントの実行に失敗",
	"worker.stop_notice_failed": "作業エージェントの停止の通知に失敗",
	"tool.succeeded": "ツール実行",
	"tool.failed": "ツール失敗",
	"automation.schedule.check_skipped": "スケジュールのcheckで見送り",
	"automation.schedule.check_failed": "スケジュールのcheck失敗",
	"home_assistant.ws.connected": "Home Assistantに接続",
	"home_assistant.ws.disconnected": "Home Assistantから切断",
	"home_assistant.ws.auth_failed": "Home Assistantの認証に失敗",
	"trigger.fired": "triggerの発火",
	"trigger.delivery_failed": "triggerを届けられない",
	"trigger.unavailable": "発火できないtrigger",
	"trigger.config_invalid": "triggers.tomlが不正",
	"source.failed": "sourceの失敗",
	"source.line_invalid": "sourceの不正な行",
	"source.config_invalid": "sources.tomlが不正",
};

export function logEventLabel(event: string): string {
	return LOG_EVENT_LABELS[event] ?? event;
}
