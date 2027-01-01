# trigger

出来事をきっかけに会話や作業エージェントを動かす予定を定める。時刻きっかけは `cron.toml`（[automation.md](./automation.md)）、外部サービスの出来事は `sources.toml`（[sources.md](./sources.md)）にある。条件照合ではモデルを呼ばない。

## `triggers.toml`

ワークスペースの `triggers.toml` に書く（ファイルがなければ trigger なし）。

```toml
[[triggers]]
id = "resign-app"
on = "home_assistant.state_changed.v1"
where = { entity_id = "person.owner", new_state = "home" }
to = { kind = "dm_user", userId = "1234567890" }
memo = "アプリの署名を入れ直す話に戻る"
once = true
expires_at = "2027-01-03T00:00:00+09:00"
on_expire = "帰宅を確認できないまま期限が来た。署名の期限が近いので、都合を聞く"
```

| 項目               | 内容                                                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`               | 必須。空白のみでない一意な文字列                                                                                                                                   |
| `on`               | 必須。イベント種別（下表または `sources.toml` 定義）                                                                                                               |
| `where` / `unless` | `where` 必須（1件以上すべて一致）、`unless` 任意（すべて一致で除外）                                                                                               |
| `to`               | 届け先。`SessionAddress`（[sessions.md](./sessions.md)）または `{ kind = "new" }`（単発イベント実行）。`discord.message.created.v1` のみ省略可（受信会話へ届ける） |
| `memo`             | 必須。発火時に渡す指示（1〜20,000 文字）                                                                                                                           |
| `cooldown_seconds` | 任意（0以上整数、既定30）。同一 trigger・同一 `subject` の再発火抑止秒数                                                                                           |
| `once`             | 任意（既定 `false`）。`true` は1度発火で終了（放置防止のため `expires_at` 必須）                                                                                   |
| `expires_at`       | 任意。オフセット付き ISO 8601。超過後は発火しない                                                                                                                  |
| `on_expire`        | 任意。未発火のまま期限切れ時に `to` へ渡す文章（`to` と `expires_at` 必須）                                                                                        |

- **条件の書式**: `"home"`（完全一致）、`["home", "work"]`（いずれかに完全一致）、`{ contains = "..." | ["..."] }`（NFKC正規化＋小文字化で部分一致）、`{ matches = "..." | ["..."] }`（`*` を任意文字列とする一致）。項目値が `null` なら不一致。

## イベントの種類

| `on`                                  | 起きた時                                                                                | `subject`      | 条件項目                                                                             |
| ------------------------------------- | --------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------ |
| `discord.message.created.v1`          | メッセージ投稿                                                                          | 会話           | `content`・`author_id`・`author_kind`・`guild_id`・`channel_id`・`parent_channel_id` |
| `discord.reaction.added.v1`           | リアクション付与                                                                        | 会話           | `emoji`・`user_id`・`message_id`・`guild_id`・`channel_id`・`parent_channel_id`      |
| `discord.voice.joined.v1` / `left.v1` | VC 入室 / 退室（移動含む）                                                              | ユーザーID     | `user_id`・`guild_id`・`channel_id`                                                  |
| `home_assistant.state_changed.v1`     | HA の `state` 変化（[home-assistant.md](./home-assistant.md#websocket-接続と状態変化)） | エンティティID | `entity_id`・`old_state`・`new_state`・`friendly_name`・`unit`・`device_class`       |
| `luna.source.failed.v1`               | 外部 source の5回連続失敗（[sources.md](./sources.md#実行と失敗)）                      | source の `id` | `source_id`                                                                          |

これに `sources.toml` で宣言した `<source id>.<イベント名>` が加わる。

- Luna自身の投稿・リアクション・入退室は対象外（自己発火ループ防止）。`to` 省略時は会話セッションが受け付けた投稿のみ、`to` 指定時は Bot が見られる全投稿を対象とする。
- `channel_id` はスレッド時スレッド ID（`parent_channel_id` に親 ID）、DM 時は `guild_id: null`、`emoji` は Unicode 文字またはカスタム絵文字名、`author_kind` は `human`/`bot`/`webhook`/`system`。
- すでに条件を満たしている状態では発火せず次の変化を待つ（逃すと困る予定には `on_expire` を使う）。

## 発火・読み直し・状態

- 同一イベントで同一届け先に当たった複数 trigger は1件の `trigger` 入力（`type: "luna.trigger.fired.v1"`、`data: { reason: "fired" | "expired", triggers, event }`）にまとめる。`trigger` 入力はメッセージに数えない（作業エージェント停止通知を増やさない）。
- 配送失敗時は warn ログ `trigger.delivery_failed` を出し、通常発火は未発火扱い、`on_expire` は再送しない。
- `triggers.toml` は監視して再起動なしで反映する（Luna 側からは書き換えず、不要分はエージェントが削除する）。ファイル全体不正時は直前設定を維持し error ログ `trigger.config_invalid`。未知の `on` や項目を持つ trigger だけは個別停止（状態の `problem` に理由、warn ログ `trigger.unavailable`）とし、他 trigger を止めない。
- 状態は `LUNA_HOME/state/triggers.json` に永続化する（再起動しても発火回数・時刻を引き継ぎ、同一 `id` の定義が変わったら待ち直す。停止中に過ぎた期限は起動時に期限切れ処理する。破損時は error ログ `trigger.state_invalid` を出して全件待機から開始）。

## 内部設計

- **平坦な `fields` の受け渡し**: source は `LunaEvent` に加えて条件用の平坦な `fields` を `TriggerService.publish` へ渡す。イベント `data` の入れ子構造に `triggers.toml` を結合させないため。
- **仮進行とロールバック**: 届け先解決を待つ間に次イベントが来ても `once` が二重発火しないよう、照合時点で回数・時刻を仮に進め、配送失敗時に戻す。
- **バッチ内順序の保証**: Discord 投稿は会話へ渡してから `publish` し、`trigger` の `occurredAt` を発火時刻と元イベント時刻の遅い方（+1ms 調整）にして同じバッチ内で投稿より後に並べる。
- **単一期限タイマーと Intent**: 期限監視は最短の `expires_at` 1本で管理する（24.8日超は途中再計測）。VC 入退室検知のため `[voice]` 設定に関わらず `GuildVoiceStates` Intent を有効にする。
