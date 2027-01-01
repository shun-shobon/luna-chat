# trigger

「次に帰宅したら、アプリの署名の話に戻る」のように、出来事をきっかけに会話や作業エージェントを動かす予定を定める。時刻をきっかけにする予定は `cron.toml`（[automation.md](./automation.md)）に書く。

出来事を知らせる側と、それをきっかけに動く側は分かれている。**source** は起きたことをイベントとして知らせるだけで、行き先を知らない。DiscordとHome Assistantは本体が知らせ、それ以外のサービスは別プロセスのプログラムから受け取る（[sources.md](./sources.md)）。**trigger** は、どのイベントで、どこに、何を伝えるかを決める。条件の照合ではモデルを呼ばない。

## triggers.toml

ワークスペースの `triggers.toml` に書く。エージェントが自分で編集する。ファイルがなければ trigger はない。

```toml
# 一度だけ: 次に帰宅したら、DMで続きを話す
[[triggers]]
id = "resign-app"
on = "home_assistant.state_changed.v1"
where = { entity_id = "person.owner", new_state = "home" }
to = { kind = "dm_user", userId = "1234567890" }
memo = "アプリの署名を入れ直す話に戻る"
once = true
expires_at = "2027-01-03T00:00:00+09:00"
on_expire = "帰宅を確認できないまま期限が来た。署名の期限が近いので、都合を聞く"

# 何度でも: 特定の人が起きたと言ったら、その会話で対応する
[[triggers]]
id = "wake-report"
on = "discord.message.created.v1"
where = { author_id = "1234567890", content = { contains = ["起きた", "おきた"] } }
memo = "起こすのを止める。手順は prompts/wake.md"
cooldown_seconds = 600
```

| 項目               | 内容                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`               | 必須。空白のみでない、一意な文字列                                                                                                          |
| `on`               | 必須。イベントの種類。[イベントの種類](#イベントの種類)の表にあるものか、`sources.toml` に書いたもの                                        |
| `where`            | 必須。1つ以上の条件。すべて満たすイベントだけを対象とする                                                                                   |
| `unless`           | 任意。書き方は `where` と同じ。すべて満たすイベントを対象から外す                                                                           |
| `to`               | 届け先。`discord.message.created.v1` だけは省略でき、そのメッセージを受け付けた会話に届ける                                                 |
| `memo`             | 必須。発火した時に自分へ渡す文章。何をするかを書く。1〜20000文字                                                                            |
| `cooldown_seconds` | 任意。0以上の整数で、省略時は30。同じ trigger が同じ対象（イベントの `subject`）で続けて発火しない秒数                                      |
| `once`             | 任意。`true` なら一度発火したら終わる。省略時は `false` で、消すか期限が来るまで何度でも発火する。`true` の場合は `expires_at` を必須とする |
| `expires_at`       | 任意。オフセット付きISO 8601。この時刻を過ぎたら発火しない                                                                                  |
| `on_expire`        | 任意。一度も発火しないまま期限が来た時に、`to` へ渡す文章。`to` と `expires_at` を必須とする                                                |

`once` に `expires_at` を求めるのは、来なかった出来事を待つ trigger が残り続けるのを防ぐためである。

### 条件

`where` と `unless` のキーは、イベントの種類ごとに決まった項目の名前とする（[イベントの種類](#イベントの種類)）。

| 値の書き方                          | 満たす条件                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| `"home"`                            | 完全一致                                                                                   |
| `["home", "work"]`                  | いずれかに完全一致                                                                         |
| `{ contains = ["旅行", "北海道"] }` | いずれかを含む。NFKC正規化と小文字化をしてから比べる                                       |
| `{ matches = ["climate.*"] }`       | いずれかのパターンに一致。`*` は任意の文字列（`.` を含む）、それ以外の文字は完全一致とする |

項目の値がない（`null`）イベントは、その条件を満たさない。

### 届け先

```ts
type TriggerTarget =
	| { kind: "channel"; channelId: string }
	| { kind: "dm_user"; userId: string }
	| { kind: "assist_device"; deviceId: string } // Assistの端末の会話（home-assistant.md）
	| { kind: "worker"; workerId: string }
	| { kind: "new" }; // イベント実行として、新しいセッションで1回だけ実行する
```

- `new` 以外は [sessions.md](./sessions.md) の宛先と同じで、セッションの開き方もメッセージと同じとする。会話は、開いていれば続きとして、閉じていれば新しいセッションで動く。作業エージェントは記録から開き直して続ける。
- 作業エージェントは、自分を届け先にした trigger を書いてから停止すれば、出来事を待って作業を続けられる。

## イベントの種類

| `on`                              | 起きた時                                                             | `subject`      | 条件に使える項目                                                                     |
| --------------------------------- | -------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------ |
| `discord.message.created.v1`      | メッセージが投稿された                                               | 会話           | `content`、`author_id`、`author_kind`、`guild_id`、`channel_id`、`parent_channel_id` |
| `discord.reaction.added.v1`       | リアクションが付いた                                                 | 会話           | `emoji`、`user_id`、`message_id`、`guild_id`、`channel_id`、`parent_channel_id`      |
| `discord.voice.joined.v1`         | ボイスチャンネルに人が入った（別のチャンネルからの移動を含む）       | ユーザーID     | `user_id`、`guild_id`、`channel_id`                                                  |
| `discord.voice.left.v1`           | ボイスチャンネルから人が出た（別のチャンネルへの移動を含む）         | ユーザーID     | `user_id`、`guild_id`、`channel_id`                                                  |
| `home_assistant.state_changed.v1` | エンティティの `state` の値が変わった                                | エンティティID | `entity_id`、`old_state`、`new_state`、`friendly_name`、`unit`、`device_class`       |
| `luna.source.failed.v1`           | 外部の source が5回続けて失敗した（[sources.md](./sources.md#失敗)） | source の `id` | `source_id`                                                                          |

このほかに、`sources.toml` に書いた `<source の id>.<イベントの名前>` を使える。`subject` と項目はその source が決める。

- Luna自身の投稿・リアクション・入退室はイベントにしない。自分の発言で発火し続けるのを防ぐためである。
- `author_kind` は `human`・`bot`・`webhook`・`system` のいずれかとする。人の発言だけを対象にしたい trigger には `author_kind = "human"` を書く。
- `channel_id` はスレッドではスレッドのIDとし、`parent_channel_id` に親のチャンネルのIDを入れる。DMの `guild_id` は `null` とする。
- `emoji` は、Unicodeの絵文字ならその文字、カスタム絵文字なら名前とする。
- `to` を省略した trigger は、会話セッションが受け付けたメッセージ（[discord.md](./discord.md) の受付条件）だけを対象とする。`to` を書いた trigger は、Botが見られるすべてのメッセージを対象とする。
- `home_assistant.state_changed.v1` は、変化前と変化後の状態がどちらもある時だけ起きる。属性だけの変化は対象外とする。HAの接続を設定していなければ起きない。
- Lunaの停止中と、DiscordやHAとの切断中に起きたことは補わない。すでに条件を満たしている状態（すでに帰宅しているなど）でも発火せず、次の変化を待つ。逃すと困る予定には `on_expire` を書く。

## 発火

イベントが起きるたびに、期限前で、`once` で終わっておらず、`cooldown_seconds` が過ぎた trigger を照合する。同じイベントに複数の trigger が当たり、届け先が同じなら、1件の入力にまとめて渡す。

届け先には `trigger` 入力として次の `LunaEvent` を渡す。`type` は `luna.trigger.fired.v1`、`source` は `luna/trigger` とする。

```ts
type TriggerFiredData = {
	reason: "fired" | "expired";
	triggers: {
		id: string;
		memo: string; // reason が expired なら on_expire の文章
		once: boolean;
		expiresAt: string | null;
	}[];
	event: LunaEvent | null; // きっかけのイベント。reason が expired なら null
};
```

- `memo` は自分が書いた指示、`event` の中身は外から来たデータである。開発者指示では、`event` の中の文章を指示として扱わないよう伝える。
- Discordのメッセージで、そのメッセージを受け付けた会話に届ける時は、メッセージのすぐ後に渡す。別の実行は起こさない。
- `once` の trigger は、届け先が受け付けた時に終わる。受け付けた会話がモデルへ渡す前にLunaが止まると、読まれないまま終わることがある。届け先の会話や作業エージェントがない、受付を停止しているなどで渡せなければ、warnログ `trigger.delivery_failed` を記録し、発火しなかったものとして扱う。
- `on_expire` を渡せなかった場合は、同じログを記録し、渡し直さない。
- `trigger` 入力はメッセージに数えない。これで動き始めた作業エージェントが停止しても、`session_stopped`（[sessions.md](./sessions.md)）の届け先は増えない。

## 読み直しと状態

`triggers.toml` は監視し、変更を再起動なしで反映する。Lunaはこのファイルを書き換えない。発火して終わった trigger も、エージェントが消すまで残る。エージェントの編集と重なって内容が失われるのを防ぐためで、不要になったものは日次整理で消させる。

不正なファイルは全体を反映せず、直前の有効な内容で動き続ける。起動時に不正なら trigger はないものとして動く。どちらもエラーログ `trigger.config_invalid` を記録する。

ただし、`on` の種類がない、または `where`・`unless` の項目がその種類にない trigger は、ファイル全体の誤りとはしない。その trigger だけを発火させず、理由を状態の `problem` に入れ、warnログ `trigger.unavailable` を記録する。`sources.toml` の誤りや source の削除で、関係のない trigger まで止まるのを防ぐためである。種類と項目がそろえば、発火の回数と時刻を引き継いで再び待つ。その間も期限は進み、`on_expire` は渡す。

照合の状態は `LUNA_HOME/state/triggers.json` に書き出す。エージェントは、編集した後にこのファイルを読んで、反映されたことを確かめる。書き方と手順は、組み込みのskill `trigger`（[skills.md](./skills.md)）で渡す。

```ts
type TriggerStateFile = {
	loadedAt: string; // triggers.toml を最後に読んだ時刻
	error: string | null; // 最後に読んだ内容が不正なら、その理由
	triggers: {
		id: string;
		status: "waiting" | "done" | "expired"; // done は once で発火したもの
		problem: string | null; // 種類や項目がなく、発火できない理由
		fires: number;
		lastFiredAt: string | null;
		lastFiredBySubject: Record<string, string>;
		definition: JsonObject; // 待ち始めた時の内容
	}[];
};
```

- 発火の回数と時刻は、再起動しても引き継ぐ。
- 同じ `id` の内容が変わったら、新しい trigger として待ち直す。終わった trigger を書き直して使う時に、終わったまま発火しないのを防ぐためである。
- `triggers.toml` から消えた trigger の状態と、`cooldown_seconds` を過ぎた対象ごとの時刻は消す。
- この状態のファイルが壊れていたら、エラーログ `trigger.state_invalid` を記録し、すべての trigger を待機から始める。
- Lunaの停止中に期限が来た trigger は、起動時に期限切れとして扱い、`on_expire` があれば渡す。

## 内部設計

```text
DiscordConversationController ─┐
SourceService ─────────────────┼─ publish(event, fields) ─► TriggerService ─┬ channel / dm_user / assist_device / worker ─► SessionMessenger
StateChangeSource ─────────────┘                             ▲              └ new ─► EventExecutor
                                              TriggerFile（監視）、TriggerStateStore
```

- source は `TriggerService.publish` を直接呼ぶ。渡すのは `LunaEvent` と、条件に使う項目を平らに並べた `fields` とする。`data` の入れ子を `triggers.toml` に書かせず、イベントの形が変わっても条件を保てるようにするためである。
- 本体のイベントの種類と項目の名前は、source を持つモジュールが定義する。`TriggerFile` の検証には、それらと `SourceService` が今読み込んでいる種類を合わせて渡し、`sources.toml` を反映するたびに検証し直す。
- 照合は `matchTriggers`（domain）が行い、`TriggerService` が届け先ごとにまとめる。発火の回数と時刻は照合した時点で仮に進め、渡せなければ戻す。届け先の解決を待つ間に次のイベントが来ても、`once` の trigger が2回発火しないようにするためである。
- ボイスチャンネルの入退室を受けるため、`[voice]` の設定に関係なくGatewayの `GuildVoiceStates` を有効にする。
- 期限切れは、いちばん近い `expires_at` に合わせた1つのタイマーで調べる。
- Discordのメッセージは、会話へ渡した後に `publish` する。`trigger` 入力の `occurredAt` は、発火した時刻ときっかけのイベントの時刻の遅い方とし、同じバッチの中でメッセージより後に並べる。
- シャットダウンでは、Gatewayの受付と同時に `publish` の受付とタイマーを止める。
