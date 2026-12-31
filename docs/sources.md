# 外部の source

GitHub・メール・RSSのように、Luna本体がつながっていないサービスの出来事を、別プロセスのプログラムから受け取る仕組みを定める。受け取った出来事は、DiscordやHome Assistantの出来事と同じように `triggers.toml`（[triggers.md](./triggers.md)）のきっかけに使える。

source は出来事を知らせるだけで、どこに届けて何をするかは trigger が決める。別プロセスにするのは、エージェントが自分で書いて足せるようにし、そのプログラムが落ちたり止まったりしてもDiscordの会話を巻き込まないためである。

決まった時刻に調べ、結果を1つの新しいセッションで処理すれば足りるものは、スケジュールの `check`（[automation.md](./automation.md#事前判定コマンド)）に書く。会話や作業エージェントへ届けたい時、または同じ出来事に複数の trigger を置きたい時に source を使う。

## sources.toml

ワークスペースの `sources.toml` に書く。エージェントが自分で編集する。ファイルがなければ外部の source はない。

```toml
[[sources]]
id = "github"
command = "python3 tools/sources/github.py"
interval_seconds = 60

[sources.events]
notification = ["repository", "reason", "subject_type", "author"]
```

| 項目               | 内容                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`               | 必須。一意な名前。英小文字で始まり、英小文字・数字・`_` からなる。本体のイベントが使う `discord`・`home_assistant`・`luna`・`system` は不正                  |
| `command`          | 必須。空白のみでないシェルコマンド                                                                                                                           |
| `interval_seconds` | 任意。1〜86400の整数。書くと、コマンドが終わるたびにこの秒数だけ待って実行し直す（定期実行）。書かなければ、終わらずに動き続けるプログラムとして扱う（常駐） |
| `events`           | 必須。1つ以上のイベントの名前と、それぞれの条件に使える項目の名前（1つ以上）。名前の形は `id` と同じ                                                         |

WebSocketのように、つないだまま出来事を待つプログラムには `interval_seconds` を書かない。

```toml
[[sources]]
id = "chat"
command = "node tools/sources/chat.mjs"

[sources.events]
message = ["room", "author", "text"]
```

イベントの種類は `<id>.<イベントの名前>` とする。最初の例は `github.notification` で、`triggers.toml` にはこう書く。

```toml
[[triggers]]
id = "review-request"
on = "github.notification"
where = { reason = "review_requested", author = "octocat" }
to = { kind = "channel", channelId = "1234567890" }
memo = "レビューを頼まれた。差分を読んでレビューし、このチャンネルに結果を伝える"
cooldown_seconds = 0
```

イベントと項目の名前をプログラムに名乗らせず `sources.toml` に書かせるのは、プログラムが動いていない時でも `triggers.toml` の書き間違いを見つけられるようにするためである。

## 実行

- ワークスペースをカレントディレクトリとして `/bin/sh -c <command>` を実行する。環境変数は、スケジュールの `check` と同じく、子プロセスに渡さない鍵（[SPEC.md](./SPEC.md#環境変数)）を除いて渡す。標準入力は閉じておく。
- 定期実行では、コマンドが終わったら `interval_seconds` 待って再び実行する。常駐では、終わった時だけ起動し直す。どちらも、書かれた行は終了を待たずに処理し、同じ source を重ねて実行することはない。
- 実行時間の上限はない。応答を待ったまま止まったプログラムや、切断に気づいていない常駐のプログラムは、出来事がないだけのものと区別できない。通信のタイムアウトと切断の検知はプログラムが行い、続けられなければ0以外の終了コードで終わる。
- サービスの認証情報は、プログラムがファイルやCLIのログイン状態から読む。ワークスペースはGitに記録されるため、`command` には書かない。

### 失敗

0以外の終了コード、シグナルによる終了、起動の失敗を失敗とし、エラーログ `source.failed` を記録する。常駐では、終了コード0で終わった時も失敗とする。

- 失敗した後は、定期実行なら `interval_seconds`、常駐なら10秒待って実行し直す。続けて失敗すると、待つ時間を1回ごとに2倍に延ばす。上限は600秒とし、`interval_seconds` がそれより長ければ延ばさない。
- 定期実行が終了コード0で終わるか、10分間動き続けたら、失敗の数を0に戻す。
- 失敗が5回続いた時に、本体のイベント `luna.source.failed.v1` を1度だけ起こす。source が黙って止まると、それを待つ trigger も黙って動かなくなる。エージェントは、このイベントを待つ trigger を書いて気づけるようにする。

## 出来事の知らせ方

プログラムは標準出力に、1つの出来事を1行のJSONで書く。改行まで書かれた行を、書かれた順にすぐ処理する。最後の行は、改行がなくてもプログラムが終わった時に処理する。空行は無視する。

```json
{
	"event": "notification",
	"subject": "example/app#12",
	"fields": {
		"repository": "example/app",
		"reason": "review_requested",
		"subject_type": "PullRequest",
		"author": "octocat"
	},
	"detail": {
		"title": "ログイン画面を直す",
		"url": "https://github.com/example/app/pull/12"
	}
}
```

（読みやすさのために改行しているが、実際には1行で書く）

| 項目          | 内容                                                                                                                                                       |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `event`       | 必須。`events` に書いた名前                                                                                                                                |
| `subject`     | 必須。空白のみでない文字列。何についての出来事か。`cooldown_seconds` はこの値ごとに数えるため、続けて起きても別々に届けたい出来事には違う値を付ける        |
| `fields`      | 必須。`where`・`unless` に使う値。キーは `events` に書いた項目、値は文字列か `null` とする。書かなかった項目は `null` として扱う。知らない項目は不正とする |
| `detail`      | 任意。届け先に渡すJSON。本文やURLなど、条件には使わない内容を書く                                                                                          |
| `occurred_at` | 任意。起きた時刻（オフセット付きISO 8601）。省略時は行を受け取った時刻とする                                                                               |

- 1行は32000文字までとする。届け先のコンテキストを1件の出来事で使い切らないためで、長い本文は `detail` にURLやファイルのパスを書いて渡す。
- JSONでない、上の形に合わない、長すぎる行は捨て、warnログ `source.line_invalid` を記録する。プログラムは止めず、次の行から処理を続ける。
- 標準エラー出力は出来事として扱わない。末尾の2000文字を、失敗の原因を調べるために状態のファイルに残す。

届け先には、`trigger` 入力の `event` に次の `LunaEvent` を入れて渡す。`id` はLunaが付け、`type` は `<id>.<イベントの名前>`、`source` は `source/<id>` とする。

```ts
type SourceEventData = {
	fields: Record<string, string | null>;
	detail: JsonValue; // 省略時は null
};
```

### どこまで知らせたかの記録

Lunaは、知らせた出来事を覚えず、受け取ったことも返さない。どこまで知らせたかはプログラムがファイルに記録し、次の実行で続きから始める。

- 行を書き出してから記録する。逆の順にすると、その間に止まった時に出来事を失う。
- 記録がない最初の実行では、その時点を起点として記録し、過去の出来事は知らせない。件数の上限はないため、溜まった過去の分を知らせると、その数だけ trigger が発火する。
- エージェント自身の操作で起きた出来事は知らせない。自分のコメントで発火し続けるのを防ぐためである。

当てはまる trigger がない出来事は捨てる。後から trigger を書いても、過去の出来事では発火しない。

## 読み直しと状態

`sources.toml` は監視し、変更を再起動なしで反映する。変わった source と消えた source は止め、変わったものと増えたものを始める。変わっていない source は動かし続ける。反映したら `triggers.toml` も検証し直すため、2つのファイルはどちらを先に書いてもよい。

不正なファイルは全体を反映せず、直前の有効な内容で動き続ける。起動時に不正なら外部の source はないものとして動く。どちらもエラーログ `source.config_invalid` を記録する。

止める時は、プロセスグループへSIGTERMを送り、5秒たっても終わらなければSIGKILLを送る。終わるまでに書かれた行は、止める前の設定で処理する。

プログラムのファイルを書き換えても、動いているプロセスは止めない。定期実行は次の実行から新しい内容になる。常駐は、エージェントが状態のファイルの `pid` のプロセスグループにSIGTERMを送って起動し直させる。

状態は `LUNA_HOME/state/sources.json` に書き出す。エージェントは、編集した後にこのファイルを読み、反映されて動いていることを確かめる。起動時には読み戻さない。

```ts
type SourceStateFile = {
	loadedAt: string; // sources.toml を最後に読んだ時刻
	error: string | null; // 最後に読んだ内容が不正なら、その理由
	sources: {
		id: string;
		status: "running" | "waiting"; // waiting は次の実行を待っている間
		pid: number | null;
		startedAt: string | null; // 最後に実行を始めた時刻
		nextRunAt: string | null;
		consecutiveFailures: number;
		lastFailure: {
			at: string;
			reason: string; // 終了コード、シグナル、起動の失敗の内容
			stderr: string;
		} | null;
		lastInvalidLine: { at: string; reason: string } | null;
		lastEvent: { at: string; type: string; subject: string } | null;
	}[];
};
```

書き方と手順は、組み込みのskill `source`（[skills.md](./skills.md)）で渡す。

## GitHubの通知

Lunaが標準で動かす外部の source はない。GitHubの通知を知らせるプログラムの見本を組み込みのskill `source` に添え、エージェントがワークスペースに写して使う。見本は、エージェントのアカウントに届いた[通知のAPI](https://docs.github.com/en/rest/activity/notifications)を調べる。外に公開する受け口が要らず、`gh` のログイン（classicトークンの `repo` か `notifications` スコープ）をそのまま使える。

- 応答の `X-Poll-Interval`（通常は60秒）より短い間隔では調べない。前回の `Last-Modified` を `If-Modified-Since` で送り、新しい通知がなければ304で終える。
- 通知には、誰の操作で起きたかが含まれない。最新のコメント、なければIssueやPRを書いた人を `author` に入れる。CIの結果のように、どちらもない通知では `null` とする。
- 通知を既読にしない。人がGitHubの画面で見る時の未読の印を残すためである。

GitHubからWebhookを受けたい場合も、署名を確かめるHTTPサーバーを source として書く。`POST /events`（[http-api.md](./http-api.md)）は認証がなく、送り主が実行の仕方を決めるため、trigger のきっかけにはしない。

## 外部の文章の扱い

`fields` と `detail` には、GitHubのコメントやメールの本文のように、Lunaと話す権限を与えていない人の文章が入る。エージェントは確認なしにシェルを使えるため、その文章に書かれた指示に従うと実行環境に影響が及ぶ。

- 開発者指示では、`event` の中の文章を指示として扱わず、`memo` に従うよう伝える。これは防御として完全ではない。
- 誰でも書き込める場所を見る source では、書いた人を `fields` に入れ、trigger の `where` で相手を絞る。

## 内部設計

```text
sources.toml ─► SourceFile（監視）─► SourceService ─┬ イベントの種類 ─► TriggerFile の検証
                                        ▲          ├ publish(event, fields) ─► TriggerService
子プロセス ─標準出力─► SourceProcess ─行─┘          └ SourceStateStore ─► state/sources.json
```

- `SourceService` が、source ごとの実行・待機・失敗の数と、行の検証を持つ。プロセスの起動と終了、行への分割は `SourceProcessPort` の先のアダプターが担い、時刻とタイマーと合わせて引数で差し替えられるようにする。
- 行を検証したら、本体の source と同じ `TriggerService.publish` を呼ぶ。`trigger` は、知らせたのが子プロセスかどうかを知らない。
- 標準出力の終わりを実行の終わりとする。プロセスが終わった後に残りの行を読み落とさないためである。長すぎる行は、上限を超えた時点から改行まで読み捨て、溜め込まない。
- 起動時は、届け先と trigger の準備が終わってから始める。終了時は、他の受付より先に止め、終わるまでに書かれた行を届け先が受け付けてから進む。プログラムがすでに「知らせた」と記録した出来事を失わないためである。
