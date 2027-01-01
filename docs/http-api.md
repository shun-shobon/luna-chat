# HTTPイベントAPI

ローカルHTTPでイベントを受け付けるAPIと、その応答を返す `http_respond` ツールを定める。待ち受けアドレス・ポートと信頼境界は [SPEC.md](./SPEC.md)、ツール配布範囲は [tools.md](./tools.md#ツールの一覧) にある。

## リクエストとレスポンス

`POST /events`（`Content-Type: application/json`）を受け付ける。同じサーバーは Assist の `POST /home-assistant/conversation`（[home-assistant.md](./home-assistant.md)）も受ける。それ以外のパス・メソッドは提供しない。

```ts
type HttpEventRequest =
	| {
			execution: "one_shot";
			response_mode: "async" | "wait";
			event: { type: string; data: JsonValue };
	  }
	| {
			execution: "conversation";
			response_mode: "async" | "wait";
			session_id: string;
			event: { type: string; data: JsonValue };
	  };
```

- `one_shot`（`session_id` 指定不可）は新しいセッションで実行して閉じる。`conversation`（`session_id` は 1〜128 文字）は `http:<session_id>` の会話セッションへ投入し、初回履歴なしで通常の集約・割り込み・アイドル終了を適用する。
- エージェントへは `http_request` 入力（`data: { payload: event.data, response_mode }`）として渡す。
- `async` は即座に `202 {"request_id":"..."}` を返す（結果取得 API はなし）。`wait` は実行完了まで接続を維持し、`http_respond` で指定されたステータスと JSON 本文を返す（未指定で正常終了なら `204`、失敗時は `500 {"error":"execution_failed","request_id":"..."}`）。
- 不正 JSON / スキーマ不一致は `400`、JSON 以外の Content-Type は `415`、受付停止中は `503`、受付処理の例外は `500 {"error":"internal_error"}`。認証・再送重複排除・アプリケーションタイムアウトは設けず、クライアント切断後も受理済みイベントの処理は続ける。

## `http_respond`

入力 `{ request_id, status(200〜599、204/205/304除く), body_json(有効なJSON文字列) }` を受け取り、実行完了後に待機中の HTTP リクエストへ応答する。

- `one_shot` にバックグラウンド実行が残っていても、最初の実行完了時点で応答を確定する（続きの実行は待たない）。
- 会話で複数リクエストが同じ実行にまとまる場合も `request_id` ごとに応答先を指定する。同一 `request_id` への2回目以降、待機外・`async` の `request_id` はツールの失敗とする。

## 内部設計

- `http_respond` は `request_id` 単位で応答を保持し、ワンショットの最初の実行完了フックまたは会話のバッチ完了通知（バッチ＋steer の全イベント ID を追跡）で待機中の HTTP リクエストを解決する。
