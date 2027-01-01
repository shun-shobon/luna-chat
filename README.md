<p align="center">
  <img src="./.github/assets/banner.jpg" alt="Luna: Discordに暮らす、自律型のパーソナルエージェント" width="100%">
</p>

Lunaは、Discordに常駐して会話し、自分でスケジュールや予定を回して動く単一ユーザー向けの自律ワークスペースエージェントです。エージェントの実行には [pi](https://github.com/earendil-works/pi) を使い、ChatGPT・Claude・Gemini（Antigravity）のサブスクリプションで利用できます。

## セキュリティに関する重要事項

Lunaは、Discordの参加者・Bot・Webhook・ローカルHTTP API呼び出し元をホストの実行権限から隔離しません。サンドボックスや承認プロンプトなしで、ファイル読み書き・シェル実行（パスワードなし sudo を含む）・Discord 操作・Home Assistant 操作・デスクトップ操作が行えます。**信頼できない第三者が入力できる環境には絶対に配置しないでください。** 信頼境界の詳細は [docs/SPEC.md](./docs/SPEC.md#信頼境界とセキュリティ) を参照してください。

## できること

- **会話**: 常設チャンネル・メンションの一時セッション・DMで会話。再起動後も開いていた会話を再開（[discord.md](./docs/discord.md)・[SPEC.md](./docs/SPEC.md)）
- **ツール実行**: シェル（`cd` 引継ぎ・バックグラウンド実行）、ファイル操作、Web検索、画像生成（[tools.md](./docs/tools.md)）
- **記憶とスキル**: 会話途中・終了時の日次記憶保存、日次の記憶・ワークスペース整理、Agent Skills の読み込みと作成（[SPEC.md](./docs/SPEC.md)・[skills.md](./docs/skills.md)）
- **自律実行**: ハートビート、事前判定付きスケジュール実行（`cron.toml`）、出来事きっかけの予定（`triggers.toml`）と外部監視（`sources.toml`）（[automation.md](./docs/automation.md)・[triggers.md](./docs/triggers.md)・[sources.md](./docs/sources.md)）
- **作業エージェントとサブエージェント**: 長い作業は独立した作業エージェントへ、短い調べ物は使い捨てのサブエージェントへ委任（[sessions.md](./docs/sessions.md)・[subagents.md](./docs/subagents.md)）
- **HTTP API**: ローカルHTTPでイベントを受け、単発実行や会話として処理（[http-api.md](./docs/http-api.md)）
- **Home Assistant**: エンティティ確認・操作、状態変化トリガー、Assist 音声会話エージェント連携（[home-assistant.md](./docs/home-assistant.md)）
- **ボイスチャンネル**: 音声認識と読み上げによるテキスト／音声モード会話（[voice.md](./docs/voice.md)）
- **ダッシュボード**: 現在の状態、作業・サブエージェント、使用枠、日別トークン使用量、直近ログの閲覧専用UI（[dashboard.md](./docs/dashboard.md)）
- **デスクトップ**: エージェント専用の画面・Chrome と neko による共有画面（Linuxホストのみ、[deploy/desktop/README.md](./deploy/desktop/README.md)）

対象外: マルチテナント運用、Windows環境、操作を伴うWeb UI、HTTPヘルスチェックエンドポイント。

## 動作要件

- macOS / Linux（native）、または Docker（`linux/amd64`, `linux/arm64`）
- Discord Bot Token（Message Content / Guild & DM Messages / Typing / Guild Voice States の Intent が必要）
- ChatGPT サブスクリプション（Claude を使う場合は `claude` CLI、Gemini を使う場合は `agy` CLI も PATH に配置。いずれも native のみ）
- native 実行時: [mise](https://mise.jdx.dev/)（Node.js・pnpm）、ripgrep、Python 3（同梱スキル用）、Git（任意）

## はじめかた

### Docker

`./data` がコンテナのホームディレクトリにマウントされ、データは `./data/.luna` に保存されます。

```sh
git clone https://github.com/shun-shobon/luna-chat.git
cd luna-chat
cp .env.example .env   # DISCORD_BOT_TOKEN を設定
mkdir -p data
docker compose run --rm luna-chat node dist/index.mjs login
docker compose up -d
```

### Native

```sh
git clone https://github.com/shun-shobon/luna-chat.git
cd luna-chat
mise install
pnpm install --frozen-lockfile
pnpm run build
pnpm exec luna-chat login
DISCORD_BOT_TOKEN=... pnpm start
```

### モデルの認証

- **ChatGPT**: 上記 `login` コマンド（デバイスコード方式）で `LUNA_HOME/auth/credentials.json` に保存します。
- **Claude（任意・nativeのみ）**: `CLAUDE_CONFIG_DIR="$LUNA_HOME/claude-code" claude auth login`
- **Gemini / Antigravity（任意・nativeのみ）**: `AGY_CLI_DISABLE_AUTO_UPDATE=true agy acp --login --gemini-dir "$LUNA_HOME/antigravity"`

各提供元の制約・注意事項・モデル指定方法は [docs/agent.md](./docs/agent.md) を参照してください。

## 設定と運用

初回起動時に `LUNA_HOME`（既定 `~/.luna`）配下へ設定・ワークスペース初期ファイルを生成します。`LUNA_HOME/config.toml` は `[memory]` のみ必須で、他項目は省略可能です（`[voice]` 以外の変更は再起動なしで反映されます）。

```toml
[memory]
enabled = true
maintenance_cron = "0 4 * * *"

[discord]
allowed_channel_ids = []
allow_dm = true
```

- **全設定項目・環境変数・ディレクトリ構成**: [docs/SPEC.md](./docs/SPEC.md)
- **スラッシュコマンド**: `/luna model <model> <effort>`、`/luna end`、`/luna channel add` / `remove`（[docs/discord.md](./docs/discord.md)）
- **ダッシュボード**: 既定で `http://127.0.0.1:3001/`（[docs/dashboard.md](./docs/dashboard.md)）
- **HTTP API**: 既定で `POST http://127.0.0.1:3000/events`（[docs/http-api.md](./docs/http-api.md)）
- **指示の比較（再生）**: `pnpm exec luna-chat replay --scenes scenes.json --out ./replay-out current=$LUNA_HOME/workspace proposed=./proposed`（[docs/agent.md#再生](./docs/agent.md#再生)）
- **デスクトップ導入（Ubuntu 24.04・root）**: `deploy/desktop/install.sh`（[deploy/desktop/README.md](./deploy/desktop/README.md)）
- **ログ・終了**: 標準出力へ JSON Lines 出力。`SIGINT` / `SIGTERM` で受付停止し安全に終了します（[docs/SPEC.md](./docs/SPEC.md#エラーハンドリング終了ログ)）。

## 開発

開発コマンド、テスト方針、リリース手順は [AGENTS.md](./AGENTS.md) を、全体仕様と内部設計は [docs/SPEC.md](./docs/SPEC.md)・[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) を参照してください。
