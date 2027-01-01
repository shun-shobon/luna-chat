---
name: trigger
description: 「次に〇〇したら」「〇〇の話が出たら」「帰ってきたら」のように、時刻ではなく出来事をきっかけに動く予定を triggers.toml に登録・変更・削除する手順。あとで何かが起きた時に今の会話や作業へ戻りたい時、Home Assistantの機器の変化、リアクション、ボイスチャンネルの出入り、GitHubやメールなど外部のサービスの出来事を待ちたい時に読む。
---

# triggers.tomlの編集

出来事をきっかけに動く予定は、workspace直下の`triggers.toml`に書く。時刻で動く予定は`cron.toml`に書く。

```toml
# 次に帰宅したら、一度だけDMで続きを話す
[[triggers]]
id = "resign-app"
on = "home_assistant.state_changed.v1"
where = { entity_id = "person.owner", new_state = "home" }
to = { kind = "dm_user", userId = "1234567890" }
memo = "アプリの署名を入れ直す話に戻る。手順は projects/app/README.md"
once = true
expires_at = "2030-01-03T00:00:00+09:00"
on_expire = "帰宅を確認できないまま期限が来た。署名の期限が近いので都合を聞く"

# 旅行の話が出たら、その会話で感想を聞く
[[triggers]]
id = "ask-trip"
on = "discord.message.created.v1"
where = { author_kind = "human", content = { contains = ["旅行", "北海道"] } }
memo = "旅行の感想を聞く。聞けたらこのtriggerを消す"
expires_at = "2030-02-01T00:00:00+09:00"
cooldown_seconds = 86400
```

## 手順

1. 既にある`triggers.toml`を読み、`id`の重複を避ける。なければ新しく作る。
2. 下の表から`on`を選び、`where`に条件を書く。書いた条件をすべて満たした時だけ動く。Home AssistantのエンティティIDは`ha_list_entities`で確かめる。
3. `memo`には、何も覚えていない自分が読んでも動けるように、背景とすることを書く。
4. 編集したら数秒待って`$LUNA_HOME/state/triggers.json`を読む。`error`が`null`で、書いた`id`の`status`が`waiting`、`problem`が`null`なら反映されている。`error`があれば直す。直すまでは前の内容で動き続ける。`problem`があるtriggerは、`on`や条件の項目の名前が合わず、発火しない。

## きっかけと条件

| `on`                                                | 起きた時                            | 条件に使える項目                                                                                                    |
| --------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `discord.message.created.v1`                        | メッセージが投稿された              | `content`、`author_id`、`author_kind`（human・bot・webhook・system）、`guild_id`、`channel_id`、`parent_channel_id` |
| `discord.reaction.added.v1`                         | リアクションが付いた                | `emoji`、`user_id`、`message_id`、`guild_id`、`channel_id`、`parent_channel_id`                                     |
| `discord.voice.joined.v1` / `discord.voice.left.v1` | ボイスチャンネルに入った / から出た | `user_id`、`guild_id`、`channel_id`                                                                                 |
| `home_assistant.state_changed.v1`                   | エンティティの状態が変わった        | `entity_id`、`old_state`、`new_state`、`friendly_name`、`unit`、`device_class`                                      |

- このほかに、`sources.toml`で足した外部のサービスの出来事を`<sourceのid>.<イベントの名前>`で使える。項目は`sources.toml`の`events`にある。足す手順は`source`のskillにある。
- `luna.source.failed.v1`は、sourceの失敗が続いた時に起きる。項目は`source_id`。
- 自分の投稿やリアクションでは動かない。スレッドでは`channel_id`がスレッドのID、`parent_channel_id`が親のID。
- 条件の値は、`"home"`（一致）、`["home", "work"]`（どれかに一致）、`{ contains = ["旅行"] }`（どれかを含む）、`{ matches = ["climate.*"] }`（`*`を使った形に一致）で書く。
- 外したいものは`unless`に同じ書き方で書く。

## 届け先

- `to`は`{ kind = "channel", channelId = "…" }`、`{ kind = "dm_user", userId = "…" }`、`{ kind = "assist_device", deviceId = "…" }`、`{ kind = "worker", workerId = "…" }`、`{ kind = "new" }`のどれか。`new`は新しい実行を1回だけ動かし、終わると閉じる。
- 今の会話に戻りたい時は、その会話のチャンネルかDMを書く。作業エージェントが出来事を待つ時は、自分の`workerId`を書いてから、待っていることを伝えて終わる。
- `discord.message.created.v1`だけは`to`を省ける。省くと、メッセージを受け取った会話でそのまま動く。

## 続ける・終わらせる

- `once = true`は一度動いたら終わる。`expires_at`も必ず書く。書かなければ、消すか期限が来るまで何度でも動く。
- `cooldown_seconds`は、同じ相手や機器で続けて動かない秒数。省くと30秒。
- Lunaの停止中や切断中に起きたことでは動かない。もう条件を満たしている時も、次に変わるまで動かない。来なかった時に困るものには`on_expire`を書く。
- 目的を果たしたtriggerは消す。書き直すと、新しいtriggerとして待ち直す。
