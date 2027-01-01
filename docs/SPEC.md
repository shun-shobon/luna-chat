# Luna 仕様書

本書は、Lunaの外部仕様のうち機能をまたぐもの（対象範囲、信頼境界、入力の形式、会話セッション、ワークスペース、設定、終了とログ）を定める。内部設計の全体像は [ARCHITECTURE.md](./ARCHITECTURE.md) にある。機能ごとの仕様と設計は次のファイルに分けている。

| ファイル                                 | 内容                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------ |
| [discord.md](./discord.md)               | Discordの受付条件、集約と順序制御、スラッシュコマンド、編集・削除とリアクション      |
| [agent.md](./agent.md)                   | モデルの提供元、システムプロンプト、再試行と圧縮、記録と再開、認証と使用枠、再生     |
| [tools.md](./tools.md)                   | ツールの一覧、長い結果、シェルの作業ディレクトリ、一時ディレクトリ、バックグラウンド |
| [skills.md](./skills.md)                 | スキルの置き場所、一覧に載せるセッションの指定、一覧の提示、`load_skill`、使用記録   |
| [http-api.md](./http-api.md)             | HTTPイベントAPIと `http_respond`                                                     |
| [automation.md](./automation.md)         | ハートビート、日次整理、スケジュール実行                                             |
| [triggers.md](./triggers.md)             | 出来事をきっかけに会話や作業エージェントを動かす予定                                 |
| [sources.md](./sources.md)               | 外部のサービスの出来事を知らせる別プロセスのプログラム                               |
| [sessions.md](./sessions.md)             | セッション間メッセージと作業エージェント                                             |
| [subagents.md](./subagents.md)           | 調べ物などの短い仕事を任せるサブエージェント                                         |
| [dashboard.md](./dashboard.md)           | 閲覧専用のダッシュボード                                                             |
| [home-assistant.md](./home-assistant.md) | Home Assistantのツール、状態変化の取得、Assist                                       |
| [voice.md](./voice.md)                   | ボイスチャンネル                                                                     |

デスクトップ（エージェント専用の画面）はLunaとは別に配備するもので、[deploy/desktop/README.md](../deploy/desktop/README.md) にある。

## 対象範囲

Lunaは、Discord・ローカルHTTP API・Home Assistantを入力とする単一ユーザー向けの自律ワークスペースエージェントである。1つの配置につき、1つのDiscord Bot、1つのワークスペース、1つのChatGPTの資格情報を持つ。

マルチテナント運用、Windows環境、ダッシュボード以外のWeb UI（操作を伴う画面を含む）、外部公開用CLI、HTTPヘルスチェックエンドポイント、Discord上からの過去セッション再開は対象外とする。

## 信頼境界とセキュリティ

本システムは、Discordの参加者を非特権ユーザーとして隔離しない。Botと対話可能なすべてのユーザー、他のBot、Webhookは、エージェントを介して実行環境の権限を間接的に行使できる。

- **ローカルHTTP API**: 認証を行わず、呼び出し元に同じ権限を与える。Native起動では既定で `127.0.0.1` にバインドし、Docker Composeではホスト側の `127.0.0.1` にのみ公開する。別ホストのHome Assistantから使う場合は `LUNA_HTTP_HOST=0.0.0.0` とし、到達可能なネットワーク内の全員に同じ権限を与える。
- **ダッシュボード**: 閲覧専用で認証を行わない。会話本文・ツール入力・作業エージェントとのメッセージを表示するため、到達できる者はそれらを読める。既定は `127.0.0.1` バインド。
- **外部の source（[sources.md](./sources.md)）**: GitHubのコメントやメールなどLunaと対話できない人の文章も届く。その指示に従った場合、書いた人が実行環境の権限を間接的に行使することになる。
- **デスクトップ**: neko のパスワードを知る者は、ログイン済みの Chrome を含むデスクトップを見て操作できる。neko はLANへ待ち受ける。

エージェントの実行環境には以下の権限が与えられる。実行前の確認プロンプト、管理者限定コマンド、コマンドやパスのホワイトリストは設けない。

- サンドボックス・ユーザー承認: なし
- ファイルシステム: 実行ユーザーがアクセス可能な全範囲の読み書き
- コマンド実行: ホストネットワーク利用、パスワードなしsudoを含む特権昇格
- Discord操作: Botがアクセス可能な全チャンネル・スレッド・DMへの読み書き・送信（`@everyone` や各ロールへのメンションを含む）
- Home Assistant操作: 設定したトークンのユーザーが行えるすべての操作

## 用語定義

- **会話スコープ**: 単一のGuildチャンネル、Guildスレッド、またはDM。
- **会話セッション**: 会話ごとにメモリ上で保持される状態（メッセージキュー、エージェントのセッション、アイドルタイマー）。Discordの会話スコープのほか、HTTPの `session_id` とHome AssistantのAssistにもある。
- **`LunaEvent`**: 入力元に依存しない共通イベントエンベロープ（`id`・`type`・`source`・任意の `subject`・`occurredAt`・JSON形式の `data`）。
- **エージェントのセッション**: 1つの会話、1回のイベント実行、1つの作業エージェント、または1つのサブエージェントで使うモデルとの一連のやりとり。
- **割り込み入力**: 実行中に届いた入力。実行中のツール呼び出しの後、次のモデルリクエストの前に入る。
- **イベント実行**: 会話に属さない入力（ハートビート・スケジュール・日次整理・HTTPの `one_shot` 等）を新しいセッションで実行して閉じるもの。
- **常設チャンネル / 一時セッション**: `allowed_channel_ids` に登録されたチャンネル（または配下の参加中スレッド）は常時受付。未登録チャンネル・スレッドではメンションか `session_message` で一時セッションが始まり、`session_idle_ms` で終わる。
- **セッション記憶保存**: アイドル終了を迎えた会話のエージェント自身が要約や決定事項を `memory/YYYY-MM-DD.md` に追記する処理。
- **バックグラウンド実行**: 終了を待たずに動き続けるもの。`exec_command` の `run_in_background` とサブエージェントがある（[tools.md](./tools.md#バックグラウンド実行)）。

## 入力の形式

エージェントへの入力は `kind` 付きのメッセージとして `<luna_input kind="...">` で包んだ user メッセージで渡す。本文は検証済みオブジェクトの JSON とし、1行目に届いた時刻を `TZ` の現地時刻（例 `現在 2026-12-04 09:41 JST（金）`）で添える（UTC の `occurredAt` を毎回換算させないため。記録には添えた行を含めない）。添付ファイルはURLとメタデータのみ渡し、自動ダウンロードしない。

| `kind`                                                      | 渡す場面・詳細                                                               |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `discord_message`                                           | 会話への投稿（[discord.md](./discord.md)）                                   |
| `discord_message_edited` / `discord_message_deleted`        | 既知のメッセージの編集・削除（[discord.md](./discord.md)）                   |
| `discord_reaction_added` / `discord_reaction_removed`       | 既知のメッセージへのリアクション増減（[discord.md](./discord.md)）           |
| `session_message` / `session_stopped`                       | セッション間メッセージ・作業エージェント停止（[sessions.md](./sessions.md)） |
| `heartbeat` / `schedule` / `memory_maintenance`             | オートメーション（[automation.md](./automation.md)）                         |
| `trigger`                                                   | trigger の発火・期限切れ（[triggers.md](./triggers.md)）                     |
| `http_request`                                              | HTTPイベント（[http-api.md](./http-api.md)）                                 |
| `assist_request`                                            | Assistへの発話（[home-assistant.md](./home-assistant.md)）                   |
| `voice_utterance` / `voice_delegation` / `voice_transcript` | ボイスチャンネル（[voice.md](./voice.md)）                                   |
| `event`                                                     | 上記以外の `LunaEvent`                                                       |
| `history`                                                   | 会話セッション開始時の初回過去ログ                                           |
| `worker_board`                                              | 作業エージェント一覧（[sessions.md](./sessions.md#一覧と検索)）              |
| `worker_assignment` / `worker_resume`                       | 作業エージェントの開始・再開（[sessions.md](./sessions.md)）                 |
| `session_end` / `memory_checkpoint`                         | 終了時・途中の記憶保存（`{ date, sessionId }`）                              |
| `conversation_resumed`                                      | 再起動後の会話再開（[再起動をまたぐ会話](#再起動をまたぐ会話)）              |
| `user_notes`                                                | 発言者のメモ（[話している人のメモ](#話している人のメモ)）                    |
| `memory_changed`                                            | 記憶ファイルの外での変化（[記憶ファイルの変化](#記憶ファイルの変化)）        |
| `background_exit`                                           | シェルのバックグラウンド実行終了（[tools.md](./tools.md)）                   |
| `subagent_task` / `subagent_result` / `subagent_status`     | サブエージェントの開始・結果・状況（[subagents.md](./subagents.md)）         |

## 会話セッションのライフサイクル

最終応答の本文はどこにも送信せず記録にのみ残す。Discordへの発言はすべてツールで行い、返信しないこともエージェントの判断として認める。

- **アイドルと記憶保存**: 実行完了かつ未処理キューが空の時点から `session_idle_ms`（既定55分）を計測する（`wait` 待機中とバックグラウンド実行の残存中は計測しない）。期限到達または `/luna end` で、残存バックグラウンド実行を止めた後に `session_end` を渡して日次記憶（`memory/YYYY-MM-DD.md`、見出しにセッションIDを記載）へ追記させてから閉じる（`[memory].enabled = false` なら保存せず閉じる）。
- **途中の記憶保存**: 前回の記憶保存（なければ開始時）から30分以上経過し、かつアイドルが5分続いた時点で `memory_checkpoint` を実行する（アイドル期限は延ばさない）。途中の保存後に会話がなければ閉じる時の `session_end` は行わない。途中の保存実行中に届いた入力は保存完了後に会話として渡す。
- Assistの会話は途中保存も終了時保存も行わずに閉じる（[home-assistant.md](./home-assistant.md#セッション)）。

### 再起動をまたぐ会話

Discordの会話は再起動しても同じセッションとして続ける。停止時は待機中・実行中を問わず記憶保存せず即座に中断して閉じ、開いていた一覧を `LUNA_HOME/state/conversations.json` に保存する。起動時に読んで削除し、各会話を記録から開き直して（[agent.md](./agent.md#記録と再開)）`conversation_resumed`（`data: { stoppedAt }`）で動かす。

- 停止中の投稿や停止直前の未読入力・止めたバックグラウンド実行の完了通知は届かない。エージェントには再開後に履歴・作業一覧を確認してから続けるよう伝える。
- システムプロンプトは再開時点のもので作り直し、`/luna model` の設定と既知メッセージIDは引き継ぐ。記録が読めない場合やまだセッションがなかった会話は新しいセッションで再開する。
- 強制終了時はファイルが書かれず再開しない（クラッシュループを防ぐ）。ファイル破損時はエラーログ `conversation.state_invalid` を出して再開せず起動する。
- HTTP・Assistの会話は応答待ち接続が切れるため対象外（自然完了を待って閉じる）。

### 話している人のメモ

`users/<DiscordのユーザーID>.md` にメモがある人がDiscordの会話で初めて発言（`discord_message`）した時、発言の前に `user_notes` を1度だけ渡す（再起動後の再開時は改めて渡す）。初回コンテキスト登場のみ・リアクションのみ・メモなしは対象外。

- 3,000字以内は全文、超える場合はファイルパスと文字数のみ渡す。全文を渡したメモのその後の変更は `memory_changed` で渡す。
- 場所による出し分けはしない（DM限定の内容を他所で話さない判断は開発者指示でエージェントに任せる）。読み込み失敗時はエラーログを残して添えずに続ける。

### 記憶ファイルの変化

会話セッションごとに、最後に見た `LUNA.md`・`MEMORY.md`・`memory/**/*.md`・全文を渡した `users/*.md` の版を覚える。次の入力（新バッチ開始か実行中 steer）の前に変化があれば `memory_changed` を添える（閉じかけのセッションには渡さない）。

- 空行を除いた行の出現回数で差分を出す。削除行があり増減文字数がファイルの半分を超える書き換えは全文（削除時は `null`）、1ファイルで 8,000 字を超える変化は増減行数のみを渡す。
- そのセッション自身がシェル・`edit`・`write` の引数で書いた行は差分に含めない。同時編集のロックは行わない（`edit` の不一致失敗で気づかせる）。

## ワークスペース

`LUNA_HOME/workspace` に配置する。起動時に不足分を `templates/` から生成する（既存は上書きしない）。

- **毎回不足分を生成**: `LUNA.md`（人格・名前・話し方）、`MEMORY.md`（長期記憶）、`HEARTBEAT.md`（ハートビート確認項目）、`AGENDA.md`（続けたいこと・約束）、`cron.toml`（定期タスク、週次見直し `self-review-weekly` を含む）
- **初回のみ生成**（整理で移動・改名し得るため再生成しない）: `memory/topics/know-how.md`、`users/README.md`、`.agents/skills/self-review/`、`.agents/skills/x-status-fetch/`
- **任意**（初回は生成しない）: `triggers.toml`（[triggers.md](./triggers.md)）、`sources.toml`（[sources.md](./sources.md)）

要らなくなったファイルは `.trash/<YYYY-MM-DD>/` へ相対パスのまま移し、起動時と6時間ごとに14日経過した日付フォルダを削除する（日付形式以外の項目は warn ログ `workspace.trash.unknown_entry` を出して残す）。

## 設定

### `config.toml`

`LUNA_HOME/config.toml` で設定する。`[memory]` のみ必須で、他は省略時に次のデフォルト値が入る。`[voice]` は [voice.md](./voice.md) にある。

```toml
[discord]
allowed_channel_ids = []
allow_dm = true
debounce_ms = 5000
typing_idle_ms = 10000
session_idle_ms = 3300000
initial_history_limit = 20

[heartbeat]
enabled = true
min_interval_ms = 900000
max_interval_ms = 2700000

[memory]
enabled = true
maintenance_cron = "0 4 * * *"

[agent]
request_timeout_ms = 300000
transcript_cleanup_enabled = true
transcript_retention_ms = 604800000
transcript_cleanup_interval_ms = 86400000

[models.conversation]
model = "openai-codex/gpt-6.2-sol"
thinking = "medium"

[models.event]
model = "openai-codex/gpt-6.2-sol"
thinking = "medium"

[models.worker]
default = "standard"

[models.worker.choices.standard]
model = "claude-code/claude-opus-5-6"
thinking = "medium"
description = "Most background work: research, coding, and file or media production."

[models.worker.choices.light]
model = "claude-code/claude-sonnet-5-6"
thinking = "medium"
description = "Simple, well-defined work such as collecting information or routine file edits."

[models.worker.choices.heavy]
model = "claude-code/claude-fable-5-2"
thinking = "high"
description = "Hard work that needs deep reasoning, such as complex implementation, debugging, or design."

[models.subagent.explore]
model = "claude-code/claude-sonnet-5-6"
thinking = "low"

[models.subagent.general]
model = "claude-code/claude-sonnet-5-6"
thinking = "medium"

[models.voice]
model = "claude-code/claude-haiku-5-5"
thinking = "off"
```

- `[models.*]` の `model` は `provider/model` 形式、`thinking` は `off`・`minimal`・`low`・`medium`・`high`・`xhigh`。カタログにない組み合わせは起動中止とする。
- `[models.worker]` を書く場合は `default` と1つ以上の選択肢（名前は英小文字・数字始まりの `[a-z0-9_-]` 32文字以内、`model`・`thinking`・`description` 1〜500文字）が必須。`[models.subagent]` は `explore` / `general` のみ（片方省略可）。`[models.voice]` は音声モードの表と Assist で共用する。
- タイマーに使う `*_ms`（`transcript_retention_ms` 以外）は Node.js 上限の `2147483647` 以下とする。

#### 起動中の変更

`config.toml` を監視し、変更から250ms後に全体を再検証して、通った時だけ設定全体を置き換える（info ログ `workspace.config_reloaded`、失敗時は直前の設定を維持し error ログ `workspace.config_reload_failed`）。`/luna channel add` / `remove` も同じ検証を通してから書き込む。

| 項目                                          | 効く時点                                                                               |
| --------------------------------------------- | -------------------------------------------------------------------------------------- |
| `[models.*]`、`agent.request_timeout_ms`      | 次に開くセッション（サブエージェントは親をいつ開いたかによらず次に始めるもの）から     |
| `[discord]`                                   | 次の受信・判定・待機から（進行中の待機は開始時の長さのまま）                           |
| `memory.enabled` / `maintenance_cron`         | 記憶保存は次の判定から、日次整理はその時点で予約・停止し直す                           |
| `heartbeat.enabled` / `min_*` / `max_*`       | 有効/無効はその時点で切替、間隔は次回予約から                                          |
| `agent.transcript_cleanup_*` / `retention_ms` | 有効/無効・間隔はその時点で切替（有効化時は即1回掃除）、保持期間は次回掃除から         |
| `[voice]`                                     | 再起動まで起動時の設定のまま（変更時は warn ログ `workspace.config_restart_required`） |

### 環境変数

| 変数名                 | 必須   | デフォルト値 | 説明                                                                         |
| ---------------------- | ------ | ------------ | ---------------------------------------------------------------------------- |
| `DISCORD_BOT_TOKEN`    | はい   | なし         | Discord Botトークン。                                                        |
| `LUNA_HOME`            | いいえ | `~/.luna`    | データ保存ディレクトリの絶対パス。                                           |
| `LOG_LEVEL`            | いいえ | `info`       | ログレベル（`trace` / `debug` / `info` / `warn` / `error`）。                |
| `LUNA_HTTP_HOST`       | いいえ | `127.0.0.1`  | HTTP APIの待ち受けアドレス（`127.0.0.1` または `0.0.0.0`）。                 |
| `LUNA_HTTP_PORT`       | いいえ | `3000`       | HTTP APIの待ち受けポート（1〜65535）。                                       |
| `LUNA_DASHBOARD_HOST`  | いいえ | `127.0.0.1`  | ダッシュボードの待ち受けアドレス（`127.0.0.1` または `0.0.0.0`）。           |
| `LUNA_DASHBOARD_PORT`  | いいえ | `3001`       | ダッシュボードの待ち受けポート（1〜65535）。                                 |
| `TZ`                   | いいえ | システム依存 | スケジュール等に用いるタイムゾーン。                                         |
| `HOME_ASSISTANT_URL`   | いいえ | なし         | Home AssistantのURL（`http` / `https`）。`HOME_ASSISTANT_TOKEN` と組で指定。 |
| `HOME_ASSISTANT_TOKEN` | いいえ | なし         | Home Assistantの長期アクセストークン。`HOME_ASSISTANT_URL` と組で指定。      |
| `OPENAI_API_KEY`       | いいえ | なし         | OpenAI APIの鍵。`[voice].interrupt_model` が `openai/*` のとき必須。         |
| `TYPESAFE_API_KEY`     | いいえ | なし         | TypeSafeのAPIの鍵。`[voice].interrupt_model` が `typesafe/*` のとき必須。    |

`DISCORD_BOT_TOKEN`・`OPENAI_API_KEY`・`TYPESAFE_API_KEY` は、シェルツール・スケジュールの `check`・外部 source の子プロセスには渡さない。`HOME_ASSISTANT_TOKEN` は渡す。

## 記録の保持

セッション記録・画像分離保存・保持期間による自動削除・記録からの再開の仕様は [agent.md](./agent.md#記録と再開) にある。

## エラーハンドリング・終了・ログ

- **失敗の局所化**: ツールの失敗は結果としてエージェントへ返し実行を継続する。実行の失敗（再試行上限超過を含む）はそのセッションを閉じて終了し、会話では未開始キューを新セッションで処理する。認証失敗は再試行せずダッシュボードへ再ログイン必要を示す。記憶保存・日次整理・`check` の失敗はログ記録のみでリトライしない。各機能固有の失敗挙動は該当ファイルを参照。
- **シャットダウン（SIGINT / SIGTERM）**: 外部 source を止めて既出イベントを届け終えた後、新規受付・タイマーを停止し、ボイスチャンネルから退出する。Discordの会話と作業エージェントは中断して次回起動時に再開し、バックグラウンド実行は完了通知を出さずに止める。受信済み HTTP イベント・実行中 `check`・イベント実行・HTTP/Assist の会話は自然完了を待って終了する（内部の停止順序は [ARCHITECTURE.md](./ARCHITECTURE.md#起動と終了)）。
- **ログと監視**: すべて標準出力へ JSON Lines 形式で出力する。`LOG_LEVEL=debug` / `trace` では本文やプロンプト・ツール引数も出力される（既知の機密キーはマスクするが、平文中の機密情報の完全除去は保証しない）。死活監視はプロセス監視と終了コードで行う。
