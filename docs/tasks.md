# バックグラウンドタスク

会話やイベント実行（依頼元）が、数分以上かかる調査・制作・多数のツール呼び出しを伴う作業を作業エージェントへ委任する仕組みを定める。依頼元は `task_create` で委任して完了を待たずに実行を終え、結果は通知で受け取る。終わったタスクにも `task_message` で続きを頼め、作業エージェントは前回の会話を引き継いで続ける。作業エージェントは `LUNA.md` と `MEMORY.md` を事前に読み込まない別のセッションで作業し、Discordへは投稿しない。依頼元への伝達はすべて `task_report` と通知を介する。

## 依頼元が使うツール

| ツール         | 入力                                                                                                                         | 結果                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `task_create`  | `{ title: string(1〜120文字), instructions: string(1〜20000文字), worker?: string }`                                         | `{ task_id, worker, status: "queued" }`                                                       |
| `task_message` | `{ task_id: string, text: string(1〜8000文字) }`                                                                             | `{ task_id, status }`                                                                         |
| `task_cancel`  | `{ task_id: string, reason?: string(1〜2000文字) }`                                                                          | `{ task_id, status: "cancelled" }`                                                            |
| `task_list`    | `{ query?: string(1〜200文字), status?: TaskStatus[], since?: string, until?: string, limit?: number(1〜50、デフォルト20) }` | `{ tasks: TaskSummary[] }`                                                                    |
| `task_show`    | `{ task_id: string }`                                                                                                        | `{ task: TaskSummary, instructions, reports: TaskReportJson[], messages: TaskMessageJson[] }` |

- 文字列は前後の空白を除いた長さで検証する。制約を満たさない入力はツールの失敗となる。
- `task_create` の `worker` は `[models.worker]`（[SPEC.md](./SPEC.md) の設定）の選択肢の名前で、省略すると `default` になる。選択肢にない名前はツールの失敗とする。`task_create` の説明には、選択肢ごとの名前と `description`、どれが既定かを並べる。選んだモデルと推論強度はタスクに保存し、そのタスクの実行（再起動後と続きの依頼での再開を含む）はすべてそれを使う。後から設定を変えても、作成済みのタスクのモデルは変わらない。
- `task_message` は依頼元から見えるすべてのタスクに使える。終了したタスク（`completed`・`failed`・`cancelled`）に送ると、タスクを再開して `queued` に戻す。送った依頼元が、以後の報告の届け先になる。
- `task_cancel` は依頼元から見える未終了のタスクだけに使える。
- `task_list` は依頼元から見えるタスクを、終了から経った時間に関係なく、更新が新しい順に返す。`query` はタイトル・指示・報告の要約のいずれかに大文字小文字を区別せず含まれるもの、`status` はいずれかの状態のもの、`since`・`until` は作成日時がその範囲（ISO 8601、両端を含む）のものに絞る。
- `task_show` は依頼元から見えるタスクの指示・すべての報告・すべてのメッセージを返す。
- 見えないタスクや存在しないタスクを指定した場合、および使えない状態のタスクを指定した場合はツールの失敗とする。
- 作業エージェントはこれらのツールを使えない。

## 作業エージェントの入力とツール

作業エージェントのツールは、[tools.md](./tools.md) の表で「作業エージェント」が◯のものとする。入力は次の種類のメッセージで渡す。

```ts
type TaskAssignment = {
	// kind: "task_assignment"
	id: string;
	title: string;
	instructions: string;
	origin: string; // 作成した依頼元の会話セッションキーまたはイベント種別
	created_at: string;
	attempt: number; // 1から始まる実行回数
	previous_reports: TaskReportJson[];
	messages: TaskMessageJson[]; // これまでの全メッセージ
};
type TaskMessages = { task_id: string; messages: TaskMessageJson[] }; // kind: "task_message"
type TaskResume = { task_id: string }; // kind: "task_resume"
type TaskCheck = { task_id: string }; // kind: "task_check"

type TaskReportJson = {
	seq: number;
	kind: TaskReportKind;
	summary: string;
	artifacts: string[];
	reported_at: string;
};
type TaskMessageJson = { id: string; text: string; received_at: string };
```

`task_report` の入力は `{ kind, summary: string(1〜4000文字), artifacts?: 絶対パスの配列 }` とし、`kind` は次のとおり。

| `kind`      | 状態への影響    | 依頼元への通知                 |
| ----------- | --------------- | ------------------------------ |
| `progress`  | 変化なし        | しない（タスク一覧にのみ反映） |
| `milestone` | 変化なし        | する                           |
| `question`  | `waiting_input` | する                           |
| `result`    | `completed`     | する                           |
| `failure`   | `failed`        | する                           |

`task_report` は、そのタスクの今の実行のセッションからだけ受け付ける。取消・シャットダウンで止めた実行や、すでに終わった実行からの報告はツールの失敗とする。止めた実行の報告が、続きの実行の状態や結果を上書きしないため。

## 状態遷移と実行

```text
queued ──(実行を始める)──► running ──result──► completed ─┐
  ▲                          │  └─failure / 実行失敗──► failed ─┼─(message受信)─► queued
  │                          │question                          │
  │                          ▼                                  │
  └──(message受信)──── waiting_input                            │
任意の未終了状態 ──task.cancel──► cancelled ────────────────────┘
```

- `queued` のタスクはすぐに実行を始める。同時に実行するタスクの数に上限は設けない。
- 実行の始め方は次の順に決める。
  1. `question` で待機したセッションを同じプロセス内で保持していれば、そのセッションで続ける（入力は `task_message`）。
  2. タスクに前回の作業のセッションIDがあれば、そのセッションを記録から戻して続ける（[agent.md](./agent.md) の「記録からの再開」）。未配送のメッセージがあれば入力は `task_message`、なければ（再起動やシャットダウンで中断した実行の再開）`task_resume` とする。
  3. どちらでもなければ、新しいセッションで `task_assignment` を渡す。前回のセッションIDがあるのに記録が見つからない・読めない場合もこれによる。このときはwarnログ `task.session_restore_failed` を記録する。
- `queued` から実行を始めるたびに `attempts` を1増やす。`attempts` が5を超えた場合は実行せず失敗とする。終了したタスクを `task_message` で再開した時は `attempts` を0に戻す。
- 実行が終わった時点で未配送のメッセージがあれば、終了報告の後でも、同じセッションで `task_message` を渡して続行する（状態は `running` に戻る）。
- 終了報告（`result`・`failure`・`question`）がないまま実行が終わり、バックグラウンド実行が残っている場合は、`running` のまま待つ。`background_exit` かメッセージが届いたら、同じセッションで実行を続ける。
- 終了報告がなく、バックグラウンド実行も残っていない場合は、一度だけ `task_check` を渡す。再び終了報告がなければ失敗とする。
- `question` で待機したセッションは同じプロセス内で保持し、メッセージ受信時に同じセッションで `task_message` を渡して再開する。そのセッションのバックグラウンド実行は動き続け、待機中に終わったものの `background_exit` は再開した実行の入力の前に入る。
- 実行の一時的な失敗は [agent.md](./agent.md) のとおり再実行する。それ以外の実行の失敗・中断は、タスクの失敗とする。
- 実行中のタスクへのメッセージは、割り込み入力として同じ実行へ渡す。モデルが読む前に実行を止めることがあるため、割り込みで渡したメッセージはその実行が最後まで終わった時点で配送済みとし、止めた実行のものは未配送のまま次の実行で渡し直す。
- `task_cancel` は実行を中断してバックグラウンド実行を止め、以後の実行を開始しない。実行済みの外部作用は取り消さない。取り消したタスクも、`task_message` で続きを頼めば同じ会話から再開する。
- 終了したタスクのセッションは閉じる（残っているバックグラウンド実行も止まる）。前回のセッションを閉じ終えるまで、そのタスクの次の実行は始めない。

## 公開範囲とタスク一覧

- 公開範囲はタスクを作成した依頼元で決める。Discordのギルドチャンネルまたはギルドスレッドの会話から作成したタスクは、すべての会話から見える。DM・HTTP会話・イベント実行から作成したタスクは非公開とし、作成した会話とイベント実行からだけ見える。イベント実行からはすべてのタスクが見える。
- 会話とイベントの各実行の開始時に渡す `task_board` には、見えるタスクのうち未終了のもの、および終了から24時間以内のものを、更新が新しい順に最大20件含める。それより前のタスクは `task_list` で探す。

```ts
type TaskStatus = "queued" | "running" | "waiting_input" | "completed" | "failed" | "cancelled";
type TaskSummary = {
	id: string;
	title: string;
	worker: string; // 選んだ作業エージェントの名前
	status: TaskStatus;
	origin: string; // 作成した依頼元
	reply_to: string; // 報告の届け先
	created_at: string;
	updated_at: string;
	latest_report: { kind: TaskReportKind; summary: string; reported_at: string } | null;
	undelivered_messages: number;
};
```

## 依頼元への通知

通知する報告は `luna.task.reported.v1` イベント（`source: "luna/task"`、`subject` はタスクID、`data` は `{ task: TaskSummary, instructions: string, report: TaskReportJson }`）として、報告の届け先へ届ける。届け先は、最後に `task_message` を送った依頼元とし、一度も送られていなければ作成した依頼元とする。`instructions` は依頼時の指示で、結果を受け取る実行が新しいセッションでも、結果をどう扱うかが分かるようにする。

- 届け先が会話の場合は、その会話セッションへ通常の受付イベントとして渡す。セッションが終了していれば新しいセッションで受け付ける。
- 届け先がイベント実行の場合は、新しいワンショット実行として渡す。実行を始めた時点で配送済みとし、その実行が失敗しても再配送しない。シャットダウン時はこの実行の完了を待つ。
- シャットダウン開始後の通知と、受付停止中の会話へ渡せなかった通知は未配送として残し、次回起動時に配送し直す。会話へ受け付けた後にプロセスが終了した場合の再配送は行わない。
- ランタイム起因の失敗（試行回数超過、最終報告なし、実行の失敗など）は、`failure` の報告として記録し通知する。

## 永続化と再起動

- タスクは `LUNA_HOME/tasks/<task_id>.json` に1件1ファイルで保存し、一時ファイルからの置き換えで更新する。読み込めないファイルやスキーマに合わないファイル（`version: 3` でないファイルを含む）はエラーログを記録して読み飛ばす。
- タスクには、報告の届け先と、最後に作業したセッションのIDを保存する。
- 起動時に `running` だったタスクは `queued` に戻して再開する（`attempts` は再開時に増える）。前回のセッションを記録から戻せた場合は、`task_resume` で中断されたことを伝える。戻せなかった場合は、`task_assignment` の `attempt` と `previous_reports` で伝える。どちらの場合も、外部作用のやり直し前に確認させる。
- シャットダウン時は実行中のタスクを `queued` に戻し、実行を中断して `wait` を打ち切る。中断した実行の終了、セッションを閉じること、状態の保存を待ってから終了する。`question` で待機中のセッションも閉じる。

## 内部設計

```text
依頼元(会話/イベント) ──task_create / task_message──► TaskService ──► 作業セッション
        ▲                                                │  open / restore(sessionId)
        │ luna.task.reported.v1                          │  run(task_assignment / task_message / task_resume)
        └──── TaskDeliveryPort(replyTo) ◄────────────────┘  steer(task_message) / abort(cancel / shutdown)
```

- `TaskService` はタスクをメモリ上の `Map` で保持し、更新のたびにタスクごとに直列化した書き込みで `TaskStorePort` へ保存する。`question` で待機したセッションはプロセス内の `parked` 表に保持する。
- 作業セッションは `OpenAgentSession` で開き、前回のセッションIDがあれば `RestoreAgentSession` で記録から戻す。入力は開いた後に止められていないことを確かめてから作り、最初の入力を渡す時にそのセッションIDをタスクに保存する。入力を一度も渡していないセッションを、次の実行で開き直さないため。
- 取消で閉じている `question` 待ちのセッションは、閉じ終えるまで同じタスクの次の実行を始めない。
- `task_report` は、ツールに束ねた `ownerId` が今の実行のセッションのものと一致する時だけ受け付ける。`ownerId` はセッションを開くたびに新しくなるため、止めた実行の報告を見分けられる。
- 作業セッションのツール集合は、Discordの読み取り、`task_report`、`wait` で構成する（汎用ツールはアダプターが加える）。
- 通知は `TaskDeliveryPort` を介して、会話には `ConversationCoordinator.accept`、イベント起点にはEventExecutorの新規実行として渡す。配送の受理時刻を報告に記録し、未受理の通知は起動時に再配送する。
- 会話とイベントの入力に同梱するタスク一覧は、`ConversationTaskBoardPort` / `EventTaskBoardPort` を介して `TaskService.listFor` から取得する。conversation・eventモジュールをtaskモジュールに依存させないため。
- 取消・シャットダウンでは、作業セッションの `ownerId` で `ToolSet.release` を呼んで `wait` を打ち切り、セッションを `abort` してバックグラウンド実行を止める。
