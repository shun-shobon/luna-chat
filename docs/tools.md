# ツール

エージェントのセッションに渡すツールと、共通する振る舞い（長い結果の保存、シェルの作業ディレクトリ、一時ディレクトリ、バックグラウンド実行、待機）を定める。機能固有のツール入出力は各機能のファイルにある。

## ツールの一覧

セッションを開くとき、実行元の区分に応じたツールを渡す。ツールは呼び出された時点で即時実行し（同一応答内の複数呼び出しは並行）、失敗はエラー内容としてエージェントへ返す。

文字列を受け付けない引数に JSON オブジェクト/配列の文字列が渡された場合は、デコードしてからスキーマ検証する（モデルが構造化引数を文字列化して送ることがあるため）。また、Gemini が自己参照 `$ref` を含むスキーマを HTTP 400 で拒否するため、どのツールの入力スキーマにも自己参照定義を使わない（任意の JSON を受ける場合は `z.record(z.string(), z.unknown())` 等で受け、`parseInput` で検証する）。

| 区分    | 実行元                                                                                                |
| ------- | ----------------------------------------------------------------------------------------------------- |
| Discord | Discordのチャンネル・スレッド・DMの会話セッション                                                     |
| HTTP    | HTTPの会話セッション（`http:<session_id>`）と、HTTPのワンショット実行（[http-api.md](./http-api.md)） |
| Assist  | Assistの会話セッション（[home-assistant.md](./home-assistant.md)）                                    |
| その他  | ハートビート・日次整理・スケジュール・trigger のイベント実行                                          |
| 作業    | 作業エージェント（[sessions.md](./sessions.md)）                                                      |

Discordへ直接書き込めるのは Discord の会話のみとする。他の区分から Discord で発言したい場合は `session_message` で対象会話に任せる。サブエージェントのツールは [subagents.md](./subagents.md#種類) で種類ごとに定める。

| ツール                                                                                                    | 内容                                                                                             | Discord | HTTP | Assist | その他 | 作業 |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------- | ---- | ------ | ------ | ---- |
| `exec_command` / `write_stdin`                                                                            | シェル実行。継続中のプロセスはセッションIDを返し `write_stdin` で入出力を続ける（PTYは使わない） | ◯       | ◯    | ×      | ◯      | ◯    |
| `stop_background`                                                                                         | バックグラウンド実行（シェル・サブエージェント）の停止                                           | ◯       | ◯    | ×      | ◯      | ◯    |
| `read` / `edit` / `write`                                                                                 | ワークスペースのファイル読み書き                                                                 | ◯       | ◯    | ×      | ◯      | ◯    |
| `view_image`                                                                                              | 画像ファイルの読み込み（必要なら縮小）                                                           | ◯       | ◯    | ×      | ◯      | ◯    |
| `web_run`                                                                                                 | Web検索・ページ閲覧（ChatGPTバックエンド経由）                                                   | ◯       | ◯    | ×      | ◯      | ◯    |
| `image_gen`                                                                                               | 画像の生成・編集（一時ディレクトリへ保存）                                                       | ◯       | ◯    | ×      | ◯      | ◯    |
| `load_skill`                                                                                              | skill本文の読み込み（[skills.md](./skills.md)）                                                  | ◯       | ◯    | ×      | ◯      | ◯    |
| `wait`                                                                                                    | 指定秒数の待機                                                                                   | ◯       | ◯    | ×      | ◯      | ◯    |
| `read_message_history` / `list_channels` / `list_guild_emojis`                                            | Discordの読み取り（[discord.md](./discord.md)）                                                  | ◯       | ◯    | ×      | ◯      | ◯    |
| `ha_get_state` / `ha_call_service`                                                                        | Home Assistantの状態取得・操作（[home-assistant.md](./home-assistant.md)）。HA接続設定時のみ     | ◯       | ◯    | ◯      | ◯      | ◯    |
| `ha_list_entities` / `ha_list_services`                                                                   | Home Assistantのエンティティ・サービス一覧（[home-assistant.md](./home-assistant.md)）。HA設定時 | ◯       | ◯    | ×      | ◯      | ◯    |
| `send_message` / `reply_message` / `edit_message` / `delete_message` / `add_reaction` / `remove_reaction` | Discordへの書き込み（[discord.md](./discord.md)）                                                | ◯       | ×    | ×      | ×      | ×    |
| `voice_join` / `voice_leave` / `voice_report`                                                             | ボイスチャンネルの参加・退出・報告（[voice.md](./voice.md)）。`[voice]` 設定時のみ               | ◯       | ×    | ×      | ×      | ×    |
| `subagent`                                                                                                | サブエージェントの開始（[subagents.md](./subagents.md)）                                         | ◯       | ×    | ×      | ◯      | ◯    |
| `session_message`                                                                                         | 別セッションへのメッセージ送信（[sessions.md](./sessions.md)）                                   | ◯       | ◯    | ◯      | ◯      | ◯    |
| `session_start`                                                                                           | 作業エージェントの開始（[sessions.md](./sessions.md)）                                           | ◯       | ◯    | ◯      | ◯      | ◯    |
| `session_stop` / `session_list` / `session_show`                                                          | 作業エージェントの停止・検索・閲覧（[sessions.md](./sessions.md)）                               | ◯       | ◯    | ×      | ◯      | ◯    |
| `http_respond`                                                                                            | HTTP完了待ちリクエストへの応答（[http-api.md](./http-api.md)）                                   | ×       | ◯    | ×      | ×      | ×    |
| `assist_respond`                                                                                          | 家電操作とAssistへの返答（[home-assistant.md](./home-assistant.md)）                             | ×       | ×    | ◯      | ×      | ×    |
| `assist_announce`                                                                                         | Assist端末での読み上げ（[home-assistant.md](./home-assistant.md)）。HA接続設定時のみ             | ×       | ×    | ◯      | ×      | ×    |

## 長い結果

汎用ツール（シェル、`read`/`edit`/`write`、`view_image`、`web_run`、`image_gen`、`load_skill`、`subagent`）を除くツールの成功結果が 30,000 文字を超えたら、全文をセッションの一時ディレクトリ配下の `tool-results/` に保存し（JSONなら字下げして `.json`、それ以外は `.txt`）、保存先パスと先頭 2,000 文字のプレビューだけを返す。保存に失敗した場合はツールの失敗とする。失敗結果は立て直しに全文が必要なため対象外とする。

## シェルの作業ディレクトリ

`exec_command` はワークスペースから開始し、終了コード 0 で終わったコマンドの作業ディレクトリを次のコマンドへ引き継ぐ（`write_stdin` で継続したものも含む）。移動したら結果に `Working directory is now <パス>` を添える。

- 失敗したコマンド、`workdir` 指定コマンド、バックグラウンド実行、`exec` や独自の `EXIT` trap を使うコマンドでは引き継がない。`workdir` の相対パスは現在の作業ディレクトリ基準で解決する。
- 移動先はワークスペース外でもよい。環境変数やシェル関数は引き継がない。
- 現在の作業ディレクトリは一時ディレクトリの `cwd` に記録し、記録からのセッション再開時も引き継ぐ。作業ディレクトリが消えていた場合はコマンドを実行せず失敗とし、次回はワークスペースへ戻す。
- `read`・`edit`・`write`・`view_image` の相対パスは `cd` に関わらず常にワークスペース基準とする。

## 一時ディレクトリ

セッションごとに `os.tmpdir()/luna/<セッションID>/`（0700）を作成する。シェル子プロセスへは `TMPDIR` として渡し、システムプロンプトには書かない（[agent.md](./agent.md#システムプロンプト)）。`generated_images/`・`background/`・`tool-results/`・`cwd` をここに置く。終了後の削除はOSの一時ファイル掃除に任せる。

## バックグラウンド実行

シェルコマンド（`exec_command` に `run_in_background: true`）とサブエージェント（[subagents.md](./subagents.md)）は、終了を待たずに動かし続けられる。

- シェルのバックグラウンド実行は即時 `{ id, output_path }` を返し、標準出力・標準エラーを `background/<id>.log` へ書き出す。`timeout_seconds`（1〜7200、既定1800）を指定でき、`tty`・`yield_time_ms`・`max_output_tokens` との併用は失敗とする。同時数上限は設けない。
- 上限時間超過または `stop_background` 時はプロセスグループへ SIGTERM → 2秒後に SIGKILL を送る。終了時は残存子孫を片付けてから、終了理由・終了コード・出力末尾 8KiB 等を含む `background_exit` を同じセッションへ渡す（実行中なら割り込み入力、待機中なら次回入力の先頭）。
- `stop_background`・セッション終了・シャットダウンで止めたものには完了通知を渡さない。再起動をまたいで再開はしない。

### 残っている間の待ち方

バックグラウンド実行が残っている間、セッションは閉じずに完了通知（`background_exit`・`subagent_result`）を待つ。

- 会話: アイドルタイマーを止めて待つ。
- イベント実行: 完了通知を受けて同じセッションで実行を続け（末尾に `worker_board` を添える）、残りがなくなってから閉じる。HTTPの完了待ち応答はこの続きを待たない。
- 作業エージェント: [sessions.md](./sessions.md#動作中と停止中) のとおり。

## 待機

`wait`（`{ duration_seconds: 1〜2147483 }`）は指定秒数だけ待機して同じ実行内で続ける。待機中の新着入力は待機後に入り、実行の中断（`session_stop`・シャットダウン）では打ち切ってツールの失敗を返す。

## 内部設計

- **実行元の束ね**: 実行元（`ToolOrigin`）と `ownerId` はセッション開始時にツールへ束ねる。`session_start` や `session_message` の送り主はモデル入力ではなくこの実行元から決める。区分不明の会話セッションはツールを推測せずセッション開始を失敗とする。
- **JSON文字列引数の復元**: pi の検証より前に変換が必要なため、`toPiAgentTool` の `prepareArguments` でデコードする（pi-coding-agent 標準の `read`/`edit`/`write`/`view_image` には付けない）。
- **バックグラウンド実行の統合**: シェルのバックグラウンド実行と `SubagentPool` は共通のインターフェースで件数・停止・完了通知を `PiAgentSession` へ流し、上位層（会話・イベント・作業エージェント）からは区別せず `waitForBackground()` / `stopBackground()` で扱う。
