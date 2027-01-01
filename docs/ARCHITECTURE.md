# Luna アーキテクチャ設計書

本書は、Lunaの内部設計のうち機能をまたぐもの（モジュール構成、レイヤー規約、会話セッションの状態遷移、起動と終了）を定める。機能ごとの内部設計は [SPEC.md](./SPEC.md) の一覧にある各ファイルの「内部設計」節にある。

## 設計方針

単一の Node.js プロセス内で Discord・HTTP・Assist の会話、イベント実行、作業エージェント、サブエージェントを並行処理する、モジュラーヘキサゴナルアーキテクチャを採る。

1. **外部境界の分離**: Discord、pi、ファイルシステム、時計をドメイン・アプリケーション層から分離する。
2. **スコープ単位の直列化と並行性**: 会話スコープ内の状態変更は直列化し、異なるスコープ間は並行動作させる。
3. **影響範囲の局所化**: リクエスト失敗・ツール失敗・実行失敗の影響範囲を分離し、ツール失敗は実行を止めずにエージェントへ返す。

## システムコンテキスト

```text
Discord Gateway ─► discord ─► conversation ──────────┐
ローカルHTTP ────► http ─────► conversation ──────────┤
                           └──► event executor ───────┼─► AgentRuntimePort ─► pi Agent ─► ChatGPT / Claude Code CLI / Antigravity CLI
automation sources ──────────► event executor ────────┤        │ セッションごとのツール
Home Assistant ──► home-assistant ─► conversation ────┤        │
外部の source（子プロセス）─► source ─► trigger ─► conversation / worker / event executor
Discord VC ──► voice ─► conversation ─────────────────┤        │
worker service（作業エージェント）────────────────────┘         ▼
      ▲  session_start / session_message / session_stop    Lunaツール（Discord・セッション間・HTTP・Assist・HA・VC・待機）
      └──────────────────────────────────────────────────── ＋ 汎用ツール（シェル・ファイル・Web・画像・skill・サブエージェント）

ブラウザ ─► dashboard ─► 各モジュールの snapshot / 直近ログ / セッション記録のトークン使用量（読み取りのみ）
```

- エージェントループとツール実行は常にLunaのプロセス内で行う（`claude-code` と `antigravity` はモデル通信のみ CLI 子プロセス＋ローカル中継を使う。[agent.md](./agent.md#内部設計)）。
- ダッシュボードは HTTP API とは別の Hono サーバーとして別ポートで待ち受け、Vite でビルドした React ページを配信する。

## モジュール構成とレイヤー規約

`src/modules/<name>/{domain,application,ports,adapters}`（必要なレイヤーのみ）、`src/runtime/`（コンポジションルート・エントリポイント・開発者指示）、`src/shared/`（機能非依存の汎用ユーティリティ）に分ける。

- `domain` は同一モジュール内の他層に依存しない。`application` は `domain` と `ports` のみに依存する。`adapters` が外部ライブラリと I/O を担う。
- モジュール間の連携は公開ポートの直接呼び出しで行い、内部イベントバスや DI コンテナは導入しない。
- `dashboard/web/` はブラウザ動作のため、`dashboard/domain` と `shared` のみに依存する（サーバー層と `node:` の import は `oxlint.config.ts` で機械的に禁止）。

| モジュール       | 主な責務                                                                               | 主なアダプター                                      |
| ---------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `discord`        | メッセージ正規化、スコープ判定、Discordツール、宛先解決                                | discord.js Gateway / REST                           |
| `conversation`   | セッション状態、入力バッチ、アイドル監視、記憶保存、記憶ファイル変化・人メモの配布     | 状態ファイル、記憶ファイルキャッシュ                |
| `agent`          | エージェント実行、再試行、圧縮、記録と再開、汎用ツール、サブエージェント、認証・使用枠 | pi-agent-core / pi-ai / pi-coding-agent / CLI中継   |
| `event`          | `LunaEvent`、入力メッセージ変換、ワンショット実行                                      | なし                                                |
| `http`           | HTTPイベント検証・受付、完了待ち応答                                                   | Hono、`http_respond` ツール                         |
| `tool`           | ツール定義、`ToolOrigin`、ツール集合、`wait` ツール                                    | 待機ツール                                          |
| `automation`     | ハートビート、スケジュール、日次整理、事前 `check`、記録・ゴミ箱の定期掃除             | cron、タイマー、ファイル監視、`check` 子プロセス    |
| `messaging`      | セッション間メッセージの宛先表現と配送                                                 | `session_message` ツール                            |
| `worker`         | 作業エージェントの実行・再開・一覧・停止通知                                           | JSONファイルストア、`session_*` ツール              |
| `trigger`        | 出来事の条件照合、回数・cooldown・期限管理、届け先ごとの集約                           | `triggers.toml`、`state/triggers.json`              |
| `source`         | 外部 source の実行・再実行・行検証・連続失敗通知                                       | `sources.toml`、子プロセス、`state/sources.json`    |
| `home-assistant` | HAツール、WebSocket購読、状態変化イベント、Assist会話・読み上げ                        | REST (`fetch`)、WebSocket、Honoルート               |
| `skill`          | skill探索・一覧・読み込み・使用記録                                                    | pi-coding-agent、ファイルシステム                   |
| `workspace`      | 初期化、`config.toml`・`cron.toml` 監視・読み書き、ゴミ箱管理                          | ファイルシステム、`smol-toml`、Zod                  |
| `voice`          | VC参加・紐づけ、STT/TTS、ターン確定、表の返事、割り込み判定、裏への依頼                | `@discordjs/voice`、`opusscript`、speech.cpp、pi-ai |
| `dashboard`      | 各モジュールのスナップショット・日別トークン使用量集約、閲覧用UI                       | Hono、セッション記録集計、React                     |
| `observability`  | 構造化ログ、秘匿マスク、直近ログ保持                                                   | pino（標準出力 JSON Lines）、リングバッファ         |

## ログと秘匿マスク

各モジュールは `LoggerPort` に依存し、会話・イベント・ジョブ・作業エージェントの識別子を `child(context)` で束ねる。詳細（`details`）は常時出力し、本文（`payload`）は `LOG_LEVEL` が `debug` 以下のときのみ標準出力へ出す。pino の `redact` はパス指定のため、任意の深さ・大文字小文字を問わない秘匿キーは自前の直列化でマスクする。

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

- 会話スコープごとにアクターを1つ持ち、状態変更を直列化する。
- `RUNNING` 中の再試行待ち・圧縮中はセッションの `status()` から読み、ダッシュボードへ `retry_wait`・`compacting` として出す。
- `IDLE` 突入時にバックグラウンド実行が残っていればアイドルタイマーの代わりに `waitForBackground()` で待ち、通知が届けば同じセッションで `RUNNING` に戻る。記憶保存（`session_end`）前には `stopBackground()` を呼ぶ。
- `memory_checkpoint` とアイドルタイマーは同じトークンで管理し、入力到着で両方を止める。途中保存の実行中に届いた入力は steer せずキューへ積み、保存完了後に渡す。
- 記憶ファイル変化・話している人のメモ・再起動再開・Assist の事前準備（`prepare`）・VC の即時配送は、いずれもコールバックやポート注入で渡し、`conversation` が `discord`・`home-assistant`・`voice` に依存しない境界を保つ。
- アクターは既知メッセージID集合を持ち、`acceptFollowUp(input, targetId)` は既知IDかつ終了処理前のみ受け付ける（閉じる時はキューに残った入力のIDだけ引き継ぐ）。

## 起動と終了

起動・終了の配線は `src/runtime/composition-root.ts` が担う。順序に意味がある制約は次のとおり。

- **起動順の制約**:
  - 作業エージェントの復元・再開はオートメーション・Gateway 開始より先に行う（イベントが作業エージェントを操作できるようにするため）。
  - 開いていた会話の再開は Gateway 受信開始より先に行う（新着投稿が別セッションを先に開くのを防ぐため）。
  - 外部 `source` の設定読み込み（イベント種別の確定）は `triggers.toml` 検証より先に行い、`source` プロセスの起動は届け先と `trigger` の準備完了後に行う。
  - `config.toml` は `WorkspaceConfigStore` が保持し、各部品へは最新値を返す関数を渡す。再起動まで変えない `[voice]` と Discord 接続のみ起動時の値を使う。
- **終了順の制約**:
  - 外部 `source` を最初に止め、終了までに書かれた行で発火した `trigger` を届け終えてから、Gateway・HTTP・Assist・タイマーの新規受付を止める（プログラム側が既送信と記録した出来事を失わないため）。
  - 受付停止と同時に Discord 会話と作業エージェントを中断し（状態を残して次回再開）、イベント実行のバックグラウンド実行停止と VC 退出を行う。
  - 受信済み HTTP イベント・実行中 `check`・イベント実行・HTTP/Assist 会話の自然完了と HTTP 会話の記憶保存を待ってから、全セッション・サーバー・監視・接続を閉じてログをフラッシュする。
