# セッション間メッセージと作業エージェント

別々のセッションで動くエージェントが、互いにメッセージを送り合う仕組みを定める。送り先はDiscordの会話、Assistの端末の会話、作業エージェントのいずれかである。**作業エージェント**は、数分以上かかる調査・制作・多数のツール呼び出しを伴う作業を、会話を止めずに進めるための独立したセッションで、`session_start` で始める。今のセッションですぐ使う短い調べ物などには、サブエージェント（[subagents.md](./subagents.md)）を使う。

セッションどうしは対等で、依頼する側とされる側の関係を仕組みとしては持たない。誰に何を伝えるか、返事をするかは、メッセージの本文をもとにエージェントが決める。

## ツール

次のツールを、会話・イベント実行・作業エージェントに渡す。Assistの会話には `session_message` と `session_start` だけを渡す。

| ツール            | 入力                                                                                                                     | 結果                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `session_message` | `{ to: SessionAddress, text: string(1〜20000文字) }`                                                                     | `{ accepted: true }`                                                         |
| `session_start`   | `{ title: string(1〜120文字), instructions: string(1〜20000文字), worker?: string }`                                     | `{ address: SessionAddress, worker }`                                        |
| `session_stop`    | `{ workerId: string, reason?: string(1〜2000文字) }`                                                                     | `{ workerId, running: false }`                                               |
| `session_list`    | `{ query?: string(1〜200文字), running?: boolean, since?: string, until?: string, limit?: number(1〜50、デフォルト20) }` | `{ workers: WorkerSummary[] }`                                               |
| `session_show`    | `{ workerId: string }`                                                                                                   | `{ worker: WorkerSummary, instructions: string, messages: WorkerMessage[] }` |

```ts
type SessionAddress =
	| { kind: "channel"; channelId: string } // Guildのチャンネルとスレッド
	| { kind: "dm_user"; userId: string }
	| { kind: "assist_device"; deviceId: string } // Assistの端末の会話（home-assistant.md）
	| { kind: "worker"; workerId: string };
```

- 文字列は前後の空白を除いた長さで検証する。制約を満たさない入力はツールの失敗とする。
- ファイルを渡すときは、絶対パスを本文に書く。
- `session_start`・`session_stop`・`session_list`・`session_show` は作業エージェントだけを対象とし、会話セッションは扱わない。

## メッセージの届き方

`session_message` は、相手が受け付けた時点で成功を返し、相手が読むのも返事も待たない。返事があれば、後から新しい入力として届く。

| 送り先の状態                   | 届き方                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| 実行中                         | 割り込み入力として同じ実行に入る                                                                                  |
| 開いていて、実行していない会話 | Discordの投稿と同じ集約（[discord.md](./discord.md)）を経て、同じセッションで実行する。Assistの会話では集約しない |
| セッションのない会話           | 新しいセッションを開き、初回コンテキストとメッセージを渡す。常設でないチャンネルでは一時セッションを開始する      |
| 停止中の作業エージェント       | 前回のセッションを記録から開き直して続ける                                                                        |

受け取る側には、`session_message` 入力として次の `LunaEvent` を渡す。`type` は `luna.session.message.v1`、`source` は `luna/session`、`subject` は送り主を表す文字列（会話セッションのキー、イベント種別、`worker:<workerId>` のいずれか）とする。

```ts
type SessionMessageData = {
	from: SessionAddress | { kind: "no_reply"; origin: string };
	workerTitle: string | null; // 送り主が作業エージェントならそのタイトル
	text: string;
};
```

- `from` が宛先のときは、それを `to` に指定すれば返事を送れる。
- `from.kind` が `no_reply` の送り主には返事を送れない。ハートビートなどのイベント実行、HTTPの会話、端末の分からないAssistの会話が該当し、`origin` にはイベント種別か会話セッションのキーを入れる。これらが作業を頼むときは、結果の届け先を本文に書く。
- 受け取る側は、それまでの経緯を知らないことがある。開発者指示では、本文だけで用件が分かるように書くことと、返事を求められていなければ返さなくてよいことを伝える。
- メッセージの本文はDiscordへ自動で投稿しない。投稿するかどうかも含め、受け取ったエージェントが扱いを決める。

次の場合、`session_message` はツールの失敗とする。

- 送り先が、送り主自身である。
- Discordのチャンネルが見つからない、またはBotが投稿できない。
- `discord.allow_dm = false` のときに `dm_user` を指定した。
- `assist_device` の端末がHAに見つからない、またはHAの接続を設定していない。
- 作業エージェントが存在しない。
- `session_stop` で止めた実行からの呼び出しである。
- シャットダウンが始まり、受付を停止している。

## 作業エージェント

### 開始

`session_start` は作業エージェントを作り、最初の実行の開始を待たずに宛先を返す。

- `worker` は `[models.worker]`（[SPEC.md](./SPEC.md) の設定）の選択肢の名前で、省略すると `default` になる。選択肢にない名前はツールの失敗とする。`session_start` の説明には、選択肢ごとの名前と `description`、どれが既定かを並べる。
- 選んだモデルと推論強度は作業エージェントごとに保存し、以後の実行はすべてそれを使う。後から設定を変えても、開始済みの作業エージェントのモデルは変わらない。
- 同時に動かせる数と、作業エージェントが別の作業エージェントを開始する深さに上限は設けない。
- 作業エージェントは `LUNA.md` と `MEMORY.md` を事前に読み込まない。Discordへは直接投稿できず、投稿が要る時は `session_message` でその会話に任せる。

### 動作中と停止中

作業エージェントは「動作中」と「停止中」のどちらかである。作業の成否や完了は状態として持たない。停止中の作業エージェントには、いつでも続きを頼める。

```text
          session_start / メッセージの到着
停止中 ──────────────────────────────────► 動作中
  ▲                                           │
  └───────────────────────────────────────────┘
     続ける理由がなくなった / 実行の失敗 / session_stop
```

1回の実行が終わるたびに、上から順に判断する。

1. まだ渡していないメッセージがあれば、同じセッションで渡して続ける。
2. バックグラウンド実行（[tools.md](./tools.md)）が残っていれば、動作中のまま待つ。その完了通知かメッセージが届いたら、同じセッションで続ける。
3. どちらもなければ停止する。

停止するとエージェントのセッションを閉じる。閉じ終えるまで、その作業エージェントの次の実行は始めない。

### 停止の通知

実行の一時的な失敗は [agent.md](./agent.md) のとおり再実行し、それ以外の失敗では停止する。

作業エージェントが何も伝えずに停止すると、メッセージを送った側は結果を待ち続けることになる。失敗した作業エージェントは、自分でそれを伝えることもできない。そのため、停止した時にLunaが `session_stopped` 入力で知らせる。届け先は、動作中になってから停止するまでに受け取ったメッセージの送り主とする。`session_start` で開始したセッションも、送り主に含める。

| 停止した理由（`reason`） | 内容                                   | 知らせない相手       |
| ------------------------ | -------------------------------------- | -------------------- |
| `finished`               | 続ける理由がなくなった                 | 報告を終えている相手 |
| `run_failed`             | 実行が失敗した                         | なし                 |
| `interrupted`            | 中断が続いた（「永続化と再起動」の節） | なし                 |
| `stopped`                | `session_stop` で止められた            | 止めたセッション     |

「報告を終えている相手」とは、その相手へ最後に `session_message` を送った後、`session_message` 以外のツールを呼ばず、新しい入力も受け取らずに停止した場合の相手を指す。送った後に作業を続けていれば、途中経過を送っただけかもしれないため知らせる。開発者指示では、報告を作業の最後に送るよう伝える。

`session_stopped` は `type` が `luna.session.stopped.v1` の `LunaEvent` で、`source` は `luna/session`、`subject` は `worker:<workerId>` とする。

```ts
type SessionStoppedData = {
	worker: SessionAddress;
	workerTitle: string;
	reason: "finished" | "run_failed" | "interrupted" | "stopped";
	detail: string | null; // 失敗の内容か、session_stop の理由
	lastText: string | null; // 動作中になってからの、エージェントの最後の発言。先頭20000文字まで
	messages: string[]; // この相手から受け取っていたメッセージの本文。開始時の依頼を含む
};
```

- 同じ相手には1件にまとめ、メッセージと同じ届き方で渡す。
- 宛先を持たない送り主には届けない。停止の理由と最後の発言は、一覧の `lastStop` に残る。
- `session_stopped` はメッセージに数えない。受け取った作業エージェントが停止しても、それを理由に別の `session_stopped` は届けないため、通知は連鎖しない。

### 停止の指示

`session_stop` は、実行を中断してバックグラウンド実行を止める。実行済みの外部作用は取り消さない。停止中の作業エージェントと、呼び出した作業エージェント自身への `session_stop` はツールの失敗とする。

止めるのは指定した作業エージェントだけで、それが開始した作業エージェントは動き続ける。止めた作業エージェントもメッセージが届けば再開するため、再開した時の最初の入力で、止められたことと理由を伝える。止めた時にまだ渡していなかったメッセージは、再開した時に渡す。

### 作業エージェントへの入力

| `kind`              | 本文                         | 渡す場面                                                                                |
| ------------------- | ---------------------------- | --------------------------------------------------------------------------------------- |
| `worker_assignment` | `WorkerAssignment`           | 新しいセッションで始める時                                                              |
| `worker_resume`     | `WorkerResume`               | 止められた、または中断した作業エージェントを、記録から開き直して再開する時              |
| `session_message`   | メッセージごとの `LunaEvent` | メッセージが届いた時。複数あれば届いた順に並べる                                        |
| `session_stopped`   | `LunaEvent`                  | メッセージを送った作業エージェントが停止した時                                          |
| `trigger`           | `LunaEvent`                  | この作業エージェントを届け先にした trigger が発火した時（[triggers.md](./triggers.md)） |
| `worker_board`      | `WorkerBoardEntry[]`         | 停止中から動作中になった時                                                              |

```ts
type WorkerAssignment = {
	workerId: string;
	title: string;
	instructions: string;
	from: SessionAddress | { kind: "no_reply"; origin: string }; // 開始したセッション
	createdAt: string;
	resume: WorkerResume | null; // 止められた、または中断した後に、記録を開き直せなかった時
	messages: WorkerMessage[]; // これまでの全メッセージ
};
type WorkerResume =
	| { cause: "interrupted" } // 再起動やシャットダウンによる中断
	| { cause: "stopped"; by: string; reason: string | null }; // session_stop
type WorkerMessage = {
	id: string;
	from: string; // 送り主を表す文字列
	to: string; // 宛先を表す文字列
	text: string;
	sentAt: string;
};
```

停止中の作業エージェントを続ける時は、前回のセッションを記録から開き直す（[agent.md](./agent.md) の「記録からの再開」）。記録が見つからない・読めない場合は、warnログ `worker.session_restore_failed` を記録し、新しいセッションに `worker_assignment` を渡す。

## 一覧

作業エージェントは、どこで開始したものも、すべての会話・イベント実行・作業エージェントから見える。DMで開始したものも同じで、その内容をほかの場所で話してよいかはエージェントが判断する。

`worker_board` には、動作中のものと更新から24時間以内のものを、更新が新しいものから最大20件選び、開始が新しい順に載せる。受け取る作業エージェント自身は除く。それより前のものは `session_list` で探す。

- 会話では、セッションを開いた時と記録から開き直した時に、空でも最新の一覧を渡す。その後はイベントをまとめて渡す時とバックグラウンド実行の完了通知で続ける時に一覧を取得し、前回渡した一覧と異なる場合だけ、差分ではなく一覧全体を渡す。最後の1件が外れたら `[]` を渡す。一覧の変化だけで会話は始めない。圧縮などで一覧が見えない時は `session_list` で確かめる。
- イベント実行では各実行の開始時に、作業エージェントには停止中から動作中になった時に渡す。

```ts
type WorkerBoardEntry = {
	workerId: string;
	title: string;
	running: boolean;
	stopReason: "finished" | "run_failed" | "interrupted" | "stopped" | null; // 動作中なら null
};
```

報告やメッセージの本文は載せず、必要な時に `session_show` で読む。一覧は作業と関係のない会話にも渡り、本文を載せると入力の多くを占めるためである。報告やメッセージの送受信だけでは一覧は変わらず、渡し直さない。

`session_list` と `session_show` は次の形で返す。

```ts
type WorkerSummary = {
	workerId: string;
	title: string;
	worker: string; // 選んだ選択肢の名前
	running: boolean;
	origin: string; // 開始したセッションを表す文字列
	createdAt: string;
	updatedAt: string;
	lastMessage: (WorkerMessage & { truncated: boolean }) | null; // 送受信を問わず最後のもの
	// 最後に停止した時の理由と発言。一度も停止していなければ null
	lastStop: {
		reason: "finished" | "run_failed" | "interrupted" | "stopped";
		detail: string | null;
		lastText: string | null;
		truncated: boolean;
		at: string;
	} | null;
	undeliveredMessages: number; // 作業エージェントへまだ渡していない件数
};
```

- `lastMessage` の本文と `lastStop` の発言は、それぞれ先頭1000文字までとし、切り詰めたら `truncated` を真にする。`session_show` では切り詰めない。
- `session_list` は、更新が新しい順に返す。`query` はタイトル・依頼・メッセージの本文のいずれかに大文字小文字を区別せず含まれるもの、`running` は動作中かどうか、`since`・`until` は開始日時がその範囲（ISO 8601、両端を含む）のものに絞る。
- `session_show` の `messages` は、作業エージェントが受け取ったものと送ったものを古い順に並べる。

開発者指示では、既にあるものを変える前にこの一覧を見て、同じ場所を触っていそうな動作中の作業エージェントへ、何をどう変えるかを送るよう伝える。同じファイルを同時に編集することを仕組みとしては防がないため、互いの変更を消し合わないようにする。

## 永続化と再起動

作業エージェントは `LUNA_HOME/workers/<workerId>.json` に1件1ファイルで保存し、一時ファイルからの置き換えで更新する。読み込めないファイルやスキーマに合わないファイルは、エラーログを記録して読み飛ばす。

- 依頼、選んだモデル、開始したセッション、動作中かどうか、最後に停止した時の理由と発言、全メッセージとその配送時刻、最後のエージェントのセッションIDを保存する。
- 起動時に動作中だったものは、自動で再開する。前回のセッションを開き直せれば `worker_resume` と未配送のメッセージを渡し、開き直せなければ `worker_assignment` を渡す。どちらの場合も、外部作用をやり直す前に状況を確認させる。
- 中断が5回続いたものは再開せずに停止し、`reason: "interrupted"` の `session_stopped` を届ける。実行が最後まで終わると、回数を0に戻す。
- シャットダウンの時は、動作中の印を残したまま実行を中断し、`wait` を打ち切る。中断した実行の終了、セッションを閉じること、保存の完了を待ってから終了する。
- 作業エージェントへ割り込みで渡したメッセージは、その実行が最後まで終わった時点で配送済みとする。モデルが読む前に実行が止まることがあるためで、止まった場合は次の実行で渡し直す。
- 会話へのメッセージと `session_stopped` は、届け直しのためには保存しない。会話が受け付けた後にLunaが止まると、読まれないことがある。

## 内部設計

```text
session_message（会話・イベント実行・作業エージェント）
      ▼
SessionMessenger
  ├ channel / dm_user ─► ConversationAddressPort ─► ConversationCoordinator.accept
  └ worker ─► WorkerService.receive ─┬ 動作中: steer
                                     └ 停止中: open / restore して run

WorkerService ──停止──► WorkerStopNotifierPort ─► SessionMessenger（session_stopped）
```

- `SessionMessenger` は宛先の種類で配送先を選び、送り主（`ToolOrigin`）から `from` を組み立てる。送り主はエージェントの入力から受け取らない。
- `ConversationAddressPort` は、宛先を会話セッションへ解決する。実装は `discord` が持ち、チャンネルの取得と投稿できるかの確認、`allow_dm` の確認を行う。
- `WorkerService` は作業エージェントをメモリ上の `Map` で保持し、更新のたびに1件ごとに直列化した書き込みで `WorkerStorePort` へ保存する。
- 作業セッションは `OpenAgentSession` で開き、前回のセッションIDがあれば `RestoreAgentSession` で記録から戻す。最初の入力を渡す時にセッションIDを保存する。入力を一度も渡していないセッションを、次の実行で開き直さないためである。
- 止めた実行からの呼び出しは、ツールに束ねた `ownerId` が今の実行のセッションのものと一致しないことで見分ける。`ownerId` はセッションを開くたびに新しくなる。
- 報告を終えている相手は、`WorkerService` が集合として持つ。`session_message` を送ると相手を加え、ほかのツールの呼び出しか新しい入力があれば空にする。汎用ツールの呼び出しも数えるため、呼び出しの開始は `AgentSession` から受け取る。再起動後の再開は新しい入力で始まるので、この集合は保存しない。
- `worker_board` は、`ConversationWorkerBoardPort`・`EventWorkerBoardPort` を介して `WorkerService.recent` から取得する。`conversation`・`event` モジュールを `worker` モジュールに依存させないためである。
- 停止とシャットダウンでは、作業セッションの `ownerId` で `ToolSet.release` を呼んで `wait` を打ち切り、セッションを `abort` してバックグラウンド実行を止める。
