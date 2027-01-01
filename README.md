<p align="center">
  <img src="./.github/assets/banner.jpg" alt="Luna: Discordに暮らす、自律型のパーソナルエージェント" width="100%">
</p>

Lunaは、Discordに常駐して会話し、自分でスケジュールを回して動く個人用のAIエージェントです。ChatGPTのサブスクリプションでモデルを使い、エージェントの実行には [pi](https://github.com/earendil-works/pi) を使います。1つの配置につき、1つのDiscord Bot、1つのワークスペース、1つのChatGPTアカウントを持ちます。

## セキュリティに関する重要事項

Lunaは、Discordの利用者やローカルHTTP APIの呼び出し元をホストの実行権限から隔離しません。Bot宛てのDM、メンション可能なチャンネル、他のBotやWebhook、HTTP APIからの入力により、以下の操作が確認なしに実行される可能性があります。

- 実行ユーザーがアクセス可能なすべてのファイルシステムの読み書き
- 任意のシェルコマンドの実行、ネットワーク通信、パスワードなしsudo
- Botがアクセス可能なすべてのチャンネル・スレッド・DMへの操作
- Home Assistantを接続した場合、そのトークンのユーザーが行えるすべての操作（鍵やアラームを含む）
- ローカルファイルのDiscordへの添付送信
- `@everyone` を含むDiscordの各種メンション通知
- デスクトップを入れた場合、neko のパスワードを知る人による、ログイン済みのChromeを含むデスクトップの操作

**信頼できない第三者が入力できる環境には絶対に配置しないでください。** Dockerコンテナ環境であっても、実行ユーザーにはパスワードなしsudo権限が付与されています。

## できること

- **会話**：常設チャンネル、メンションで始まる一時セッション、DMで会話します。同じ会話の投稿をまとめて受け取り、返信・リアクション・ファイル添付で応えます。更新や再起動の後も、開いていた会話を続きから再開します。
- **ツールの実行**：シェル、ファイル操作、Web検索、画像生成などを、ホスト上で確認なしに実行します。
- **記憶**：会話が途切れると内容を要約して日次記憶に残し、毎日決まった時刻に長期記憶（`MEMORY.md`）とワークスペースを整理します。
- **ハートビート**：ランダムな間隔で起き、チェックリストと「続けたいこと」の一覧（`AGENDA.md`）から一つ進めます。
- **スケジュール実行**：`cron.toml` のジョブを指定時刻に実行します。事前のシェルコマンドで変化があった時だけ起動することもできます。
- **出来事をきっかけにする予定**：「次に帰宅したら続きを話す」「旅行の話が出たら感想を聞く」のように、投稿・リアクション・ボイスチャンネルの出入り・家の機器の変化で動く予定を、Luna自身が `triggers.toml` に書いて管理します。GitHubやメールなど外部のサービスの出来事も、監視するプログラムをLunaが書いて `sources.toml` に登録すれば使えます（[sources.md](./docs/sources.md)）。
- **作業エージェント**：長い調査や制作を、会話とは別に動く作業エージェントへ任せます。会話と作業エージェント、作業エージェントどうしは互いにメッセージを送り合い、会話を止めずに進めます。
- **HTTP API**：ローカルのHTTPでイベントを受け、単発の実行や会話として処理します。
- **Home Assistant**：家の機器の状態を読み、操作します。玄関が開いた、洗濯機が終わったなどの変化をきっかけに動くこともできます。HAのAssistの会話エージェントとしても選べ、音声で話しかけられます。
- **ダッシュボード**：会話・作業エージェント・発火予定・使用枠などの現在の状態と、直近30日の日別トークン使用量をブラウザで確認できます（閲覧のみ）。
- **ボイスチャンネル**：Discordのボイスチャンネルにエージェントが自分で入り、人の発話を音声認識で聞き取って会話します。返事は文字で返すモードと、声で返すモードがあります。声のモードでは速いモデルがエージェントとして喋り、調べ物や操作はいつものエージェントに頼みます。音声認識と読み上げは、別に動かした speech.cpp のサーバー（Cohere Transcribe や Irodori-TTS など）で行い、読み上げ中に話しかけると、相づちなら話し続け、割り込みなら止めて聞きます。使うには `config.toml` の `[voice]` で speech.cpp のサーバーを指定し、割り込みと話し終わりの判定に使う `OPENAI_API_KEY`（OpenAIのDecisions API）を設定します（[voice.md](./docs/voice.md)）。
- **デスクトップ**：エージェント専用のデスクトップとChromeを常駐させます。エージェントがログインの要るサイトやアプリを画面で操作し、人はその画面をブラウザから見て手伝えます（Linuxのホストのみ）。

## 動作要件

- OS: macOS / Linux（native）、または Docker（linux/amd64, linux/arm64）
- Discord Bot Token（Message Content、Guild/DM Messages、Typing などのIntentが必要）
- ChatGPTのサブスクリプション（ChatGPTのアカウントでログインして使います）
- Claudeのモデルも使う場合：Claudeのサブスクリプション（Pro・Max）と [Claude Code](https://code.claude.com/docs) のCLI（nativeのみ。Dockerイメージには入っていません）
- Geminiのモデルも使う場合：Googleのアカウントと [Antigravity CLI](https://antigravity.google/docs/cli/acp/)（`agy`、1.5.17で確認。nativeのみ。Dockerイメージには入っていません）。Gemini 4 Neonには Google AI Pro・Ultra の有料プランが要ります
- Docker で動かす場合：Docker Engine と Docker Compose
- native で動かす場合：[mise](https://mise.jdx.dev/)（Node.js と pnpm を導入します）、ripgrep（エージェントが記憶やワークスペースの検索に使います）、Python 3（同梱のskillのスクリプトに使います）
- Git（任意。日次整理のたびにワークスペースのコミットを残します）

Windows、ダッシュボード以外のWeb UI、HTTPヘルスチェックエンドポイントは提供していません。

## はじめかた

### Docker

GHCRに公開しているイメージを使います。`./data` がコンテナのホームディレクトリにマウントされ、データは `./data/.luna` に保存されます。

```sh
git clone https://github.com/shun-shobon/luna-chat.git
cd luna-chat
cp .env.example .env   # DISCORD_BOT_TOKEN を設定する
mkdir -p data          # コンテナ内の実行ユーザーから書き込めるようにしておく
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

### ChatGPTへのログイン

`login` はデバイスコード方式です。表示されたURLを任意の端末のブラウザで開き、コードを入力すると、資格情報が `LUNA_HOME/auth/credentials.json` に保存されます。資格情報の更新に失敗した場合はダッシュボードに「ChatGPT 再ログインが必要」と表示されるので、同じ手順で再ログインしてください。

### Claudeのモデルを使う

Lunaを動かすユーザーで `claude` をPATHに置き、`LUNA_HOME/claude-code` を設定ディレクトリにしてログインしておくと、`config.toml` の `[models.*]` で `claude-code/claude-opus-5-6` などを選べます（[agent.md](./docs/agent.md)）。リクエストはClaude Code CLIを通してサブスクリプションの枠で送られ、超過課金に回された時点でLunaは実行を止めます。

```sh
CLAUDE_CONFIG_DIR="$LUNA_HOME/claude-code" claude auth login
```

この設定ディレクトリはLunaがモデルとして使うときだけのものです。エージェントがシェルから `claude` を使うときは、通常どおり `~/.claude` を使います。

### Geminiのモデルを使う

Lunaを動かすユーザーで `agy` をPATHに置き、`LUNA_HOME/antigravity` をデータディレクトリにしてログインしておくと、`config.toml` の `[models.*]` で `antigravity/gemini-4-hydrogen` と `antigravity/gemini-4-neon` を選べます（推論強度は `low`・`medium`・`high`・`xhigh`。[agent.md](./docs/agent.md)）。

```sh
AGY_CLI_DISABLE_AUTO_UPDATE=true agy acp --login --gemini-dir "$LUNA_HOME/antigravity"
```

表示されたURLをブラウザで開いてGoogleでログインし、認証後のページのURLか認可コードを貼ります。このデータディレクトリはLunaがモデルとして使うときだけのものです。エージェントがシェルから `agy` を使うときは、通常どおり `~/.gemini` を使います。

Lunaは、agyがモデルとの通信に使う未文書のAPIをローカルの中継で受け、要求の中身をLunaの履歴とツールに置き換えて送ります。agyにはツールを実行させません。企業のモデルゲートウェイやGemini APIのキーのように、agyが生成を別の経路へ送る設定（`AGY_LLM_GATEWAY_*` などの環境変数、`settings.json` の `modelProvider`）があると、Lunaはagyを起動せずに失敗します（[agent.md](./docs/agent.md)）。agyを更新するとこのAPIの形が変わって動かなくなるおそれがあるので、更新したら実際に会話して確かめてください。この使い方をGoogleがAntigravityの利用として認めているかは確認していません。

## 設定

### 環境変数

| 変数名                 | 必須   | デフォルト値 | 説明                                                                                                                                                                   |
| ---------------------- | ------ | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DISCORD_BOT_TOKEN`    | はい   | なし         | Discord Botのトークン。シェルやcheckの子プロセスには渡されません。                                                                                                     |
| `LUNA_HOME`            | いいえ | `~/.luna`    | データ保存先の絶対パス。                                                                                                                                               |
| `LOG_LEVEL`            | いいえ | `info`       | ログレベル（`trace` / `debug` / `info` / `warn` / `error`）。                                                                                                          |
| `LUNA_HTTP_HOST`       | いいえ | `127.0.0.1`  | HTTP APIの待ち受けアドレス。Docker Composeではコンテナ内で`0.0.0.0`を使用。                                                                                            |
| `LUNA_HTTP_PORT`       | いいえ | `3000`       | HTTP APIのポート。Docker Composeではホスト側の公開ポートに使用。                                                                                                       |
| `LUNA_DASHBOARD_HOST`  | いいえ | `127.0.0.1`  | ダッシュボードの待ち受けアドレス。LANへ公開する場合は`0.0.0.0`。                                                                                                       |
| `LUNA_DASHBOARD_PORT`  | いいえ | `3001`       | ダッシュボードのポート。Docker Composeではホスト側の公開ポートに使用。                                                                                                 |
| `TZ`                   | いいえ | システム依存 | スケジュール等に用いるタイムゾーン。Docker環境のデフォルトはAsia/Tokyo。                                                                                               |
| `HOME_ASSISTANT_URL`   | いいえ | なし         | Home AssistantのURL（例 `http://homeassistant.local:8123`）。トークンと組で指定。                                                                                      |
| `HOME_ASSISTANT_TOKEN` | いいえ | なし         | Home Assistantの長期アクセストークン。シェルやcheckの子プロセスにも渡ります。                                                                                          |
| `OPENAI_API_KEY`       | いいえ | なし         | ボイスチャンネルの割り込みと話し終わりの判定（Decisions API）に使う鍵。`[voice]` を使うなら必須（既定の判定モデルの場合）。シェルやcheckの子プロセスには渡されません。 |
| `TYPESAFE_API_KEY`     | いいえ | なし         | 割り込み判定に TypeSafe の Jev を選んだ時の鍵。シェルやcheckの子プロセスには渡されません。                                                                             |

`LOG_LEVEL` を `debug` または `trace` にすると、メッセージ本文やプロンプト、ツール引数などが標準出力に出ます。既知のトークン等はマスクしますが、平文に含まれる機密情報を完全に取り除けるとは限りません。

### `LUNA_HOME` の中身

起動時、足りないディレクトリやファイルを生成します（既存のファイルは上書きしません）。`*` を付けたものは、ワークスペースを新しく作る初回だけ生成します。

```text
~/.luna/
├── config.toml
├── auth/                  # ChatGPTの資格情報（credentials.json）
├── claude-code/           # Claudeのモデルに使う Claude Code の設定ディレクトリ（ログインもここ）
├── antigravity/           # Geminiのモデルに使う agy のデータディレクトリ（ログインもここ）
├── sessions/              # エージェントのセッションの記録（日付ごと）
│   └── blobs/             # 記録に出てくる画像
├── state/                 # 使用枠など、実行中に書き出す状態（usage.json）
└── workspace/
    ├── LUNA.md            # エージェントの名前・人格・話し方（既定は「ルナ」）
    ├── MEMORY.md          # 長期記憶
    ├── memory/            # 日次記憶とトピック記憶
    │   └── topics/know-how.md  # * 調べ方・作業のコツ
    ├── users/             # 人ごとのメモ（<ユーザーID>.md）。その人が話し始めた時に読み込む
    │   └── README.md      # * メモの書き方
    ├── HEARTBEAT.md       # ハートビートで確認するチェックリスト
    ├── AGENDA.md          # 続けたいこと・約束・関心の一覧
    ├── .agents/skills/    # エージェントが必要な時に読む手順（自分で書き足す）
    │   ├── self-review/   # * 週次の見直し（会話を振り返ってLUNA.md・MEMORY.mdを直す）
    │   └── x-status-fetch/  # * Xの投稿の取得
    ├── cron.toml          # 定期実行タスクの設定（週次の見直しを含む）
    ├── triggers.toml      # 出来事をきっかけにする予定（任意。初回には生成しない）
    └── sources.toml       # 外部のサービスを監視するプログラムの一覧（任意。初回には生成しない）
```

skillは、`workspace/.agents/skills/` のほかに `~/.agents/skills/` からも読み込みます。cron・ハートビート・trigger・sourceの編集、skillの作成の手順はLunaに組み込まれています。使えるskillと読み込んだ回数は、ダッシュボードの「スキル」タブで確認できます。

週次の見直しは、毎週日曜15:00に直近7日の会話から人の反応を拾い、`LUNA.md`・`MEMORY.md` の変更案を `luna-chat replay` で現行と比べ、よくなった時だけエージェント自身が反映します。変更前のファイルと比較の結果は `workspace/output/self-review/<日付>/` に残ります。止めたい時は `cron.toml` の `self-review-weekly` を `enabled = false` にしてください。

### `config.toml`

`[memory]` セクションは必須です。その他の項目は省略でき、省略した項目にはデフォルト値が入ります。

```toml
[memory]
enabled = true
maintenance_cron = "0 4 * * *"

[discord]
allowed_channel_ids = []
allow_dm = true
```

- `memory.enabled`: アイドル終了時の記憶保存と日次整理をまとめて有効/無効にします。
- `memory.maintenance_cron`: 日次整理を実行するcronスケジュール（ローカルタイムゾーン）。
- 設定の変更は、`[voice]` を除いて再起動なしで反映されます。モデル、ハートビート間隔などの全項目は [SPEC.md](./docs/SPEC.md#設定) を参照してください。

### `cron.toml`

```toml
[[jobs]]
id = "daily-summary"
enabled = true
kind = "recurring"
cron = "0 21 * * *"
prompt = "今日の会話を確認して、必要ならDiscordへ要約を送る"

[[jobs]]
id = "release-watch"
enabled = true
kind = "recurring"
cron = "*/30 * * * *"
check = "./scripts/check-release.sh"
prompt = "data.check_output にある新しいリリースを要約し、Discordへ報告する"
```

定期ジョブの `check` には、発火時にエージェントより先にワークスペースで実行するシェルコマンドを指定できます。終了コード0で標準出力があれば、その内容を `check_output` としてプロンプトとともに渡します。出力が空、または失敗・タイムアウト（120秒）した場合はエージェントを起動しません。詳細は [automation.md](./docs/automation.md#事前判定コマンド) を参照してください。

## 使いかた

### Discord

メッセージを受け取る条件は3つです。

- **常設チャンネル**：`allowed_channel_ids` に登録したチャンネルでは、Luna自身の発言を除くすべてのメッセージを受け取ります。
- **一時セッション**：未登録のチャンネルやスレッドでは、Lunaへのメンションで一時セッションが始まり、しばらく発言がないと終わります（既定で55分）。セッション中はメンションなしの発言も受け取ります。
- **DM**：デフォルトですべてのユーザーからのDMを受け取ります。

スラッシュコマンドは、メッセージを受け取れるチャンネルやDMで使えます（未登録チャンネルでは一時セッション中のみ）。

- `/luna model [model] [effort]`: 現在のセッションで使うモデルと推論強度（reasoning effort）を変更します。
- `/luna end`: 現在のセッションを終了します。処理中のターンの完了を待って記憶を保存し、セッションを閉じます。
- `/luna channel add` / `/luna channel remove`: 実行したチャンネルを常設チャンネルに追加・削除します。ギルド内であれば誰でも実行でき、設定ファイルにすぐ反映されます。

### HTTP API

`POST http://127.0.0.1:3000/events` にJSONを送ります。認証はありません。Native起動ではループバックでのみ待ち受け、Docker Composeでもホストのループバックにのみポートを公開します。`LUNA_HTTP_PORT` を設定した場合はURLのポートを読み替えてください。

```sh
curl -i http://127.0.0.1:3000/events \
  -H 'Content-Type: application/json' \
  -d '{"execution":"one_shot","response_mode":"wait","event":{"type":"sensor.changed.v1","data":{"value":24}}}'
```

- `execution` は独立した実行の `one_shot`、または `session_id` が同じ入力で会話を共有する `conversation` を指定します。
- `response_mode` は受付後すぐ `202` と `request_id` を返す `async`、または処理完了まで待つ `wait` を指定します。両方の実行方式で選べます。`async` の結果を後から取得するAPIはありません。
- `event.type` は空でない文字列、`event.data` は任意のJSON値です。LunaがイベントIDと時刻を付け、エージェントには `event.data.payload` として渡します。
- `wait` の場合、エージェントが `http_respond` ツールで `request_id`、HTTPステータス、JSON本文を指定すると、その内容を処理完了後に返します。指定がなければ `204`、処理失敗なら `500` です。

会話を続ける場合は `execution` を `conversation` にし、同じ `session_id` を送ります。会話は通常のアイドル期限後に終了します。

```sh
curl -i http://127.0.0.1:3000/events \
  -H 'Content-Type: application/json' \
  -d '{"execution":"conversation","response_mode":"async","session_id":"home-automation","event":{"type":"sensor.changed.v1","data":{"value":25}}}'
```

### Home Assistant

`HOME_ASSISTANT_URL` と `HOME_ASSISTANT_TOKEN` を設定すると、LunaがHome Assistantのエンティティを調べて操作できるようになります。トークンはHAのプロフィール画面の「長期アクセストークン」で作ります。呼べるサービスや対象は制限しないので、操作させたくない機器がある場合は、権限を絞ったHAのユーザーでトークンを作ってください。

機器の変化で動く予定は、ワークスペースの `triggers.toml` にLuna自身が書きます。手で書いても構いません（書き方は [triggers.md](./docs/triggers.md)）。

```toml
[[triggers]]
id = "front-door"
on = "home_assistant.state_changed.v1"
where = { entity_id = "binary_sensor.front_door", new_state = "on" }
to = { kind = "dm_user", userId = "1234567890" }
memo = "玄関が開いた。心当たりがあるか聞く"
```

Assistの会話エージェントとして使うには、HAにカスタム統合 [ha-luna](https://github.com/shun-shobon/ha-luna) を入れ、Luna の HTTP API のURL（例 `http://luna.local:3000`）を設定します。HAが別のホストにある場合は `LUNA_HTTP_HOST=0.0.0.0` が必要です。HTTP APIには認証がないため、そのネットワーク内の全員がLunaを動かせます。Lunaが最初から把握するのは、HAの「音声アシスタントに公開」でAssistに公開した機器です。一覧の取得には管理者のトークンが要ります。HA側の設定方法はha-lunaのREADMEを参照してください。

### ダッシュボード

`http://127.0.0.1:3001/` を開くと、Lunaのいまの状態を確認できます（3秒ごとに自動更新、閲覧のみ）。

- ChatGPTの認証状態と使用枠
- 会話セッションごとのフェーズ（考え中・待機中など）と経過時間、未処理の入力
- 実行中のハートビート・スケジュール・日次整理などのイベント実行
- 作業エージェントの一覧（動作中かどうか、依頼と送受信したメッセージ、止まった理由）
- 次のハートビート・日次整理・スケジュールの発火予定
- 出来事をきっかけにする予定の状態と発火した回数
- Home Assistantとの接続状態
- 最近の出来事（受信メッセージやツールの入力・結果を含むログ）

認証はありません。会話本文や作業エージェントとのメッセージが表示されるため、`LUNA_DASHBOARD_HOST=0.0.0.0` でLANへ公開する場合は、そのネットワーク内の全員が閲覧できます。Docker Composeではホストのループバックにのみ公開します。

### デスクトップ

Ubuntu 24.04 のホスト（native、実行ユーザー `luna`、ログインシェルで `pnpm` が使えること）で、root で次を実行します。

```sh
deploy/desktop/install.sh
```

Google Chrome、neko、AT-SPI、上のバーと下のドック（tint2）などを入れ、`luna-desktop.target` を有効にして起動し、ワークスペースに skill `luna-desktop` を置きます。`http://<ホスト>:8080/` を開き、`/etc/luna-desktop/neko.env` のパスワードでログインすると、エージェントの画面を見て操作できます。WebRTC に `59000/udp` を使います。ログインが必要なサイトは、この画面から一度ログインしておくとエージェントが使えます。構成は [deploy/desktop/README.md](./deploy/desktop/README.md) を参照してください。

### 指示の比較（再生）

記録した会話の入力を、異なる `LUNA.md`・`MEMORY.md` で再生して振る舞いを比べられます。外へ作用するツールは実行せず、呼び出しを記録します。詳細は [agent.md](./docs/agent.md#再生) を参照してください。

```sh
pnpm exec luna-chat replay --scenes scenes.json --out ./replay-out \
  current=$LUNA_HOME/workspace proposed=./proposed
```

## 運用

ログはすべて標準出力にJSON Lines形式で出ます。ファイルへの保存、ログローテーション、プロセスの常駐監視は、systemdやDockerなど実行環境のプロセス管理に任せてください。

SIGINTまたはSIGTERMを受け取ると、新しいメッセージの受付を止め、処理中の実行をすべて終えてから終了します。

## ドキュメント

- [SPEC.md](./docs/SPEC.md)：機能仕様、設定項目、エラー時の挙動（機能ごとのファイルへの一覧を含む）
- [ARCHITECTURE.md](./docs/ARCHITECTURE.md)：内部アーキテクチャ、状態遷移、設計方針
- [AGENTS.md](./AGENTS.md)：開発の手順と規約、リリース手順

## ライセンス

[MIT](./LICENSE)
