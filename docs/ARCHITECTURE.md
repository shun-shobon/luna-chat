# Luna アーキテクチャ設計書

本書は、Lunaの内部設計のうち機能をまたぐもの（モジュール構成、依存の方向、会話セッションの状態遷移、起動と終了）を定める。機能ごとの内部設計は、[SPEC.md](./SPEC.md) の一覧にある各ファイルの「内部設計」の節にある。

## 設計方針

Lunaは、単一のNode.jsプロセス内でDiscordとHTTPの会話、イベント実行、作業エージェント、サブエージェントを並行処理する、モジュラーヘキサゴナルアーキテクチャとして構築される。

1. **外部境界の分離**: Discord、エージェントの実行基盤（pi）、ファイルシステム、システムクロックをドメインおよびアプリケーション層から分離する。
2. **スコープ単位の直列化と並行性**: 会話スコープ内の状態変更は直列化し、異なるスコープ間は並行動作させる。
3. **影響範囲の局所化**: モデルへのリクエストの失敗、ツールの失敗、実行の失敗の影響範囲を分離する。ツールの失敗は実行を止めずにエージェントへ返す。

## システムコンテキスト

```text
Discord Gateway ─► discord ─► conversation ──────────┐
ローカルHTTP ────► http ─────► conversation ──────────┤
                           └──► event executor ───────┼─► AgentRuntimePort ─► pi Agent ─► ChatGPT（openai-codex）／Claude Code CLI（claude-code）／Antigravity CLI（antigravity）
automation sources ──────────► event executor ────────┤        │ セッションごとのツール
Home Assistant ──► home-assistant ─► conversation ──────┤        │
外部の source（子プロセス）─► source ─► trigger ─► conversation / worker / event executor
Discord VC ──► voice ─► conversation ───────────────────┤        │
worker service（作業エージェント）────────────────────┘         ▼
      ▲  session_start / session_message / session_stop    tool（Discord・セッション間メッセージ・HTTP応答・待機）
      └──────────────────────────────────────────────────── と汎用ツール（シェル・ファイル・Web・画像）

ブラウザ ─► dashboard ─► 各モジュールの snapshot / 直近ログ / セッション記録のトークン使用量（読み取りのみ）

外部リソース: LUNA_HOME / マウントされたファイルシステム / stdout / ChatGPTのバックエンド / Claude Code CLI（子プロセス）とAnthropic API / Antigravity CLI（子プロセス）とCloud Code Assist / Home Assistant（REST・WebSocket）/ TTSエンジン
```

- エージェントループとツールの実行は常にLunaのプロセス内で行う。`claude-code` と `antigravity` だけは、モデルとの通信をそれぞれのCLIの子プロセスに任せ、その要求をループバックの中継で受けて中身をLunaのものにする（[agent.md](./agent.md)）。
- ダッシュボードは、HTTP APIとは別のHonoサーバーとして別ポートで待ち受け、Viteでビルドしたページ（React）を配信する。

## ソースコード構成

```text
src/
├── modules/
│   ├── discord/         # Discord Gateway/REST, Discordツール, 宛先から会話への解決
│   │   ├── domain/
│   │   ├── application/
│   │   ├── ports/
│   │   └── adapters/
│   ├── conversation/    # 会話セッション管理, 入力バッチ, アイドルタイマー
│   ├── agent/           # エージェントのセッション（pi）, 汎用ツール, サブエージェントの実行, ChatGPTの認証・使用枠, Claude Code と Antigravity のプロバイダ
│   ├── event/           # 共通イベントエンベロープ, ワンショット実行
│   ├── http/            # HTTPイベント受付, 応答ツール, 待機中の応答管理
│   ├── tool/            # ツールの定義と実行元, ツール集合, 待機ツール
│   ├── automation/      # ハートビート, スケジュール, 日次整理, 記録の掃除
│   ├── messaging/       # セッション間メッセージの宛先と配送
│   ├── worker/          # 作業エージェントの実行と再開, 一覧, 停止の通知
│   ├── trigger/         # 出来事の条件の照合, 発火と期限切れ, 届け先への受け渡し
│   ├── source/          # 外部の source の実行と再実行, 知らされた行の検証, 失敗の通知
│   ├── home-assistant/  # HAのツール, WebSocket購読, 状態変化のイベント, Assistの会話エージェント
│   ├── workspace/       # ファイル初期化, 設定読込, cron監視
│   ├── dashboard/       # 状態スナップショットとトークン使用量の集約, 閲覧用ページ（web/）
│   ├── voice/           # ボイスチャンネルの参加, 聞き取り, 読み上げ
│   └── observability/   # 構造化ログ, 秘匿情報マスク, 直近ログの保持
├── runtime/             # コンポジションルート, 外部との接点, エントリポイント, 開発者指示
└── shared/              # 機能に依存しない汎用関数・型
```

各モジュールは必要なレイヤーのみを保持する。モジュール間をまたぐビジネスロジックは、それを実行する上位のアプリケーション層に配置する。

## モジュールの責務

| モジュール       | 主な責務・所有する概念                                                                                         | 公開インターフェース（ポート）                                                                                                       | 主なアダプター                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `discord`        | メッセージ正規化、スコープ判定、Discordツール                                                                  | イベント変換、ツールプロバイダ、Discord API呼び出し、Gateway購読                                                                     | discord.js Gateway/REST                                                                           |
| `conversation`   | セッション状態、入力キュー、アイドル監視、記憶保存、記憶ファイルの変化の配布、モデル設定                       | `accept`、`prepare`、`acceptFollowUp`、`remember`、`configure`、`endSession`、`typing`、`stopIntake`、`drain`                        | Discordコントローラー、履歴取得                                                                   |
| `agent`          | エージェントのセッション、再試行、圧縮、記録と記録からの再開、汎用ツール、サブエージェントの実行、認証と使用枠 | `open`・`restore`（セッションの `run`・`steer`・`prepare`・`abort`・`setModel`・`close`）、`listModels`、`status`、`ModelStreamPort` | pi-agent-core、pi-ai、pi-coding-agent、ファイル                                                   |
| `event`          | 共通イベント（`LunaEvent`）と入力メッセージへの変換、ワンショット実行                                          | `execute`                                                                                                                            | なし（EventExecutorがセッションを開いて実行する）                                                 |
| `http`           | HTTPイベントの検証、受付、完了待ち応答                                                                         | `submit`、`stopIntake`、`drain`                                                                                                      | Hono、`http_respond` ツール                                                                       |
| `tool`           | ツールの定義、実行元（`ToolOrigin`）、ツール集合、待機                                                         | `defineTool`、`createToolSet`（`bind`・`release`）、`OpenAgentSession`、`RestoreAgentSession`                                        | 待機ツール                                                                                        |
| `automation`     | ハートビート、スケジュール、日次整理のイベント発火、checkの判定、記録の掃除                                    | `startAutomation`、`stopIntake`、`drain`                                                                                             | タイマー、cronスケジューラ、ファイル監視、check子プロセス                                         |
| `messaging`      | メッセージの宛先と送り主の表現、配送先の選択                                                                   | `SessionMessenger`（`send`）、`ConversationAddressPort`                                                                              | `session_message` ツール                                                                          |
| `worker`         | 作業エージェントの動作と停止、実行の続け方と再開、一覧、停止の通知                                             | `begin`、`receive`、`stop`、`search`、`show`、`recent`、`start`、`stopIntake`、`drain`                                               | JSONファイルストア、`session_start`・`session_stop`・`session_list`・`session_show` ツール        |
| `trigger`        | 条件の照合、発火の回数とcooldown、期限切れ、届け先ごとのまとめ                                                 | `TriggerService`（`publish`・`reload`・`settleDeliveries`・`start`・`stopIntake`・`drain`・`snapshot`）、`TriggerEventPort`          | `triggers.toml`、`state/triggers.json`                                                            |
| `source`         | 外部の source の設定、実行と待機、失敗の数え方、知らされた行の検証                                             | `SourceService`（`load`・`start`・`stop`・`snapshot`・`eventTypes`）                                                                 | `sources.toml`、子プロセス、`state/sources.json`                                                  |
| `home-assistant` | HAのツール、WebSocketの接続、状態変化のイベント、Assistの発話と応答待ち                                        | ツールプロバイダ、`StateChangeSource`、`AssistService`（`submit`・`prepare`・`stopIntake`）                                          | fetch（REST）、Node.js標準の `WebSocket`、Honoのルート                                            |
| `skill`          | skillの探索と一覧、読み込み、使用記録                                                                          | `SkillCatalog`（`scan`）、`SkillLibrary`（`recordLoaded`・`status`）、`load_skill`                                                   | pi-coding-agent、ファイルシステム                                                                 |
| `workspace`      | ディレクトリ初期化、設定ファイル（TOML）の読み書き・監視、ゴミ箱                                               | 初期化、プロンプト読み込み、スケジュール読み書き                                                                                     | ファイルシステム、`smol-toml`、Zod                                                                |
| `voice`          | ボイスチャンネルの参加・紐づけ・モード、聞き取りとターン確定、表の返事と割り込み、裏への依頼                   | ツールプロバイダ、`VoiceChannelService`（`isBound`・`onBatchSettled`・`stop`）                                                       | `@discordjs/voice`、`opusscript`、speech.cpp（WebSocket・HTTP）、pi-ai の `classify`              |
| `dashboard`      | 各モジュールの状態とセッション別トークン記録の集約、閲覧用ページ                                               | `snapshot`、`TokenUsagePort`（`dailyUsage`）                                                                                         | Hono（`/`、`/assets/*`、`/api/snapshot`、`/api/usage`）、セッション記録のファイル、React のページ |
| `observability`  | 構造化ログ出力、ログレベル制御、秘匿情報のマスキング、直近ログの保持                                           | ロガーポート、直近ログの一覧                                                                                                         | 標準出力（pino、JSON Lines）、メモリ上のリングバッファ                                            |
| `runtime`        | オブジェクトグラフの構築、起動・終了ライフサイクルの配線                                                       | プロセスエントリポイント（`citty` のサブコマンド `start`・`login`・`replay`）                                                        | シグナルハンドラー                                                                                |

## 依存関係の方向

- ドメイン層は同一モジュール内のアプリケーション層やアダプター層をインポートしない。
- アプリケーション層はドメイン層とポート（インターフェース）のみに依存する。
- アダプター層はポートを実装し、外部ライブラリやI/Oを扱う。
- ダッシュボードのページ（`dashboard/web/`）はブラウザで動くため、同じモジュールのdomain層と `shared` にだけ依存する。サーバー側のレイヤーと `node:` の import は `pnpm run lint` がエラーにする。

```text
discord      ──► event / tool / messaging（型のみ） / trigger（型のみ）
http         ──► conversation / event / tool
home-assistant ──► conversation（型のみ） / event（型のみ） / tool / trigger（型のみ） / messaging（型のみ）
conversation ──► event / tool / agent（型のみ）
automation   ──► event / workspace
event        ──► tool / agent（型のみ）
messaging    ──► tool / event（型のみ） / conversation（型のみ）
worker       ──► messaging / event / tool / agent（型のみ）
trigger      ──► messaging / event / conversation（型のみ）
source       ──► trigger（型のみ） / event（型のみ）
tool         ──► agent（型のみ）
skill        ──► agent（型のみ）
dashboard    ──► agent / automation / conversation / event / worker / trigger / source / skill / home-assistant / observability（型のみ）
voice        ──► tool / agent（型のみ） / conversation（型のみ） / event（型のみ） / workspace（型のみ）
all          ──► observability
runtime      ──► 全モジュール (composition root)
```

各モジュールは `LoggerPort` に依存する。会話セッション・イベント・ジョブ・作業エージェントの識別子は `child(context)` で束ね、出力は `info`・`warn`・`error` の詳細（常に出す）と本文（`LOG_LEVEL` が `debug` 以下のときだけ標準出力に出す）で渡す。秘匿フィールドは任意の深さで大文字小文字を問わず伏せる必要があり、パス指定の pino の redact では表せないため、自前の直列化で伏せる。

## ドメインモデル

```ts
type ConversationScope =
	| { kind: "guild_channel"; guildId: string; channelId: string }
	| { kind: "guild_thread"; guildId: string; parentChannelId: string; threadId: string }
	| { kind: "dm"; channelId: string; userId: string };

type LunaEvent = {
	id: string;
	type: string;
	source: string;
	subject?: string;
	occurredAt: string;
	data: JsonValue;
};

type ConversationSession = {
	key: string;
	source: string;
	context: JsonValue;
};
```

## 会話セッションの状態遷移

```text
ABSENT
  │ accepted input
  ▼
COLLECTING ── dispatch ready ──► OPENING ──► RUNNING ◄── 実行中の入力は steer
     ▲                                          │ run 完了
     │                                          ▼
     └──── queued input / debounce ◄──────── IDLE ◄──────────┐
                                                │ │ 間隔と短いアイドル │ run 完了
                                                │ └──► RUNNING（memory_checkpoint）
                                                │ idle deadline / end / shutdown
                                                ▼
                                       RUNNING（session_end）
                                                │
                                                ▼
                                            CLOSING ──► ABSENT
```

- 会話スコープごとにアクター（Mailboxパターン）を1つ保持し、状態変更を直列に処理する。
- 実行中に届いた投稿は、キューに積まずにすぐセッションへ steer する。pi はそれを実行中のツール呼び出しの後、次のLLMリクエストの前に入れる。
- `isImmediate(event)` が真の入力（ボイスチャンネルの入力）と、Assistの会話へのすべての入力は、debounce と入力中の待機を飛ばす。
- Assistの会話は、端末が聞き取りを始めた時に、入力のないまま `OPENING` を経て `IDLE` に入ることがある（[home-assistant.md](./home-assistant.md#聞き取りの間の準備)）。
- `RUNNING` の中の再試行待ちと圧縮中は、エージェントのセッションの `status()` から読み、ダッシュボードには `retry_wait`・`compacting` として出す。
- `IDLE` に入る時、バックグラウンド実行が残っていればアイドルタイマーの代わりに `waitForBackground()` を待つ。通知が届けば同じセッションで `RUNNING` に戻り、通知なしにすべて止まっていればアイドルタイマーを始める。待っている間に入力が届いた場合は、トークンを進めて待ちの結果を捨てる。
- 記憶保存（`session_end`）を始める前に `stopBackground()` を呼ぶ。
- 途中の記憶保存（`memory_checkpoint`）のタイマーはアイドルタイマーと同じトークンで管理し、入力が届けば両方を止める。途中の保存の実行中に届いた入力は steer せずにキューへ積み、完了後にすぐ会話として渡す。完了後はアイドルの期限を延ばさず、残りの時間で `IDLE` に戻る。
- 話している人のメモも `ConversationMemoryPort` が読む。渡した人と版をセッションごとに覚え、以後の変化は記憶ファイルと同じ差分で返す。イベントから話した人のIDを取り出す関数はコンポジションルートが渡し、`conversation` は `discord` に依存しない。
- 記憶ファイルの版（`ConversationMemoryPort`）は、セッションファクトリーが開いた時に覚えさせ、シェル・`edit`・`write` の呼び出しの引数をセッションごとに受け取って自分で書いた行の見分けに使い、閉じる時に忘れる。差分は次の入力（バッチの開始か steer）の直前に1回だけ読む。
- Discordの会話は、停止の指示を受けるとどの状態からでも `CLOSING` へ移り、開いていたことを `ConversationStatePort` に残す。起動時は `conversation_resumed` を最初の入力として `COLLECTING` から始め、`OPENING` で新しく開く代わりに記録から開き直す。対象とするかは会話セッションの `source` で決め、`conversation` は `discord` に依存しない。
- アクターはセッションが知っているIDの集合を持つ。受け付けた入力と初回コンテキストのイベントID、`remember` で渡されたIDを加え、セッションを閉じる時にキューに残った入力のIDだけにする。`acceptFollowUp(input, targetId)` は対象IDを知っていて終了処理に入っていない時だけ、`accept` と同じ経路で入力を扱う。アクターがなければ何もせず、セッションを開かない。

## 起動と終了

### 起動

1. 環境変数の検証
2. `LUNA_HOME` および初期ワークスペースファイルの作成・検証
3. `config.toml`・`cron.toml`・`sources.toml`・`triggers.toml` の読み込み
4. ログ・Discordクライアント・RESTアダプターの初期化
5. 資格情報ストアとモデルのカタログの準備、`[models]` の検証、エージェントのランタイムの作成、使用枠の取得の開始
6. Discordへの接続ログイン
7. 保存済みの作業エージェントの読み込み、未配送のメッセージの再配送、中断した実行の再開（オートメーションのイベントが作業エージェントを開始できるよう先に行う）
8. 期限切れの記録の削除をバックグラウンドで開始
9. `config.toml` と `triggers.toml` の監視、期限切れの trigger の処理、開いていた会話の再開、Gateway受信、HTTP API（Assistのルートを含む）、ダッシュボード、ハートビート、日次整理、cron監視、HAのWebSocket接続の開始
10. 外部の source の実行と `sources.toml` の監視の開始

`config.toml` は `WorkspaceConfigStore` が持ち、各部品へは値ではなく、その時点の設定を返す関数を渡す。読み直しで起動・停止や予約し直しが要るもの（ハートビートの `setEnabled`、日次整理と記録の掃除の `reconfigure`）は、置き換えた時にコンポジションルートが呼ぶ。作業エージェントの選択肢はツールの定義に入るため、ツール集合はセッションを開くたびに定義を組み立てる。

### 終了

1. SIGINT / SIGTERM を受信
2. 外部の source を止め、終わるまでに書かれた行で発火した trigger を届け先へ渡し終える
3. Gatewayからの新規メッセージ、HTTPイベントとAssistの受付、trigger の照合、新規タイマー発火を停止し、Discordの会話と作業エージェントの実行を中断する。イベント実行のバックグラウンド実行を止め、ボイスチャンネルから出る
4. 受信済みのHTTPイベント、実行中のスケジュールのcheck、イベント実行、HTTPとAssistの会話の実行がすべて自然完了するのを待機
5. HTTPの会話の記憶保存を実行
6. 完了したセッションを閉じる（記録を確定し、汎用ツールのプロセスを終わらせる）
7. 待機中のHTTPリクエストとAssistのリクエストの完了を確認し、HTTPサーバー、ダッシュボード、ファイル監視、使用枠の取得、HAのWebSocket接続、Discord接続を停止
8. ログをフラッシュして終了

## ビルド

`pnpm run build` により、`src/index.ts` をESMの `dist/index.mjs` へバンドルする。依存パッケージはバンドルせず、実行時に `node_modules` から読み込む。`package.json` の `bin`（`luna-chat`）はこのファイルを指す。初期テンプレートは、エントリポイントの位置を基準にパッケージ内の `templates/` から読み込む。組み込みのskillは `src/builtin-skills/` を `dist/builtin-skills/` に写し、エントリポイントの隣から読み込む。
