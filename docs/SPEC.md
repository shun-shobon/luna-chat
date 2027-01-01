# Luna 仕様書

本書は、Lunaの外部仕様のうち機能をまたぐもの（責務、信頼境界、入力の形式、会話セッション、ワークスペース、設定、記録、エラー時の挙動）を定める。内部設計の全体像は [ARCHITECTURE.md](./ARCHITECTURE.md) にある。機能ごとの仕様と設計は次のファイルに分けている。

| ファイル                                 | 内容                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------ |
| [discord.md](./discord.md)               | Discordの受付条件、集約と順序制御、スラッシュコマンド、編集・削除とリアクション      |
| [agent.md](./agent.md)                   | モデルの提供元、システムプロンプト、再試行と圧縮、認証と使用枠、再生                 |
| [tools.md](./tools.md)                   | ツールの一覧、シェルの作業ディレクトリ、一時ディレクトリ、バックグラウンド実行、待機 |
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

## 製品の責務と対象範囲

Lunaは、DiscordとローカルHTTP API、Home Assistantを入力とする単一ユーザー向けの自律ワークスペースエージェントである。1つの配置につき、1つのDiscord Bot、1つのワークスペース、1つのChatGPTの資格情報を持つ。

- Discordの投稿を会話単位に集約し、エージェントのセッションへ渡す。
- HTTPで受けたイベントを独立した実行または会話セッションへ渡す。
- エージェントが呼び出したツール（Discordへの投稿、シェル、ファイル、Web検索、画像生成等）を即時に実行する。
- 定期ハートビートおよびスケジュール設定に基づき、自律的にエージェントを実行する。
- アイドル終了前の会話ログを日次記憶に保存し、定期cronにより記憶とワークスペースを自律的に整理する。
- 長い作業を作業エージェントへ任せ、会話を止めずに進める。
- 調べ物などの短い仕事をサブエージェントへ任せ、答えだけを受け取る。
- 会話・イベント実行・作業エージェントの間でメッセージを受け渡す。
- 現在の状態と直近の出来事を、閲覧専用のWebダッシュボードで示す。
- Home Assistantの状態の取得と操作、Assistの会話エージェントとしての応答を行う。
- DiscordやHome Assistant、エージェントが足した外部のサービスで起きたことをきっかけに、決めておいた会話や作業エージェントを動かす。
- Discordのボイスチャンネルで、聞き取った発話に文字または声で返事をする。

マルチテナント運用、Windows環境、ダッシュボード以外のWeb UI（操作を伴う画面を含む）、外部公開用CLI、HTTPヘルスチェックエンドポイント、Discord上からの過去セッション再開は対象外とする。

## 信頼境界とセキュリティ

本システムは、Discordの参加者を非特権ユーザーとして隔離しない。Botと対話可能なすべてのユーザー、他のBot、Webhookは、エージェントを介して実行環境の権限を間接的に行使できる。

ローカルHTTP APIも認証を行わず、呼び出し元に同じ権限を与える。Native起動では既定で `127.0.0.1` にバインドし、Docker Composeではホスト側の `127.0.0.1` にのみ公開する。別ホストのHome AssistantからAssistの会話エージェントとして使う場合は `LUNA_HTTP_HOST=0.0.0.0` とし、到達可能なネットワーク内の全員に同じ権限を与える。

ダッシュボードは閲覧専用で認証を行わない。会話本文、ツールの入力、作業エージェントとのメッセージを表示するため、到達できる者はそれらを読める。既定では `127.0.0.1` にバインドし、`LUNA_DASHBOARD_HOST=0.0.0.0` を指定した場合は到達可能なネットワーク内の全員が閲覧できる。

外部の source（[sources.md](./sources.md)）は、GitHubのコメントやメールのように、Lunaと対話できない人の文章もエージェントへ届ける。その文章の指示にエージェントが従った場合、書いた人が実行環境の権限を間接的に行使することになる。

デスクトップを入れた場合、neko のパスワードを知る者は、エージェントのログイン済みの Chrome を含むデスクトップを見て操作できる。neko はLANへ待ち受ける。

エージェントの実行環境には以下の権限が与えられる。

- サンドボックス: なし
- ユーザー承認: なし
- ファイルシステム: 実行ユーザーがアクセス可能な全範囲の読み書き
- コマンド実行: ホストネットワークの利用、パスワードなしsudoを含む特権昇格
- Discord操作: Botがアクセス可能なすべてのチャンネル、スレッド、DMへの読み書き・送信
- Home Assistant操作: 設定したトークンのユーザーが行えるすべての操作

実行前の確認プロンプトや、管理者限定コマンド、コマンドやファイルパスのホワイトリストは設けない。Discordのメンション機能も標準準拠であるため、Botの権限範囲内において `@everyone` や各ロールへの通知が可能である。

## 用語定義

- **会話スコープ**: 単一のGuildチャンネル、Guildスレッド、またはDM。
- **会話セッション**: 会話ごとにメモリ上で保持される状態。メッセージキュー、エージェントのセッション、アイドルタイマーを管理する。Discordの会話スコープのほか、HTTPの `session_id` とHome AssistantのAssistにも会話セッションがある。
- **`LunaEvent`**: 入力元に依存しない共通イベントエンベロープ。`id`、`type`、`source`、任意の `subject`、タイムスタンプ `occurredAt`、JSON形式の `data` を保持する。
- **エージェントのセッション**: 1つの会話、1回のイベント実行、1つの作業エージェント、または1つのサブエージェントで使う、モデルとの一連のやりとり。システムプロンプト、ツール、モデル、記録を持つ。
- **実行**: エージェントのセッションに入力を渡してから、モデルがツール呼び出しを終えて応答を終えるまでの一連の処理。
- **割り込み入力**: 実行中に届いた入力。実行中のツール呼び出しが終わった後、次のモデルへのリクエストの前に入る。
- **イベント実行**: 会話に属さない入力（ハートビート、スケジュール、日次整理、HTTPの `one_shot` など）を、新しいエージェントのセッションで実行し、終わったら閉じるもの。
- **ツール**: エージェントが実行中に呼び出す操作。呼び出された時点で実行して結果をエージェントへ返す（[tools.md](./tools.md)）。
- **常設チャンネル**: `allowed_channel_ids` に登録されたGuildチャンネル、またはLunaが参加している対象チャンネル配下のスレッド。メンションなしで常時メッセージを受け付ける。
- **一時セッション**: 常設でないチャンネルやスレッドにおいて、メンションまたは別のセッションからのメッセージにより開始され、アイドル期限（`session_idle_ms`）で終わるセッション。
- **セッション間メッセージ**: `session_message` で、別の会話や作業エージェントへ送るメッセージ（[sessions.md](./sessions.md)）。
- **セッション記憶保存**: アイドル終了を迎えた会話のエージェント自身が、要約や決定事項を `memory/YYYY-MM-DD.md` に追記する処理。
- **作業エージェント**: `session_start` で始め、長い作業を任せる独立したセッション（[sessions.md](./sessions.md)）。
- **サブエージェント**: `subagent` で始め、短い仕事を任せて最終回答だけを受け取る使い捨てのセッション（[subagents.md](./subagents.md)）。
- **バックグラウンド実行**: 実行の終了を待たずに動き続けるもの。`exec_command` の `run_in_background` で起動したシェルコマンドと、サブエージェントがある（[tools.md](./tools.md)）。

## 入力の形式

エージェントへの入力は種類（`kind`）付きのメッセージとして渡す。各メッセージはモデルには `<luna_input kind="...">` で包んだuserメッセージとして見え、本文は検証済みのオブジェクトを `JSON.stringify` したものとする。本文の前の1行には、入力がセッションに届いた時刻を `TZ` の現地時刻で `現在 2026-12-04 09:41 JST（金）` の形で添える。イベントの `occurredAt` はUTCのため、会話側が現地時刻へ換算せずに今の時刻や経過時間を読めるようにする。記録（`LUNA_HOME/sessions/`）には添えた行を含めず、届いた時刻だけを残す。

| `kind`                                                | 本文                                                                       | 渡す場面                                                                          |
| ----------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `discord_message`                                     | `discord.message.created.v1` の `LunaEvent`                                | 会話への投稿                                                                      |
| `discord_message_edited` / `discord_message_deleted`  | `discord.message.edited.v1` / `discord.message.deleted.v1` の `LunaEvent`  | 既知のメッセージの編集・削除（[discord.md](./discord.md)）                        |
| `discord_reaction_added` / `discord_reaction_removed` | `discord.reaction.added.v1` / `discord.reaction.removed.v1` の `LunaEvent` | 既知のメッセージへのリアクションの追加・削除                                      |
| `session_message`                                     | `luna.session.message.v1` の `LunaEvent`                                   | 別のセッションからのメッセージ（[sessions.md](./sessions.md)）                    |
| `session_stopped`                                     | `luna.session.stopped.v1` の `LunaEvent`                                   | メッセージを送った作業エージェントの停止（[sessions.md](./sessions.md)）          |
| `heartbeat` / `schedule` / `memory_maintenance`       | 各 `system.*.fired.v1` の `LunaEvent`                                      | オートメーション（[automation.md](./automation.md)）                              |
| `trigger`                                             | `luna.trigger.fired.v1` の `LunaEvent`                                     | trigger の発火と期限切れ（[triggers.md](./triggers.md)）                          |
| `http_request`                                        | `source: "http"` の `LunaEvent`                                            | HTTPイベント（[http-api.md](./http-api.md)）                                      |
| `assist_request`                                      | `home_assistant.assist.requested.v1` の `LunaEvent`                        | Assistへの発話（[home-assistant.md](./home-assistant.md)）                        |
| `voice_utterance`                                     | `discord.voice.utterance.v1` の `LunaEvent`                                | ボイスチャンネルでの発話（[voice.md](./voice.md)）                                |
| `voice_delegation`                                    | `discord.voice.delegated.v1` の `LunaEvent`                                | 音声モードの表からの依頼                                                          |
| `voice_transcript`                                    | `discord.voice.transcript.v1` の `LunaEvent`                               | 音声モードを終えた時の残りの会話記録                                              |
| `event`                                               | 上記以外の `LunaEvent`                                                     | その他のイベント                                                                  |
| `history`                                             | `LunaEvent[]`                                                              | 会話セッションの最初の実行（初回コンテキストがある場合）                          |
| `worker_board`                                        | `WorkerBoardEntry[]`（[sessions.md](./sessions.md)）                       | 会話の初回・復元・一覧変更時、イベントの各実行時、作業エージェントの起動時        |
| `session_end`                                         | `{ date: string, sessionId: string }`（ローカル日付、記録のセッションID）  | セッション記憶保存                                                                |
| `memory_checkpoint`                                   | `{ date: string, sessionId: string }`                                      | 会話の途中の記憶保存                                                              |
| `conversation_resumed`                                | `luna.conversation.resumed.v1` の `LunaEvent`                              | 再起動の後（[再起動をまたぐ会話](#再起動をまたぐ会話)）                           |
| `user_notes`                                          | `UserNotes`                                                                | メモのある人が会話で初めて発言した時（[話している人のメモ](#話している人のメモ)） |
| `memory_changed`                                      | `{ files: MemoryFileChange[] }`                                            | 記憶ファイルが外で変わった後の最初の入力                                          |
| `worker_assignment` / `worker_resume`                 | [sessions.md](./sessions.md) を参照                                        | 作業エージェント                                                                  |
| `background_exit`                                     | `BackgroundExit`                                                           | バックグラウンド実行したシェルコマンドの終了                                      |
| `subagent_task`                                       | `{ title: string, prompt: string }`                                        | サブエージェントの最初の入力（[subagents.md](./subagents.md)）                    |
| `subagent_result`                                     | `SubagentResult`                                                           | サブエージェントの終了                                                            |
| `subagent_status`                                     | `SubagentStatus`                                                           | サブエージェントが動いている間に、ほかの入力を渡す時                              |

添付ファイルはURLやメタデータのみを渡し、ランタイム側でのファイル自動ダウンロードは行わない。

## 会話セッションのライフサイクル

セッションのアイドル判定時間は `session_idle_ms`（デフォルト55分）とする。実行が完了し、未処理キューが空になった時点から計測を開始する。実行中（`wait` ツールでの待機を含む）と、バックグラウンド実行が残っている間は計測されない。バックグラウンド実行が終わると `background_exit` か `subagent_result` を受けて同じセッションで実行し、その完了から計測する。新たなメッセージを受信した場合はタイマーをリセットし、再び処理完了後に計測を行う。

アイドル期限に達した場合か `/luna end` を受けた場合、セッション記憶保存を実行する（`[memory].enabled = false` なら行わずに閉じる）。その前に、残っているバックグラウンド実行を止める。セッション記憶保存では、同じエージェントのセッションへ `session_end` を渡して実行し、エージェントが会話全体を要約して `memory/YYYY-MM-DD.md`（当日のローカル日付）に追記する。要約の見出しにはセッションIDを書かせ、日次メモからそのセッションの記録へ辿れるようにする。保存処理が完了すると、セッションを閉じる。

会話が続いている間も、前回の記憶保存（なければセッションを開いた時）から30分以上経ち、かつアイドルが5分続いた時に、同じセッションへ `memory_checkpoint` を渡して途中の記憶保存を実行する。返事の途中には挟まず、その後に会話の実行がなければ行わない。アイドルの期限までに条件がそろわなければ行わず、閉じる時の保存に任せる。途中の保存の実行中に届いた入力は、保存の後に会話として渡す。途中の保存はアイドルの期限を延ばさない。エージェントには、`memory_checkpoint`・`session_end` のどちらでも、前回の `memory_checkpoint` より後の会話だけを書かせる。途中の保存の後に会話の実行がないまま閉じる時は、`session_end` を渡さずに閉じる。`[memory].enabled = false` なら途中の保存も行わない。

Assistの会話は、途中の保存もセッション記憶保存も行わずに閉じる（[home-assistant.md](./home-assistant.md#セッション)）。

### 再起動をまたぐ会話

Discordの会話は、Lunaを再起動しても同じセッションとして続ける。止める時は、待機中でも実行中でもすぐに中断して閉じ、記憶は保存しない。起動したら、開いていた会話をすべて記録から開き直し（[agent.md](./agent.md#記録からの再開)）、再開したことを `conversation_resumed` 入力で伝えて動かす。何が途中だったかを仕組みでは見分けず、続きをするか、何もせずに終わるかはエージェントが決める。

- `conversation_resumed` の本文は `luna.conversation.resumed.v1` の `LunaEvent` で、`data` は `{ stoppedAt }` とする。
- 停止している間の投稿は届かず、止める直前に届いた入力（別のセッションからのメッセージや trigger を含む）も、モデルが読む前なら失われる。止めたバックグラウンド実行の `background_exit` と `subagent_result` も届かない。エージェントには、最後に見たメッセージより後の投稿を `read_message_history` で、作業エージェントの報告を `worker_board` と `session_show` で確かめ、途中だった作業は済んだことを調べてから続けるよう伝える。
- システムプロンプトは、開き直す時点の開発者指示・`LUNA.md`・`MEMORY.md` で作り直す。`/luna model` の設定と、編集やリアクションを受け付けるメッセージは引き継ぐ。
- 記録が見つからない・読めない場合は、warnログ `conversation.session_restore_failed` を記録し、新しいセッションに初回コンテキストと `conversation_resumed` を渡す。入力を集めている間に止まり、まだセッションがなかった会話も同じとする。
- 開いていた会話の一覧は、止める時に `LUNA_HOME/state/conversations.json` へ書き、起動した時に読んで消す。強制終了では書かれないため、会話は再開しない。再開した会話がプロセスを落とし続けることもない。ファイルが壊れていたら、エラーログ `conversation.state_invalid` を記録し、再開せずに起動する。
- HTTPとAssistの会話は、応答を待つ接続が切れるため対象にしない。実行の完了を待って閉じる。HTTPの会話は、閉じる前に記憶を保存する。

### 話している人のメモ

エージェントは、人ごとに確かめたことをワークスペースの `users/<DiscordのユーザーID>.md` に書く。Discordの会話では、メモのある人がそのセッションで初めて発言した時に、発言の前に `user_notes` 入力で渡す。エージェントが読みに行くのを待つと、メモがあることに気づかないまま話すことが多いためである。

```ts
type UserNotes = {
	notes: (
		| { userId: string; file: string; content: string }
		| { userId: string; file: string; characters: number } // 長いメモは文字数だけ
	)[];
};
```

- 3000字以内のメモは全文を、それより長いメモはファイルの場所と文字数だけを渡す。長いメモは、エージェントが必要な所を読む。
- 対象は、会話に届いた投稿（`discord_message`）を書いた人とする。初回コンテキストに出てくるだけの人、リアクションをした人、メモのない人の分は渡さない。
- 同じ人の分は、1つのセッションで1度だけ渡す。再起動の後に開き直したセッションでは、改めて渡す。
- 全文を渡したメモがその後に変わったら、記憶ファイルと同じく `memory_changed` で渡す。
- 話す場所によってメモを出し分けることはしない。メモにはDMだけの話も含まれるため、その場で話してよいかはエージェントが判断する。開発者指示では、DMだけと書かれたことや、DMで聞いた私的なことを、ほかの場所で話さないよう伝える。
- 読めなかった時（ない場合を除く）は、エラーログを残し、添えずに続ける。

### 記憶ファイルの変化

会話セッションごとに、最後に見た `LUNA.md`・`MEMORY.md` と、`memory/` 以下のすべての `.md`（日次メモ、トピックなど）、`user_notes` で全文を渡した `users/` のメモの版を覚える。`memory/` のほかのファイル（状態のJSONなど）は見ない。開いた時は、`LUNA.md`・`MEMORY.md` はシステムプロンプトに入れた版、`memory/` はその時の版とする。開いているセッションに入力（新しいバッチの開始か実行中の steer）を渡す時、ファイルが覚えた版から変わっていれば、入力の前に `memory_changed` を添え、今の版を覚え直す。閉じかけのセッションへは押し込まない。

```ts
type MemoryFileChange =
	| { file: MemoryFileName; added: string[]; removed: string[] }
	| { file: MemoryFileName; content: string | null }
	| { file: MemoryFileName; omitted: { added: number; removed: number } };
type MemoryFileName = "LUNA.md" | "MEMORY.md" | `memory/${string}.md` | `users/${string}.md`;
```

- 差分は空行を除いた行の出現回数で比べ、増えた行と消えた行を返す。消えた行があり、増減した行の文字数がファイルの半分を超える書き換えでは全文を渡す。追記だけなら、ファイルが現れた時も増えた行で渡す。消えた時は `content: null` を渡す。渡す本文（全文か増減した行）が1ファイルで8000字を超える時は、本文の代わりに増減した行の数だけを渡す。整理でトピックを移した時などに、開いている会話すべてへ大きな本文を流し込まないため。
- ファイルは更新時刻と大きさが変わった時だけ読み直し、中身はセッションの間で共有する。
- そのセッションのシェル（`exec_command`・`write_stdin`）・`edit`・`write` の呼び出しの引数に含まれる行は、自分で書いた行として本人には渡さない。引数は直近の256KiB分を残す。
- 同時に書いた場合は、`edit` が元の文と一致しないと失敗することで気づけるため、ロックはしない。
- ファイルを読めなかった時（無い場合を除く）はエラーログを残し、添えずに続ける。

最終応答の本文はどこにも送らず、記録にだけ残す。Discordへの発言はすべてツールで行い、返信しないこともエージェントの判断として認める。

## ワークスペース

ワークスペースは `LUNA_HOME/workspace` に配置される。起動のたびに、以下のファイルのうち存在しないものをテンプレート（`templates/`）から生成する（既存ファイルは上書きしない）。

- `LUNA.md`: エージェントの名前・人格・話し方。テンプレートの既定は「ルナ」で、利用者もエージェントもこのファイルを書き換えて変えられる。
- `MEMORY.md`: 長期記憶の起点ファイル。作業エージェントとサブエージェント以外のシステムプロンプトに入る。
- `HEARTBEAT.md`: ハートビート時に確認するチェックリスト。
- `AGENDA.md`: エージェントが続けたいこと・引き受けた約束・気になっていることの一覧。
- `cron.toml`: スケジュール実行の設定。週次の見直し `self-review-weekly` を持つ。

ワークスペースのディレクトリが存在しない初回起動時だけ、次のファイルも生成する。エージェントが整理で移動・改名・アーカイブし得るため、以降の起動では作り直さない。

- `memory/topics/know-how.md`、`users/README.md`
- `.agents/skills/self-review/`: 週次の見直し。直近の会話から `LUNA.md`・`MEMORY.md` の変更案を作り、[再生](./agent.md#再生) で現行と比べてから反映する。
- `.agents/skills/x-status-fetch/`: Xの投稿を取得するskill。

`triggers.toml`（[triggers.md](./triggers.md)）と `sources.toml`（[sources.md](./sources.md)）は任意で、初回には生成しない。同梱のスクリプトはPython 3で実行する。

エージェントは、要らなくなったものを `.trash/<捨てた日のローカル日付 YYYY-MM-DD>/` へ、ワークスペースでの相対パスのまま移して捨てる。起動時と6時間ごとに、日付から14日経った日になった日付フォルダを中身ごと削除する。日付の形でない名前はwarnログ `workspace.trash.unknown_entry` を記録して残す。削除するまでの間はダッシュボードに表示し、必要なら元の場所へ戻せる。

## 設定

### `config.toml`

`LUNA_HOME/config.toml` でシステム全体の動作パラメータを設定する。`[memory]` セクションのみが必須で、他は省略可能である。省略した項目は次の値になる。`[voice]` は [voice.md](./voice.md) にある。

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

- `[models.*]` の `model` は `provider/model` の形（例: `claude-code/claude-opus-5-6`。提供元は [agent.md](./agent.md)）とし、`thinking` は `off`・`minimal`・`low`・`medium`・`high`・`xhigh` のいずれかとする。起動時に、提供元のモデルのカタログにない組み合わせ（モデルが存在しない、またはモデルがその推論強度に対応しない）は不正として起動を中止する。
- `[models.worker]` は作業エージェントの選択肢で、`[models.worker.choices.<名前>]` に `model`・`thinking`・`description`（1〜500文字）を書き、`default` にその中の名前を1つ書く。名前は英小文字か数字で始まり、英小文字・数字・`_`・`-` からなる32文字以内とする。開始するエージェントには名前と `description` だけを見せるので、`description` にはどんな作業に向くかを書く。`[models.worker]` を書く場合、`default` と1つ以上の選択肢、選択肢のすべての項目を必須とし、`default` が選択肢にない設定は不正とする。
- `[models.subagent.explore]` と `[models.subagent.general]` は、サブエージェントの種類（[subagents.md](./subagents.md#種類)）ごとのモデルで、片方だけを書いてもよい。ほかの種類の名前は不正とする。
- `[models.voice]` は、ボイスチャンネルの音声モードの返事（[voice.md](./voice.md)）と、Assistの会話（[home-assistant.md](./home-assistant.md)）に使う。
- `*_ms` のうちタイマーとして使う値（`transcript_retention_ms` 以外）は、Node.jsのタイマー上限である `2147483647` 以下でなければならない。

#### 起動中の変更

起動中も `config.toml` を監視し、変更（作成・削除を含む）から250ms待って読み直す。読み直しでは起動時と同じ検証（TOML、項目、`[models.*]` のカタログとの照合）をファイル全体に行い、すべて通った時だけ設定全体を置き換えて、infoログ `workspace.config_reloaded` を記録する。1つでも通らなければ、またはファイルを読めなければ、どの項目も変えずに直前の設定のまま動き続け、errorログ `workspace.config_reload_failed` を記録する。内容が直前の設定と同じなら何もしない。

置き換えた設定は、項目ごとに次の時点から効く。

| 項目                                            | 効く時点                                                                                                                                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `[models.*]`、`agent.request_timeout_ms`        | 次に開くセッション（ボイスチャンネルの表の返事は次に開く返事）から。開いているセッションは閉じるまで前の設定で動き、前の作業エージェントの選択肢を使える。サブエージェントは、親をいつ開いたかによらず次に始めるものから |
| `[discord]`                                     | 次の受信・判定・待機から。動いている待機（debounce、入力中の待機、アイドル）は、始めた時の長さのまま終わる                                                                                                               |
| `memory.enabled`                                | 会話の記憶保存は次の判定から。日次整理はその時点で予約・停止する                                                                                                                                                         |
| `memory.maintenance_cron`                       | その時点で日次整理を予約し直す                                                                                                                                                                                           |
| `heartbeat.enabled`                             | その時点で開始・停止する。開始した時は、そこから間隔を決めて次回を予約する                                                                                                                                               |
| `heartbeat.min_interval_ms` / `max_interval_ms` | 次に予約する間隔から                                                                                                                                                                                                     |
| `agent.transcript_cleanup_enabled`              | その時点で開始・停止する。開始した時は、起動時と同じくすぐ1回掃除する                                                                                                                                                    |
| `agent.transcript_cleanup_interval_ms`          | その時点で、そこからの間隔で次回を予約し直す（掃除の最中なら、終わった後の予約から）                                                                                                                                     |
| `agent.transcript_retention_ms`                 | 次の掃除から                                                                                                                                                                                                             |
| `[voice]`                                       | 再起動まで起動時の設定のまま動く。変わっていればwarnログ `workspace.config_restart_required` を記録する                                                                                                                  |

`/luna channel add` / `remove`（[discord.md](./discord.md)）も同じ検証を通してから書き込み、書き込んだ設定をすぐ適用する。その時点のファイルが検証を通らなければ、書き込まずにコマンドを失敗とする。

### 環境変数

| 変数名                 | 必須   | デフォルト値 | 説明                                                                                                                    |
| ---------------------- | ------ | ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `DISCORD_BOT_TOKEN`    | はい   | なし         | Discord Botトークン。                                                                                                   |
| `LUNA_HOME`            | いいえ | `~/.luna`    | データ保存ディレクトリの絶対パス。                                                                                      |
| `LOG_LEVEL`            | いいえ | `info`       | ログレベル（`trace` / `debug` / `info` / `warn` / `error`）。                                                           |
| `LUNA_HTTP_HOST`       | いいえ | `127.0.0.1`  | HTTP APIの待ち受けアドレス。`127.0.0.1`または`0.0.0.0`。Docker Composeでは後者をコンテナ内で指定。                      |
| `LUNA_HTTP_PORT`       | いいえ | `3000`       | HTTP APIの待ち受けポート（1〜65535）。Docker Composeではホスト側公開ポート。                                            |
| `LUNA_DASHBOARD_HOST`  | いいえ | `127.0.0.1`  | ダッシュボードの待ち受けアドレス。`127.0.0.1`または`0.0.0.0`。                                                          |
| `LUNA_DASHBOARD_PORT`  | いいえ | `3001`       | ダッシュボードの待ち受けポート（1〜65535）。Docker Composeではホスト側公開ポート。                                      |
| `TZ`                   | いいえ | システム依存 | スケジュール等に用いるタイムゾーン。                                                                                    |
| `HOME_ASSISTANT_URL`   | いいえ | なし         | Home AssistantのURL（例 `http://homeassistant.local:8123`）。`http` か `https`。`HOME_ASSISTANT_TOKEN` と組で指定する。 |
| `HOME_ASSISTANT_TOKEN` | いいえ | なし         | Home Assistantの長期アクセストークン。`HOME_ASSISTANT_URL` と組で指定する。                                             |
| `OPENAI_API_KEY`       | いいえ | なし         | OpenAI APIの鍵。`[voice].interrupt_model` が `openai/*` のとき必須。                                                    |
| `TYPESAFE_API_KEY`     | いいえ | なし         | TypeSafeのAPIの鍵。`[voice].interrupt_model` が `typesafe/*` のとき必須。                                               |

`DISCORD_BOT_TOKEN`・`OPENAI_API_KEY`・`TYPESAFE_API_KEY` は、シェルツール、スケジュールの `check`、外部の source の子プロセスには渡さない。`HOME_ASSISTANT_TOKEN` は渡す。

## 記録の保持

エージェントのセッションは `LUNA_HOME/sessions/<YYYY-MM-DD>/<セッションID>.jsonl` に記録する。1行目はセッションの種類・ラベル・モデル、2行目はシステムプロンプトとし、以後はメッセージ（入力、モデルの応答、ツールの結果）・モデルの変更・圧縮の位置と要約を1行ずつ追記する。日付は開いた日のローカル日付とする。Discordの会話は再起動の後に、作業エージェントは停止後に続ける時に、記録から開き直して（[agent.md](./agent.md) の「記録からの再開」）同じファイルに追記を続ける。イベント実行とサブエージェントのセッションは復元しない。

記録の中の画像は `LUNA_HOME/sessions/blobs/<ハッシュの先頭2文字>/<ハッシュ>.<拡張子>` に1枚ずつ保存し、記録には画像の代わりに参照 `{ "type": "image_ref", "sha256": "<ハッシュ>", "mimeType": "<保存した形式>" }` を書く。ハッシュは変換前の画像のSHA-256とし、同じ画像は1つだけ保存する。PNGは品質80の非可逆WebPに変換する。WebPの方が大きい場合と、変換に失敗した場合（warnログ `agent.pi.transcript_image_encode_failed`）はPNGのまま保存する。JPEG・WebP・GIFは変換しない。それ以外の形式の画像は記録に直接書く。変換するのは記録に残す画像だけで、エージェントが見る画像と元のファイルは変えない。画像を保存できなければ、記録の書き込みの失敗と同じ扱いとする。

起動時および `transcript_cleanup_interval_ms` ごとに、最終更新から `transcript_retention_ms`（デフォルト7日）を過ぎた記録と、空になった日付のディレクトリを削除する。続けて、最後に使ってから同じ期間を過ぎ、残っている記録のどれからも参照されていない画像を削除する。削除に失敗した記録と画像は次回のクリーンアップで再試行する。`transcript_cleanup_enabled = false` のときは記録も画像も削除せず、無期限に残す。

## エラーハンドリングとシャットダウン

| 事象                         | システムの挙動                                                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 実行の失敗                   | ログを記録し、セッションを閉じて会話セッションを終える。未開始のキューは新しいセッションで処理する。                                                                                    |
| 実行の一時的な失敗           | [agent.md](./agent.md) のとおり同じセッションで再実行する。上限を超えたら「実行の失敗」と同じ扱い。会話（記憶保存を含む）・イベント実行・作業エージェント・サブエージェントに適用する。 |
| ツールの失敗                 | 失敗の内容をツールの結果としてエージェントへ返し、同じ実行の中で立て直させる。                                                                                                          |
| 認証の失敗                   | その実行を再試行せずに失敗とし、ダッシュボードに再ログインが必要であることを示す。                                                                                                      |
| セッション記憶保存の失敗     | エラーログを記録してセッションを閉じる。リトライは行わない。                                                                                                                            |
| 日次整理の失敗               | エラーログを記録してセッションを閉じる。次回cron時刻まで待機。                                                                                                                          |
| スケジュールのcheck失敗      | エラーログを記録し、エージェントを起動しない。次回の発火時刻まで待機。                                                                                                                  |
| trigger の届け先へ渡せない   | warnログを記録し、発火しなかったものとして扱う（[triggers.md](./triggers.md)）。                                                                                                        |
| 外部の source の失敗         | エラーログを記録し、間隔を延ばしながら実行し直す。5回続いたら trigger のきっかけとして知らせる（[sources.md](./sources.md#失敗)）。                                                     |
| サブエージェントの実行の失敗 | 失敗の内容と最後の発言を `subagent_result` で親へ渡す。親の実行は止めない（[subagents.md](./subagents.md)）。                                                                           |
| 作業エージェントの実行の失敗 | 停止し、メッセージの送り主へ知らせる（[sessions.md](./sessions.md)）。                                                                                                                  |

SIGINTまたはSIGTERMを受信すると、外部の source を止めて、それまでに知らされた出来事を届けてから、新規メッセージとHTTPイベントの受付および定期タスクの開始を停止し、受信済みのHTTPイベントと、イベント実行・HTTPとAssistの会話の実行がすべて自然完了するのを待機してから安全に終了する。実行中のスケジュールのcheckも完了を待ち、エージェントを起動する結果であればその実行の完了まで待つ。Discordの会話と作業エージェントの実行は中断し、次回の起動時に再開する。バックグラウンド実行は終了を待たずに止め、`background_exit` と `subagent_result` は渡さない。ボイスチャンネルには受付の停止と同時に出る。

## ログと監視

ログはすべて標準出力にJSON Lines形式で出力される。`LOG_LEVEL=debug` または `trace` ではメッセージ本文やプロンプト、ツール引数が出力される。Botトークン等の既知の機密情報はマスクされるが、自由文に含まれる認証情報等の完全な除去は保証されない。外部監視は、プロセスの死活監視および終了コードによって行う。
