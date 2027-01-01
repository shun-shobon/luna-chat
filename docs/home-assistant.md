# Home Assistant 連携

Home Assistant（以下 HA）のツール・状態変化の取得・Assist の会話エージェントとしての応答を定める。環境変数の引き継ぎと権限の信頼境界は [SPEC.md](./SPEC.md)、ツールの配布範囲は [tools.md](./tools.md#ツールの一覧) にある。

## 有効にする条件

`HOME_ASSISTANT_URL` と `HOME_ASSISTANT_TOKEN` を組で指定するとツールと WebSocket 接続が有効になる（片方のみは起動中止）。Assist の会話エージェントは HA 接続がなくても受け付ける。

## ツール

REST API（`/api/...`）へ Bearer 認証で送り、15秒タイムアウトとする。2xx 以外・タイムアウト・接続失敗は応答本文を含めたツールの失敗とする。`domain`・`service` は `^[a-z0-9_]+$`、`entity_id` は `^[a-z0-9_]+\.[a-z0-9_]+$` で検証する。

| ツール             | 主な入力                                                   | 結果・挙動                                                                                   |
| ------------------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `ha_list_entities` | `{ domain?, area?, name?, entity_ids?, max?(既定200) }`    | `entity_ids` 優先 → `domain` → `area` → `name`（大小無視部分一致）で絞る。属性なし要約を返す |
| `ha_get_state`     | `{ entity_id }`                                            | 属性を含む状態オブジェクト。存在しなければ失敗                                               |
| `ha_list_services` | `{ domain? }`                                              | ドメインごとのサービス・フィールド説明一覧                                                   |
| `ha_call_service`  | `{ domain, service, entity_id?, data?, return_response? }` | `changed_states`（`return_response: true` 時は `service_response` も）を返す                 |

- `ha_list_entities` で `area` を指定した場合のみ WebSocket でエリア・デバイス・エンティティ登録情報を取得し（5分キャッシュ、未接続時は失敗）、各要素に `area` と `device` を付ける。

## WebSocket 接続と状態変化

起動時に `ws(s)://.../api/websocket` へ接続して `state_changed` を購読する。30秒ごとに ping（10秒以内に pong なければ切断）、切断・認証失敗時は 5・10・30・60秒（以後60秒）で再接続する（切断中の変化は補完しない）。状態はログ（`home_assistant.ws.*`）とダッシュボードに出す。

変化前後ともに状態があり `state` の値が変わったもの（属性のみ変化は除外）を `home_assistant.state_changed.v1` イベント（`data: { entity_id, friendly_name, old_state, new_state, unit, device_class }`）として `triggers.toml`（[triggers.md](./triggers.md)）へ流す。

## Assist の会話エージェント

HA のカスタム統合 [ha-luna](https://github.com/shun-shobon/ha-luna) から HTTP API と同じサーバーの `POST /home-assistant/conversation` を受ける。

### リクエスト・レスポンス

入力は `{ text(1字以上), language, conversation_id(1〜128字), device_id, satellite_id, device_name, area_name, user_name }`、応答は `{ speech: string | null, continue_conversation: boolean }`。

- `assist_respond` 成功時点で即座に HTTP 応答を返し、実行は継続する。`assist_respond` なしで正常終了すれば `200 {"speech":null,"continue_conversation":false}`、失敗・シャットダウン中断時は `500 {"error":"execution_failed"}`。
- 不正 JSON は `400 {"error":"invalid_json"}`、スキーマ不一致は `400 {"error":"invalid_request"}`、JSON 以外の Content-Type は `415`、受付停止中は `503 {"error":"unavailable"}`。

### セッション

`device_id` があれば端末ごと（`home_assistant:assist:device:<device_id>`）、なければ会話IDごと（`home_assistant:assist:conversation:<conversation_id>`）の会話セッションとする。

| 項目               | Assist の会話                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| モデル             | `[models.voice]`（[SPEC.md](./SPEC.md#configtoml)）                                                        |
| システムプロンプト | Assist 用開発者指示、`LUNA.md`、`MEMORY.md`、家の一覧（skill一覧は含めない）                               |
| ツール             | `assist_respond`、`assist_announce`、`ha_get_state`、`ha_call_service`、`session_start`、`session_message` |
| 入力・記憶         | 集約なし（即時投入）、初回履歴なし、`worker_board`・`memory_changed`・記憶保存なし                         |

- 汎用ツールを渡さないのは説明トークン削減と返答前の寄り道防止のため。HA 未接続時は家の一覧・`assist_announce`・`ha_*` ツール・聞き取り中の準備を無効化する。

### 家の一覧

HA で「音声アシスタントに公開（Expose）」したエンティティを対象とする（取得には管理者トークンが必要。取得不可なら error ログ `assist.home_unavailable` でリクエスト失敗）。

- セッション開始時に公開エンティティ（`entity_id`・名前・エリア）と対象ドメインのサービス・引数名をシステムプロンプト末尾へ入れる。
- 発話ごとに公開エンティティの最新 `state` と属性を `assist_request` の `data.home` へ添える（HA 未接続時は `null`）。非公開エンティティも `entity_id` が分かれば操作できる。

### 返事・操作・読み上げ

- **`assist_respond`**: `{ request_id, speech(1〜2000字), actions?(1〜10件), continue_conversation?(既定 false) }`。`actions` を順に実行し全成功後に `speech` を返す（1回のリクエストで操作と返事を完結させるため）。途中で失敗したら残りを止めて `speech` も返さず失敗とし、済んだ操作と失敗内容を伝える。既応答・待機外 ID・HA 未接続時の `actions` は何も実行せず失敗とする。
- **作業の委任と `assist_announce`**: 時間がかかる作業は `assist_respond` で受けた旨を伝えた後に `session_start` で任せ、結果は `{ kind: "assist_device", deviceId }` 宛ての `session_message` で受ける。応答待ちリクエストがない時の発話は `assist_announce`（`{ speech(1〜2000字) }`）で `assist_satellite.announce` を呼ぶ（120秒タイムアウト）。進行中の聞き取りや返事を打ち切らないよう、端末が `idle` になるまで最大60秒待ってから呼ぶ。

### 聞き取りの間の準備

WebSocket で `assist_satellite.*` の `state` が `listening` になった時点で、エンティティ登録情報から端末の `device_id` を求め、セッション開始とモデル提供元の事前準備（[agent.md](./agent.md#cliプロセスの使い回しと準備)）を行う（生成は送らない）。

- 準備中に発話が届いたら同じ準備の完了を待つ。発話が届かないまま5分経ったら準備セッションを閉じる。
- 端末調査失敗は warn ログ `assist.prepare_failed` に留め、発話到着時に開き直す。応答ごとに `assist.responded`（`listeningMs`・`responseMs`）を info ログ出力する。

## 内部設計

- **1本の WebSocket で購読と RPC を兼用**: `HomeAssistantConnection` が認証・購読・ping・再接続に加え、登録情報と公開一覧（`homeassistant/expose_entity/list`）の要求も同じ接続で処理する。
- **HA の `async_prepare` を使わない理由**: `async_prepare` には言語しか渡らず対象端末が特定できないため、`assist_satellite.*` の `listening` 遷移をトリガーに自前で準備する。
- **`AssistResponseRegistry` の即時解決**: `http_respond` と異なり `assist_respond` 呼び出し時点で応答 Promise を解決する（音声の待ち時間を縮め、返答後も `session_start` 等の処理を続けられるようにするため）。`actions` は応答待ちを確認してから実行し、未応答のまま実行が終われば `onBatchSettled` で `speech: null` または失敗として解決する。
- **`conversation` との分離**: 軽量セッション判定（`isLightweight`）と事前準備（`prepare`）はコンポジションルートから注入し、`conversation` が `home-assistant` に依存しない境界を保つ。
