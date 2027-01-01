# ツール

エージェントのセッションに渡すツールと、ツールの実行に共通する振る舞い（シェルの作業ディレクトリ、一時ディレクトリ、バックグラウンド実行、待機）を定める。機能固有のツールの入出力は、各機能のファイルにある。

## ツールの一覧

エージェントのセッションを開くとき、実行元の区分に応じたツールを渡す。ツールは呼び出された時点で実行し、結果（失敗時はエラーの内容）をそのままエージェントへ返す。同じ応答で呼ばれた複数のツールは並行して実行する。入力スキーマに合わない呼び出しは、検証エラーをツールの失敗として返す。ただし、文字列を受け付けない引数が文字列で届き、それがJSONのオブジェクトか配列として読めるときは、読んだ値に置き換えてから検証する（モデルが `send_message` の `target` などをJSON文字列にして送ることがあるため）。

実行元の区分は次の5つとする。開発者指示も同じ区分ごとに、渡すツールに合わせて組み立てる（[agent.md](./agent.md)）。

| 区分    | 実行元                                                                                                |
| ------- | ----------------------------------------------------------------------------------------------------- |
| Discord | Discordのチャンネル・スレッド・DMの会話セッション                                                     |
| HTTP    | HTTPの会話セッション（`http:<session_id>`）と、HTTPのワンショット実行（[http-api.md](./http-api.md)） |
| Assist  | Assistの会話セッション（[home-assistant.md](./home-assistant.md)）                                    |
| その他  | ハートビート・日次整理・スケジュール・trigger のイベント実行                                          |
| 作業    | 作業エージェント（[sessions.md](./sessions.md)）                                                      |

Discordへ直接書き込めるのはDiscordの会話だけとする。それ以外の実行がDiscordで発言するときは、`session_message` で対象の会話セッションに任せる。

| ツール                                                                                                    | 内容                                                                                                                    | Discord | HTTP | Assist | その他 | 作業 |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------- | ---- | ------ | ------ | ---- |
| `exec_command` / `write_stdin`                                                                            | シェルコマンドの実行。終わらないコマンドはセッションIDを返し、`write_stdin` で入力と出力の取得を続ける（PTYは使わない） | ◯       | ◯    | ×      | ◯      | ◯    |
| `stop_background`                                                                                         | バックグラウンド実行（サブエージェントを含む）を止める                                                                  | ◯       | ◯    | ×      | ◯      | ◯    |
| `read` / `edit` / `write`                                                                                 | ワークスペースのファイルの読み書き                                                                                      | ◯       | ◯    | ×      | ◯      | ◯    |
| `view_image`                                                                                              | 画像ファイルを読み、必要なら縮小してエージェントへ渡す                                                                  | ◯       | ◯    | ×      | ◯      | ◯    |
| `web_run`                                                                                                 | Web検索・ページの閲覧（ChatGPTのバックエンドを使う）                                                                    | ◯       | ◯    | ×      | ◯      | ◯    |
| `image_gen`                                                                                               | 画像の生成・編集。結果を一時ディレクトリへ保存する                                                                      | ◯       | ◯    | ×      | ◯      | ◯    |
| `load_skill`                                                                                              | skillの本文の読み込み（[skills.md](./skills.md)）                                                                       | ◯       | ◯    | ×      | ◯      | ◯    |
| `wait`                                                                                                    | 指定秒数の待機                                                                                                          | ◯       | ◯    | ×      | ◯      | ◯    |
| `read_message_history` / `list_channels` / `list_guild_emojis`                                            | Discordの読み取り（[discord.md](./discord.md)）                                                                         | ◯       | ◯    | ×      | ◯      | ◯    |
| `ha_get_state` / `ha_call_service`                                                                        | Home Assistantの状態の取得と操作（[home-assistant.md](./home-assistant.md)）。HAの接続を設定した場合のみ                | ◯       | ◯    | ◯      | ◯      | ◯    |
| `ha_list_entities` / `ha_list_services`                                                                   | Home Assistantのエンティティとサービスの一覧（[home-assistant.md](./home-assistant.md)）。HAの接続を設定した場合のみ    | ◯       | ◯    | ×      | ◯      | ◯    |
| `send_message` / `reply_message` / `edit_message` / `delete_message` / `add_reaction` / `remove_reaction` | Discordへの書き込み（[discord.md](./discord.md)）                                                                       | ◯       | ×    | ×      | ×      | ×    |
| `voice_join` / `voice_leave` / `voice_report`                                                             | ボイスチャンネルへの参加・退出、音声モードの依頼の結果の報告（[voice.md](./voice.md)）。`[voice]` を設定した場合のみ    | ◯       | ×    | ×      | ×      | ×    |
| `subagent`                                                                                                | サブエージェントの開始（[subagents.md](./subagents.md)）                                                                | ◯       | ×    | ×      | ◯      | ◯    |
| `session_message`                                                                                         | 別のセッションへメッセージを送る（[sessions.md](./sessions.md)）                                                        | ◯       | ◯    | ◯      | ◯      | ◯    |
| `session_start`                                                                                           | 作業エージェントの開始（[sessions.md](./sessions.md)）                                                                  | ◯       | ◯    | ◯      | ◯      | ◯    |
| `session_stop` / `session_list` / `session_show`                                                          | 作業エージェントの停止・検索・閲覧（[sessions.md](./sessions.md)）                                                      | ◯       | ◯    | ×      | ◯      | ◯    |
| `http_respond`                                                                                            | HTTPの完了待ちリクエストへの応答（[http-api.md](./http-api.md)）                                                        | ×       | ◯    | ×      | ×      | ×    |
| `assist_respond`                                                                                          | 家電の操作とAssistへの返答（[home-assistant.md](./home-assistant.md)）                                                  | ×       | ×    | ◯      | ×      | ×    |
| `assist_announce`                                                                                         | Assistの端末での読み上げ（[home-assistant.md](./home-assistant.md)）。HAの接続を設定した場合のみ                        | ×       | ×    | ◯      | ×      | ×    |

サブエージェントは区分に含めない。渡すツールは種類ごとに決まり、[subagents.md](./subagents.md#種類) にある。

## 長い結果

汎用ツール（シェル、`read`/`edit`/`write`、`view_image`、`web_run`、`image_gen`、`load_skill`）を除くツールの成功した結果が30000文字を超えたら、全文をセッションの一時ディレクトリの `tool-results/` に保存し、エージェントへは結果の代わりに次の文を返す。汎用ツールはそれぞれ出力の上限を持つか、`load_skill` のように全文が要るため対象にしない。失敗の結果は短く、全文が立て直しに要るため対象にしない。

```text
Result too large (43239 characters). Full result saved to: /tmp/luna/<セッションID>/tool-results/list_channels-<UUID>.json
Read or search that file when you need the rest.

Preview (first 2000 characters):
<保存した内容の先頭2000文字>
```

- 結果がJSONとして読めるときは、行単位で読み・検索できるよう字下げして `.json` に保存する。それ以外は `.txt` にそのまま保存する。
- 30000文字はClaude Codeのシェルの結果の上限に合わせた値で、`list_channels` の全件（本番で約4.3万文字）は保存に回り、`read_message_history` の多く（本番で9割が2.3万文字以下）はそのまま返る。
- 保存に失敗したら、ツールの失敗としてエラーの内容を返す。

## シェルの作業ディレクトリ

`exec_command` はワークスペースから始める。コマンドの中で `cd` すると、次のコマンドはその場所で実行する（Claude Codeのシェルと同じ）。

- 引き継ぐのは、終了コード0で終わったコマンドの、終わった時の作業ディレクトリである。`write_stdin` で続きを受け取ったコマンドも含む。場所が変わったら、結果に `Working directory is now <パス>` を添える。
- 失敗したコマンド、`workdir` を指定したコマンド、バックグラウンド実行の `cd` は引き継がない。`exec` や、自分で `EXIT` の trap を置いたコマンドも引き継がない。`workdir` はそのコマンドだけの作業ディレクトリで、相対パスは今の作業ディレクトリから解決する。
- 移動先はワークスペースの外でもよい。Claude Codeは許可した場所の外へ移ると元に戻すが、Lunaにはその許可の仕組みがない。
- 環境変数やシェルの関数は引き継がない。
- 今の作業ディレクトリは一時ディレクトリの `cwd` に記録し、セッションを記録から開き直しても同じ場所で続ける。
- 作業ディレクトリが消えていたら、コマンドを実行せずにツールの失敗とし、次のコマンドからワークスペースで実行する。
- `read`・`edit`・`write`・`view_image` の相対パスは、`cd` に関わらずワークスペースから解決する。

## 一時ディレクトリ

エージェントのセッションを開くたびに、OSの一時ディレクトリ（Node.jsの `os.tmpdir()`）の下に `luna/<セッションID>/` を作る。エージェントは試行環境・途中のコピー・ダウンロードした素材をここに作り、残したいものをワークスペースへ移す。

- シェルツールの子プロセスには、このパスを `TMPDIR` として渡す。エージェントはパスが要る時に `echo $TMPDIR` で調べる。システムプロンプトにはパスを書かない。セッションごとに変わる文が入ると、その後ろのプロンプトキャッシュを次のセッションで使えなくなるためである。
- `image_gen` の結果は `generated_images/`、バックグラウンド実行の出力は `background/`、長い結果は `tool-results/` に保存する。
- Lunaは一時ディレクトリを削除しない。セッションを閉じた後も残り、消すのはOSの一時ファイルの掃除（systemd-tmpfiles の定期削除や起動時の削除など）に任せる。

## バックグラウンド実行

シェルコマンドとサブエージェントは、実行の終了を待たずに動かし続けられる。以下はシェルコマンドの動かし方で、サブエージェントの開始と結果は [subagents.md](./subagents.md) にある。節の最後の「残っている間の待ち方」は両方に共通する。

`exec_command` に `run_in_background: true` を指定すると、コマンドを起動してすぐ `{ id, output_path }` を返し、実行の終了を待たずに動かし続ける。

- `timeout_seconds`（1以上7200以下の整数、既定1800）で上限時間を指定できる。`run_in_background` なしの `timeout_seconds` と、`run_in_background` と `tty`・`yield_time_ms`・`max_output_tokens` の組み合わせはツールの失敗とする。
- stdinを閉じて起動し、標準出力と標準エラー出力を `output_path`（一時ディレクトリの `background/<id>.log`）に書き出す。同時に動かせる数に上限は設けない。
- 上限時間を過ぎたら、プロセスグループへSIGTERMを送り、2秒後に残っていればSIGKILLを送る。
- コマンドが終了したら、プロセスグループに残った子孫も同じ手順で止めてから、同じセッションへ `background_exit` を渡す。実行中なら割り込み入力として同じ実行へ入り、実行していなければ次の実行の入力の前に入る。
- `stop_background`（`{ id: string }`）は、そのプロセスグループを同じ手順で止める。サブエージェントのIDなら、そのサブエージェントを止める。動いていないIDはツールの失敗とする。
- `stop_background` で止めたもの、セッションを閉じる時に止めたもの、シャットダウンで止めたものには `background_exit` を渡さない。セッションを閉じると、残っているバックグラウンド実行を止める。再起動をまたいで再開はしない。

```ts
type BackgroundExit = {
	id: string;
	command: string;
	reason: "exited" | "timed_out";
	exit_code: number; // シグナルで終了した場合は 128 + シグナル番号
	started_at: string;
	ended_at: string;
	output_path: string;
	output_tail: string; // 出力の末尾8KiB
};
```

### 残っている間の待ち方

バックグラウンド実行が残っている間は、セッションを閉じずに完了を待つ。以下の「完了通知」は、`background_exit` と `subagent_result` を指す。

- 会話: アイドル時間を計測しない。
- イベント実行: 実行が終わってもバックグラウンド実行が残っていれば、完了通知を受けて同じセッションで実行を続け（入力の最後に `worker_board` を付ける）、残りがなくなってからセッションを閉じる。HTTPの完了待ちの応答は、このような続きの実行を待たない。
- 作業エージェント: [sessions.md](./sessions.md) の「実行が終わった後の判断」のとおり。

## 待機

`wait` は `{ duration_seconds: number }` を指定して指定秒数待機し、同じ実行の中で続ける。`duration_seconds` は1以上 `2147483` 以下の整数とする。待機中に届いた入力は待機の後に入る。実行の中断（`session_stop`、シャットダウン）で打ち切られ、ツールの失敗として扱われる。

## 内部設計

### 実行とツールのオーケストレーション

```text
検証済み入力
     │
     ├─ セッションを開く: OpenAgentSession(origin, model?)
     │     ├─ 区分 = sessionAudienceOf(origin)
     │     ├─ システムプロンプト = 区分ごとの開発者指示 + skill一覧 + LUNA.md + MEMORY.md（作業エージェントは後ろ2つを除く。Assistはskill一覧の代わりに、末尾へ家の一覧を入れる）
     │     ├─ モデル = 渡されたモデル、なければ区分ごとの設定（作業エージェントは設定を持たず、開始時に保存したモデルを必ず渡す）
     │     └─ ツール = 区分の ToolSet.bind({ ownerId, origin })（長い結果の保存で包む） + 汎用ツール（Assistを除く）
     │
     ├─ run([種類付きメッセージ…])
     │     ├─ モデルがツールを呼ぶ → その場で実行して結果を返す（同じ応答の呼び出しは並行）
     │     ├─ 実行中の入力は steer で次のリクエストの前に入る
     │     └─ 一時的な失敗は同じセッションの続きから再実行（アダプター内）
     │
     ├─ ToolSet.release(ownerId)  # 待機の解放
     │
     ├─ waitForBackground()  # バックグラウンド実行が残っていれば、通知が届くまで待って同じセッションで続ける
     │
     └─ 完了 / 失敗 / 中断を実行元へ返す
```

- 実行元（`ToolOrigin`: 会話セッション、イベント、作業エージェント）と `ownerId` はセッションを開くときにツールへ束ねる。`session_start` や `session_message` は、エージェントの入力ではなくこの実行元で送り主を決める。
- 区分は実行元から決める。会話はセッションの送信元（Discord・HTTP）とキー（Assist）で、イベントは送信元が `http` かどうかで分ける。どれにも当たらない会話セッションは、ツールを推測で選ばずにセッションを開く失敗とする。区分ごとのツール集合と開発者指示はコンポジションルートが組み立てる。
- 長い結果の保存は、アダプターが `spec.tools` を pi のツールへ変換するときに包む。保存先の一時ディレクトリがアダプターの中で決まるため。
- `defineTool` はzodの入力スキーマで1回だけ検証し、パラメータのJSON Schemaは `z.toJSONSchema` で作る。ツール名は集合の中で一意でなければならない。
- ツールの失敗（検証エラー・例外）は `isError` の結果としてエージェントへ返し、実行は止めない。成功と失敗は `tool.succeeded`・`tool.failed` としてログに残す。
- 汎用ツール（シェル、`read`/`edit`/`write`、`view_image`、`web_run`、`image_gen`、`load_skill`）は、エージェントのアダプターが `spec.harnessTools` に応じて作る。
- JSON文字列の引数の読み直しは、piのツールへ変換するとき（`toPiAgentTool`）に `prepareArguments` として付ける。piが自前のスキーマで検証してからツールを呼ぶため、`defineTool` のzodの検証では間に合わない。pi-coding-agentのツールをそのまま使う `read`/`edit`/`write`/`view_image` には付けない。

### バックグラウンド実行

```text
exec_command(run_in_background) ─► シェルツールのバックグラウンド実行の表（セッションごと）
                                         │ 終了（通知あり）       │ stop_background / stopBackground / dispose（通知なし）
                                         ▼                        ▼
                         PiAgentSession.onBackgroundExit    PiAgentSession.onBackgroundStopped
                           ├ 実行中: steer                      └ 残りも通知もなければ待ちを false で解く
                           └ 実行外: pending に積み、待ちを true で解く ─► 次の run の入力の前に入れる
```

- `AgentSession` は `hasBackground()`・`waitForBackground()`・`stopBackground()` を持つ。`waitForBackground()` は、届いた通知があれば `true`、通知なしにすべて止まった（または初めから何もない）なら `false` で解決する。届いた通知は次の `run` の入力の前に入るため、持ち主は `run([])` で続けられる。
- `stopBackground()` は、まだ `run` に入れていない通知も捨てる。記憶保存やシャットダウンの直前に届いた通知を、`session_end` の実行に混ぜないため。
- 実行中かどうかの判定はアダプターが持つ。`run` の完了から持ち主の継続までの間に届いた通知を、持ち主ではなくアダプターが `pending` に積むため、取りこぼしが起きない。
- プロセスの出力は Node のパイプを通さずログファイルへ直接書かせる。長時間動くプロセスの出力をメモリに溜めないため。
- 持ち主ごとの続け方: 会話アクターは `IDLE` で待つ（[ARCHITECTURE.md](./ARCHITECTURE.md) の会話セッションの状態遷移）。EventExecutor は実行のたびに `waitForBackground()` を待ち、`true` なら `run([worker_board])` を続ける。WorkerService は `waitForBackground()` とメッセージの到着を待つ。
- シャットダウンでは EventExecutor の `stopBackground()` が実行中のすべてのセッションの `stopBackground()` を呼び、以後の待ちをしない。Discordの会話と作業エージェントは中断で、HTTPの会話は記憶保存の前に止める。
