# Luna アーキテクチャ設計書

本書は、Lunaの内部設計のうち機能をまたぐもの（モジュール構成、依存の方向、会話セッションの状態遷移、起動と終了）を定める。機能ごとの内部設計は、[SPEC.md](./SPEC.md) の一覧にある各ファイルの「内部設計」の節にある。

## 設計方針

Lunaは、単一のNode.jsプロセス内でDiscordとHTTPの会話、自律タスクを並行処理する、モジュラーヘキサゴナルアーキテクチャとして構築される。

1. **外部境界の分離**: Discord、エージェントの実行基盤（pi）、ファイルシステム、システムクロックをドメインおよびアプリケーション層から分離する。
2. **スコープ単位の直列化と並行性**: 会話スコープ内の状態変更は直列化し、異なるスコープ間は並行動作させる。
3. **影響範囲の局所化**: モデルへのリクエストの失敗、ツールの失敗、実行の失敗の影響範囲を分離する。ツールの失敗は実行を止めずにエージェントへ返す。

## システムコンテキスト

```text
Discord Gateway ─► discord ─► conversation ──────────┐
ローカルHTTP ────► http ─────► conversation ──────────┤
                           └──► event executor ───────┼─► AgentRuntimePort ─► pi Agent ─► ChatGPT（openai-codex）／Claude Code CLI（claude-code）
automation sources ──────────► event executor ────────┤        │ セッションごとのツール
Home Assistant ──► home-assistant ─► conversation ──────┤        │
Discord VC ──► voice ─► conversation ───────────────────┤        │
task service（作業エージェント）──────────────────────┘         ▼
      ▲  task_create / task_message / task_cancel          tool（Discord・タスク・HTTP応答・待機）
      └──────────────────────────────────────────────────── と汎用ツール（シェル・ファイル・Web・画像）

ブラウザ ─► dashboard ─► 各モジュールの snapshot / 直近ログ（読み取りのみ）

minecraft のツール（minecraft の作業エージェントのみ）─► minecraft ─► Mineflayer（worker thread）─► Minecraftサーバー
                                                              └─► 決定モデル（pi-ai の classify）

外部リソース: LUNA_HOME / マウントされたファイルシステム / stdout / ChatGPTのバックエンド / Claude Code CLI（子プロセス）とAnthropic API / Home Assistant（REST・WebSocket）/ TTSエンジン / Minecraftサーバー
```

- エージェントループとツールの実行は常にLunaのプロセス内で行う。`claude-code` だけは、モデルとの通信を Claude Code CLI の子プロセスに任せる（[agent.md](./agent.md)）。
- ダッシュボードは、HTTP APIとは別のHonoサーバーとして別ポートで待ち受ける。

## ソースコード構成

```text
src/
├── kernel/              # Cordisの土台サービス（ログ, ワークスペース, ツール, 開発者指示, エージェント, 会話, 入力源, 終了の段）
├── modules/
│   ├── discord/         # Discord Gateway/REST, Discordツール, 会話委譲
│   │   ├── domain/
│   │   ├── application/
│   │   ├── ports/
│   │   ├── adapters/
│   │   └── discord-plugin.ts  # 配線だけを書くプラグイン（各モジュールに <name>-plugin.ts）
│   ├── conversation/    # 会話セッション管理, 入力バッチ, アイドルタイマー
│   ├── agent/           # エージェントのセッション（pi）, 汎用ツール, ChatGPTの認証・使用枠, Claude Code のプロバイダ
│   ├── event/           # 共通イベントエンベロープ, ワンショット実行
│   ├── http/            # HTTPイベント受付, 応答ツール, 待機中の応答管理
│   ├── tool/            # ツールの定義と実行元, ツールの実行と記録, 待機ツール
│   ├── automation/      # ハートビート, スケジュール, 日次整理, 記録の掃除
│   ├── task/            # バックグラウンドタスク, 作業エージェントの実行, 依頼元への通知
│   ├── intent/          # 話題をきっかけにする予定の照合と発火の記録
│   ├── home-assistant/  # HAのツール, WebSocket購読, 状態変化の起動, Assistの会話エージェント
│   ├── workspace/       # ファイル初期化, 設定読込, cron監視
│   ├── dashboard/       # 状態スナップショットの集約, 閲覧用ページ
│   ├── voice/           # ボイスチャンネルの参加, 聞き取り, 読み上げ
│   ├── minecraft/       # Minecraftのプレイ, 反射, 1手の判断, ワールドの記憶
│   └── observability/   # 構造化ログ, 秘匿情報マスク, 直近ログの保持
├── runtime/             # 起動と終了, プラグインの読み込み口, エントリポイント, 共通の開発者指示
└── shared/              # 機能に依存しない汎用関数・型
```

各モジュールは必要なレイヤーのみを保持する。モジュール間をまたぐビジネスロジックは、それを実行する上位のアプリケーション層に配置する。モジュールの配線は、モジュール直下の `<name>-plugin.ts` に書く。

## モジュールの責務

| モジュール       | 主な責務・所有する概念                                                                       | 公開インターフェース（ポート）                                                                                 | 主なアダプター                                                                                 |
| ---------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `discord`        | メッセージ正規化、スコープ判定、Discordツール、タイピング管理                                | イベント変換、ツールプロバイダ、Discord API呼び出し、Gateway購読                                               | discord.js Gateway/REST                                                                        |
| `conversation`   | セッション状態、入力キュー、アイドル監視、記憶保存、モデル設定                               | `accept`、`acceptFollowUp`、`remember`、`configure`、`endSession`、`typing`、`stopIntake`、`drain`             | Discordコントローラー、履歴取得                                                                |
| `agent`          | エージェントのセッション、再試行、圧縮、記録、汎用ツール、認証と使用枠                       | `open`（セッションの `run`・`steer`・`abort`・`setModel`・`close`）、`listModels`、`status`、`ModelStreamPort` | pi-agent-core、pi-ai、pi-coding-agent、ファイル                                                |
| `event`          | 共通イベント（`LunaEvent`）と入力メッセージへの変換、ワンショット実行                        | `execute`                                                                                                      | なし（EventExecutorがセッションを開いて実行する）                                              |
| `http`           | HTTPイベントの検証、受付、完了待ち応答                                                       | `submit`、`stopIntake`、`drain`                                                                                | Hono、`http_respond` ツール                                                                    |
| `tool`           | ツールの定義、実行元（`ToolOrigin`）、ツールの実行と記録、待機                               | `defineTool`、`invokeTool`・`releaseToolProviders`、`OpenAgentSession`                                         | 待機ツール                                                                                     |
| `automation`     | ハートビート、スケジュール、日次整理のイベント発火、checkの判定、記録の掃除                  | `startAutomation`、`stopIntake`、`drain`                                                                       | タイマー、cronスケジューラ、ファイル監視、check子プロセス                                      |
| `task`           | タスク状態、作業エージェントの実行枠と実行の続け方、公開範囲、通知                           | `create`、`message`、`cancel`、`report`、`listFor`、`start`、`stopIntake`、`drain`                             | JSONファイルストア、`task_*` ツール                                                            |
| `intent`         | 話題をきっかけにする予定の照合、発火回数とcooldown                                           | `match`                                                                                                        | `intents.toml`、状態のJSONファイル                                                             |
| `home-assistant` | HAのツール、WebSocketの接続、状態変化の絞り込みとcooldown、Assistの発話と応答待ち            | ツールプロバイダ、`StateChangeWatcher`（`start`・`stop`・`status`）、`AssistService`（`submit`・`stopIntake`） | fetch（REST）、Node.js標準の `WebSocket`、`home-assistant.toml`、Honoのルート                  |
| `workspace`      | ディレクトリ初期化、設定ファイル（TOML）の読み書き・監視、ゴミ箱、skillの使用記録            | 初期化、プロンプト読み込み、スケジュール読み書き                                                               | ファイルシステム、`smol-toml`、Zod                                                             |
| `voice`          | ボイスチャンネルの参加・紐づけ・モード、聞き取りとターン確定、表の返事と割り込み、裏への依頼 | ツールプロバイダ、`VoiceChannelService`（`isBound`・`onBatchSettled`・`stop`）                                 | `@discordjs/voice`、`opusscript`、`sherpa-onnx-node`、TTSエンジン（HTTP）、pi-ai の `classify` |
| `minecraft`      | プレイの期間、観測、行動の候補、1手の判断、反射、出来事、ワールドの記憶                      | ツールプロバイダ、`MinecraftPlayService`（`snapshot`・`stop`）                                                 | Mineflayer（worker thread）、pi-ai の `classify`、JSONファイル                                 |
| `dashboard`      | 各モジュールの状態の集約、閲覧用ページ                                                       | `snapshot`                                                                                                     | Hono（`/`、`/api/snapshot`）                                                                   |
| `observability`  | 構造化ログ出力、ログレベル制御、秘匿情報のマスキング、直近ログの保持                         | ロガーポート、直近ログの一覧                                                                                   | 標準出力（pino、JSON Lines）、メモリ上のリングバッファ                                         |
| `runtime`        | プラグインの読み込み順、起動と終了、プラグインを後から読み込み・外す口                       | プロセスエントリポイント（`citty` のサブコマンド `start`・`login`・`replay`）                                  | シグナルハンドラー                                                                             |

## 依存関係の方向

- ドメイン層は同一モジュール内のアプリケーション層やアダプター層をインポートしない。
- アプリケーション層はドメイン層とポート（インターフェース）のみに依存する。
- アダプター層はポートを実装し、外部ライブラリやI/Oを扱う。
- Cordisに触れるのは `kernel/`・各モジュールの `<name>-plugin.ts`・`runtime/` だけとする。モジュールの application・domain・ports 層は Cordis と `kernel/` をインポートしない（`oxlint.config.ts` で強制）。

```text
discord      ──► event / tool
http         ──► conversation / event / tool
home-assistant ──► conversation（型のみ） / event（型のみ） / tool
conversation ──► event / tool / agent（型のみ）
automation   ──► event / workspace
event        ──► tool / agent（型のみ）
task         ──► tool / event（型のみ） / agent（型のみ）
tool         ──► agent（型のみ）
dashboard    ──► agent / automation / conversation / event / task / home-assistant / minecraft / observability（型のみ）
minecraft    ──► tool / agent（型のみ）
voice        ──► tool / agent（型のみ） / conversation（型のみ） / event（型のみ） / workspace（型のみ）
all          ──► observability
kernel       ──► agent / conversation / event / tool / workspace / observability
<name>-plugin ──► 同じモジュール / kernel / 他モジュールの型と公開ポート
runtime      ──► kernel / 各プラグイン
```

各モジュールは `LoggerPort` に依存する。会話セッション・イベント・ジョブ・タスクの識別子は `child(context)` で束ね、出力は `info`・`warn`・`error` の詳細（常に出す）と本文（`LOG_LEVEL` が `debug` 以下のときだけ標準出力に出す）で渡す。秘匿フィールドは任意の深さで大文字小文字を問わず伏せる必要があり、パス指定の pino の redact では表せないため、自前の直列化で伏せる。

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
     └──── queued input / debounce ◄──────── IDLE
                                                │ idle deadline / end / shutdown
                                                ▼
                                       RUNNING（session_end）
                                                │
                                                ▼
                                            CLOSING ──► ABSENT
```

- 会話スコープごとにアクター（Mailboxパターン）を1つ保持し、状態変更を直列に処理する。
- 実行中に届いた投稿は、キューに積まずにすぐセッションへ steer する。pi はそれを実行中のツール呼び出しの後、次のLLMリクエストの前に入れる。
- `isImmediate(event)` が真の入力（Assistの発話とボイスチャンネルの入力）は、debounce と入力中の待機を飛ばす。集約を待たない入力の型は、それを持つプラグイン（assist・voice）が登録する。
- 新規セッションの過去ログは、セッションの `source` に登録された履歴から取る。`discord/main` は discord プラグインが登録する。登録のない `source`（`http`、`home_assistant`）は過去ログなしで始める。
- `RUNNING` の中の再試行待ちと圧縮は、エージェントのセッションの `status()` から読み、ダッシュボードには `retry_wait`・`compacting` として出す。
- `IDLE` に入る時、続いている作業が残っていればアイドルタイマーの代わりに `waitForActivity("any")` を待つ。通知が届けば同じセッションで `RUNNING` に戻り、通知なしにすべて止まっていればアイドルタイマーを始める。待っている間に入力が届いた場合は、トークンを進めて待ちの結果を捨てる。
- 記憶保存（`session_end`）を始める前に `stopActivities()` を呼ぶ。
- アクターはセッションが知っているIDの集合を持つ。受け付けた入力と初回コンテキストのイベントID、`remember` で渡されたIDを加え、セッションを閉じる時にキューに残った入力のIDだけにする。`acceptFollowUp(input, targetId)` は対象IDを知っていて終了処理に入っていない時だけ、`accept` と同じ経路で入力を扱う。アクターがなければ何もせず、セッションを開かない。

## Cordis のサービスとプラグイン

ハーネスは Cordis（`@deepseek-ai/cordis`）の Context に、土台のサービスとモジュールごとのプラグインを読み込んで組み立てる。プラグインはツール・開発者指示の断片・入力源・HTTPのルート・終了の段を、呼び出した自分の fiber にひもづけて登録する。プラグインを外すと、それらが一緒に消える。Cordis 自身が `events`・`logger`・`reflect`・`registry` を持つため、luna のサービスはそれと重ならない名前にする。

### 土台のサービス（`src/kernel/`）

| サービス       | 責務                                                                                                                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `log`          | `LoggerPort`、直近ログ。Cordis がプラグインの起動や後片付けで握った例外を `plugin.failed`（error）・`plugin.warned`（warn）として流す                                                                              |
| `lifecycle`    | 起動 → 受付停止 → 完了待ち → 後片付けの段。起動は登録した順に1つずつ、終了の各段は全員で揃えて並行に進める。プラグインを外すと、その登録の段を順に行う                                                             |
| `tools`        | ツールの登録所。プロファイル（`conversation`・`event`・`worker`・`worker:<選択肢の名前>`）ごとに名前順で並べる（[tools.md](./tools.md)）                                                                           |
| `prompt`       | 開発者指示の断片。プロファイルごとに `src/kernel/prompt-order.ts` の順位、同順位は名前の順に並べる                                                                                                                 |
| `workspace`    | 初期化済みのワークスペースと設定、許可チャンネル、ゴミ箱                                                                                                                                                           |
| `agent`        | pi のランタイム、モデルの検証、使用枠、セッションの開き方（`openSession`）                                                                                                                                         |
| `conversation` | 会話の調停とイベントの実行。セッションの `source` ごとの履歴、集約を待たない入力の型、タスクの一覧、話題の予定の照合を登録として受ける。会話の実行が終わると Cordis のイベント `conversation/batch-settled` を出す |
| `inputs`       | 入力源。入力源は会話とイベント実行への受け口を受け取って始まり、受付停止の段かプラグインを外した時に止まる                                                                                                         |

### プラグイン

`src/runtime/application.ts` が次の順に読み込み、すべて読み込んだ後に起動の段を登録した順に進める。

| プラグイン          | 条件                 | 登録するもの                                                                              | 起動                                     | 終了の段                                                         |
| ------------------- | -------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------- |
| `core-instructions` | 常に                 | 共通の開発者指示（人格の外の振る舞い、会話の作法、記憶保存、イベント）                    | なし                                     | なし                                                             |
| `wait`              | 常に                 | `wait`（全プロファイル）                                                                  | なし                                     | なし                                                             |
| `discord`           | 常に                 | `discord` サービス（クライアント）、Discordのツール、Discordの指示、`discord/main` の履歴 | ログイン                                 | 後片付け: タイピングの解放、クライアントの破棄                   |
| `voice`             | `[voice]`            | `voice` サービス、音声のツールと指示、音声の入力を集約を待たない型にする                  | なし                                     | 受付停止: ボイスチャンネルから出る                               |
| `tasks`             | 常に                 | `tasks` サービス（作業エージェントの選択肢を足す口）、タスクのツールと指示、タスクの一覧  | 保存済みタスクの読み込み                 | 受付停止、完了待ち                                               |
| `minecraft`         | `[minecraft]`        | 選択肢 `minecraft`、Minecraftのツールと指示（`worker:minecraft`）、`minecraft` サービス   | なし                                     | 後片付け: プレイを止める                                         |
| `intent`            | 常に                 | 話題の予定の照合                                                                          | なし                                     | なし                                                             |
| `automation`        | 常に                 | `automation` サービス（状態）                                                             | ハートビート・日次整理・cron・記録の掃除 | 受付停止、完了待ち                                               |
| `discord-gateway`   | 常に                 | スラッシュコマンド、Gateway の入力源                                                      | コマンドの登録、受信の開始               | 受付停止: コマンドと受信を止める                                 |
| `http`              | 常に                 | `http` サービス（ルートの登録）、`http_respond`                                           | HTTP APIの待ち受け                       | 受付停止、完了待ち、後片付け: 待機中の応答の失敗、サーバーの停止 |
| `assist`            | 常に                 | Assistのルート、`assist_respond`、Assistの指示、Assistの発話を集約を待たない型にする      | なし                                     | 受付停止、後片付け: 待機中の応答の失敗                           |
| `dashboard`         | 常に                 | ダッシュボード。Home Assistant と Minecraft は読み込まれていなければ `null` を出す        | 待ち受け                                 | 後片付け: サーバーの停止                                         |
| `home-assistant`    | HAの環境変数がある時 | `home-assistant` サービス（状態）、HAのツールと指示、状態変化の入力源                     | WebSocketの接続                          | 後片付け: 接続の停止                                             |

- 任意のプラグインのサービス（`voice`・`home-assistant`・`minecraft`）は `inject` に入れず、使う場所ごとに `ctx.get()` で引く。読み込まれていなければ、その機能はないものとして扱う。
- `runtime/plugin-host.ts` は id を付けてプラグインを読み込み、後から外せる。アプリの起動後に読み込んだプラグインは、読み込んだ時点で起動の段まで進める。

## 起動と終了

### 起動

1. 環境変数の検証
2. `LUNA_HOME` および初期ワークスペースファイルの作成・検証、`config.toml` と `cron.toml` の読み込み
3. ログと土台のサービスの読み込み。資格情報ストアとモデルのカタログの準備、`[models]` の検証、エージェントのランタイムの作成
4. プラグインの読み込み（上の表の順）。Discordクライアントの作成、`[voice]` があれば音声認識とVADのモデルの読み込み、`[minecraft]` があれば決定モデルと鍵の確認と `[models.minecraft]` の検証
5. 起動の段を登録した順に進める: 使用枠の取得の開始、Discordへのログイン、保存済みタスクの読み込みと未配送通知の再配送と待機タスクの実行開始（オートメーションのイベントがタスクを作成できるよう先に行う）、ハートビート・日次整理・cron監視・期限切れの記録の削除の開始、Gateway受信、HTTP API（Assistのルートを含む）、ダッシュボード、HAのWebSocket接続

起動の途中で失敗するか中断されたら、そこまでに立ち上げたものを受付停止と後片付けの段で閉じて（完了待ちはしない）、元の例外を返す。中断の合図はDiscordのログイン待ちを解く。

### 終了

1. SIGINT / SIGTERM を受信
2. 受付停止の段: Gatewayからの新規メッセージとスラッシュコマンド、HTTPイベントとAssistの受付、HAの状態変化による起動、新規タイマー発火、`cron.toml` の監視を停止し、実行中のバックグラウンドタスクを中断してキューへ戻す。イベント実行のバックグラウンド実行を止め、ボイスチャンネルから出る
3. 完了待ちの段: 受信済みのキュー、実行中のスケジュールのcheck、および実行中の処理がすべて自然完了するのを待機する。正常完了した会話セッションの記憶保存を実行し、完了したセッションを閉じる（記録を確定し、汎用ツールのプロセスを終わらせる）
4. 後片付けの段: 待機中のHTTPリクエストとAssistのリクエストを失敗で返し、HTTPサーバー、ダッシュボード、Minecraftのプレイ、タイピングリース、使用枠の取得、HAのWebSocket接続、Discord接続を停止
5. プラグインと土台のサービスを外す
6. ログをフラッシュして終了

1つの段の失敗は残りを止めず、すべての失敗を `application.shutdown_cleanup_failed` として記録してから失敗で終える。

## ビルド

`pnpm run build` により、`src/index.ts` をESMの `dist/index.mjs` へ、Minecraftのワーカー（[minecraft.md](./minecraft.md)）を `dist/minecraft-worker.mjs` へバンドルする。依存パッケージはバンドルせず、実行時に `node_modules` から読み込む。`package.json` の `bin`（`luna-chat`）はこのファイルを指す。初期テンプレートは、エントリポイントの位置を基準にパッケージ内の `templates/` から読み込む。
