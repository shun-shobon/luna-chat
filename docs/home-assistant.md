# Home Assistant 連携

Home Assistant（以下HA）の状態の取得と操作、状態変化の取得、Assistの会話エージェントとしての応答を定める。

## 有効にする条件

環境変数 `HOME_ASSISTANT_URL` と `HOME_ASSISTANT_TOKEN` を両方指定すると、ツールとWebSocket接続が有効になる。片方だけの指定は起動を中止する。Assistの会話エージェントはHAへの接続を使わないため、指定の有無にかかわらず受け付ける。

HAのトークンを持つユーザーの権限で、すべてのドメイン・サービス・エンティティを操作できる。呼べるサービスや対象の制限、実行前の確認は設けない。トークンは `DISCORD_BOT_TOKEN` と違い、シェルツールとcheckの子プロセスにも渡す。

## ツール

会話・イベント実行・作業エージェントに渡す。Assistの会話には `ha_get_state` と `ha_call_service` だけを渡す。HAへのリクエストはREST API（`/api/...`）に `Authorization: Bearer <トークン>` を付けて送り、15秒でタイムアウトする。HAが2xx以外を返した場合と、タイムアウト・接続の失敗は、HAの応答本文（あれば）を含めたツールの失敗とする。

| ツール             | 入力                                                                                            | 結果                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `ha_list_entities` | `{ domain?, area?, name?, entity_ids?: string[], max?: 1以上の整数 }`                           | `{ entities: [{ entity_id, state, friendly_name, area?, device? }], total, truncated }`                                |
| `ha_get_state`     | `{ entity_id }`                                                                                 | HAの状態オブジェクト（`entity_id`、`state`、`attributes`、`last_changed`、`last_updated`）。存在しなければツールの失敗 |
| `ha_list_services` | `{ domain? }`                                                                                   | `[{ domain, services: { <サービス名>: { description?, fields: { <フィールド名>: 説明 } } } }]`                         |
| `ha_call_service`  | `{ domain, service, entity_id?: string \| string[], data?: object, return_response?: boolean }` | `{ changed_states: [{ entity_id, state }], service_response? }`                                                        |

- `domain` と `service` は `^[a-z0-9_]+$`、`entity_id` は `^[a-z0-9_]+\.[a-z0-9_]+$` に合わなければ検証エラーとする。
- `ha_list_entities` は `entity_ids`（指定時は他の条件より優先）、`domain`（完全一致）、`area`、`name`（`entity_id` か `friendly_name` に大文字小文字を区別せず含む）の順に絞り込み、`max`（省略時200）件までを返す。`total` は絞り込み後の件数、`truncated` は `max` で切ったかどうか。各要素は属性を含めない。
- `area` を指定した場合だけ、WebSocket APIでエリア・デバイス・エンティティの登録情報を取得し、エンティティのエリア（エンティティ自身のエリア、なければデバイスのエリア）の名前かIDが一致するものを残す。このとき各要素に `area` と `device`（デバイス名）を付ける。登録情報は5分間キャッシュし、WebSocketが接続していなければツールの失敗とする。
- `ha_call_service` は `data` に `entity_id` を加えた本文を `POST /api/services/<domain>/<service>` に送る。`return_response` が真ならクエリ `?return_response` を付け、HAが返す `service_response` を結果に含める。

## WebSocket接続

起動時に `HOME_ASSISTANT_URL` から導いた `ws(s)://.../api/websocket` へ接続し、`auth_required` に対してトークンで認証してから、`state_changed` イベントを購読する。

- 30秒ごとに `ping` を送り、10秒以内に `pong` がなければ切断して再接続する。
- 切断・認証の失敗・接続の失敗では、5秒・10秒・30秒・60秒（以後60秒）待って再接続する。認証が成功したら待ち時間を最初に戻す。切断中に起きた状態変化は補完しない。
- 接続・切断・認証の失敗はログ（`home_assistant.ws.*`）に記録し、状態をダッシュボードに示す。

## 状態変化

`state_changed` のうち、変化前と変化後の状態がどちらもあり、`state` の値が変わったものを `home_assistant.state_changed.v1` イベントとする。`source` は `home_assistant`、`subject` はエンティティID、`occurredAt` は変化後の `last_changed`、`data` は `{ entity_id, friendly_name, old_state, new_state, unit, device_class }`（値がない項目は `null`）とする。

このイベントで動くのは、`triggers.toml` で待っているものだけとする（[triggers.md](./triggers.md)）。

## Assistの会話エージェント

HAのカスタム統合 [ha-luna](https://github.com/shun-shobon/ha-luna) を入れると、HAのAssist（音声・テキスト）で会話エージェントとしてLunaを選べる。Assistの会話は、Discordの会話と同じ仕組みのセッションを、声の短いやり取りに絞った中身で動かす。家電の操作と短い受け答えは自分で済ませ、時間のかかることは作業エージェントに任せる。

### リクエスト

統合はHTTP API（[http-api.md](./http-api.md) と同じサーバー）の `POST /home-assistant/conversation` を呼ぶ。HAとLunaが別のホストにある場合は `LUNA_HTTP_HOST=0.0.0.0` が必要で、認証は行わない。

```ts
type AssistRequest = {
	text: string; // 1文字以上
	language: string;
	conversation_id: string; // 1〜128文字
	device_id: string | null;
	satellite_id: string | null;
	device_name: string | null;
	area_name: string | null;
	user_name: string | null;
};
type AssistResponse = { speech: string | null; continue_conversation: boolean };
```

- `assist_respond` が成功した時点でHTTPの応答を返し、実行は続く。
- `assist_respond` がないまま実行が正常に終わったら `200 {"speech":null,"continue_conversation":false}`、実行が失敗したら `500 {"error":"execution_failed"}` を返す。
- JSON形式が不正またはスキーマに合わない入力は `400 {"error":"invalid_request"}`、JSON以外のContent-Typeは `415`、受付停止中は `503 {"error":"unavailable"}` を返す。シャットダウン時に応答待ちのリクエストには `500 {"error":"execution_failed"}` を返す。

### セッション

会話セッションは `device_id` があれば端末ごと（キー `home_assistant:assist:device:<device_id>`）、なければHAの会話IDごと（キー `home_assistant:assist:conversation:<conversation_id>`）とする。次の点がDiscordの会話と違う。

| 項目               | Assistの会話                                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| モデル             | `[models.voice]`（[SPEC.md](./SPEC.md) の設定）                                                                                                                 |
| システムプロンプト | Assist用の開発者指示、`LUNA.md`、`MEMORY.md`、家の一覧。skill一覧は含めない                                                                                     |
| ツール             | `assist_respond`、`assist_announce`、`ha_get_state`、`ha_call_service`、`session_start`、`session_message`                                                      |
| 入力               | `assist_request`、`session_message`、`session_stopped`、`trigger`。集約の待機（`debounce_ms`）をせず、すぐに渡す。`worker_board` と `memory_changed` は添えない |
| 記憶               | 途中の記憶保存とセッション記憶保存を行わず、アイドル期限で閉じる                                                                                                |

- 汎用ツール（シェル、ファイル、Web検索など）は渡さない。ツールの説明を読む量と、返事の前に寄り道する余地を減らすためである。覚えておくよう頼まれたことを含め、これらが要ることは作業エージェントに任せる。
- 初回履歴は空とする。実行中に届いた発話は、Discordの会話と同じく割り込み入力とする。
- HAの接続を設定していない場合は、家の一覧、`assist_announce`、`ha_get_state`、`ha_call_service` を渡さず、「聞き取りの間の準備」も行わない。

### 家の一覧

機器を探すための往復をなくすため、操作できる機器と操作を最初から渡す。載せるのは、HAの「音声アシスタントに公開」（Expose）でAssistに公開したエンティティとする。何を載せるかはHAの画面で選ぶ。

- セッションを開く時に、公開したエンティティの `entity_id`・名前・エリアと、それらのドメインのサービスの名前・引数の名前を読み、システムプロンプトの末尾に入れる。開いた後の増減は、次に開くセッションから反映する。
- 発話を受け取るたびに、公開したエンティティの今の `state` と属性を読み、`assist_request` に添える。設定できる温度の範囲や運転モードは属性に含まれる。
- 公開の一覧の取得には、HAの管理者のトークンが要る。一覧か今の状態を取得できなければ、エラーログ `assist.home_unavailable` を記録し、そのリクエストを実行の失敗とする。
- 公開していないエンティティは一覧に出ないだけで、`entity_id` が分かれば操作できる。

`assist_request` の本文は `home_assistant.assist.requested.v1` の `LunaEvent`（`source: "home_assistant"`、`id` はリクエストID）で、`data` は次のとおりとする。

```ts
type AssistRequestedData = AssistRequest & {
	home: { entity_id: string; state: string; attributes: JsonObject }[] | null; // HAの接続がなければ null
};
```

### 返事と操作

`assist_respond` は、必要なら家電を操作し、読み上げる文を返す。

```ts
type AssistRespondInput = {
	request_id: string;
	speech: string; // 1〜2000文字
	actions?: { domain: string; service: string; entity_id?: string | string[]; data?: object }[]; // 1〜10件
	continue_conversation?: boolean; // 省略時 false
};
```

- `actions` は書いた順に1つずつ実行し、すべて成功してから `speech` を返す。「つけて」に、モデルへの1回のリクエストで操作と返事を済ませるためである。
- 1つでも失敗したら残りを実行せず、`speech` も返さずにツールの失敗とする。失敗の内容には、済んだ操作と失敗した操作を含める。操作できていないのに「つけたよ」と読み上げないためで、エージェントは結果を見て返事をし直す。
- `actions` の各項目の検証と実行は `ha_call_service` と同じとする。天気予報のように、操作の結果を見ないと返事を決められない時は `ha_call_service` を使う。
- 同じリクエストIDへの2回目以降、応答待ちでないリクエストID、HAの接続がない時の `actions` は、何も実行せずにツールの失敗とする。
- `continue_conversation` を `true` にすると、読み上げた後に端末が呼びかけなしで聞き取りを続ける。開発者指示では、聞き返した時と、続きの返事を待つ時に使うよう伝える。発話が途中で切れている、意味が通らないなど、聞き間違いらしい時は、推測で操作せずに聞き返させる。
- 声が1文字も認識されなかった時は、HAがLunaを呼ばずに終えるため、聞き返せない。

### 作業を任せる

自分のツールで済まないことは、`assist_respond` で任せたことを先に伝え、`session_start` で作業エージェントに頼む。依頼文を書く間待たせないよう、2つは別の手順で呼ばせる。結果は端末の会話へ `session_message` で届き、エージェントが自分の言葉で短く読み上げる。

- 端末ごとの会話は、`{ kind: "assist_device", deviceId }` を宛先に持つ（[sessions.md](./sessions.md)）。会話が閉じていれば、新しいセッションを開いて渡す。`device_id` のない会話は宛先を持たない。
- 応答を待つリクエストがない時に話すには、`assist_announce` を使う。入力は `{ speech: string(1〜2000文字) }` で、HAの `assist_satellite.announce` を呼び、その会話の端末で読み上げる。読み上げが終わるまで待ち、120秒でタイムアウトとする。
- HAの読み上げは進行中の聞き取りや返事を打ち切るため、端末が待機中（`idle`）になるまで最大60秒待ってから呼ぶ。それでも待機中にならない場合、端末に接続できない場合、端末に `assist_satellite` のエンティティがない場合はツールの失敗とする。
- 長い結果やリンクは、開発者指示で、`session_message` でDiscordの会話に任せ、声では短く伝えるよう促す。

### 聞き取りの間の準備

端末が呼びかけに反応してから発話の文字が届くまでには、話している時間だけの間がある。この間にセッションとモデルのプロセスを用意し、最初の返事の待ち時間から起動の時間を除く。

- きっかけは、WebSocketで届く `assist_satellite.*` の `state` が `listening` に変わることとする。HAは聞き取りを始めた時にこの状態にする。ha-luna の変更は要らない。端末の `device_id` は、エンティティの登録情報から求める。
- その端末の会話が開いていなければ、家の一覧を読んでセッションを開く。続けて、モデルの提供元に次のリクエストの準備を頼む（[agent.md](./agent.md#cliのプロセスの使い回しと準備)）。会話が開いていて実行中でなければ、準備だけを頼む。実行中なら何もしない。
- 準備の途中で発話が届いたら、同じ準備の完了を待って使う。二重には用意しない。
- モデルへのリクエストは送らない。プロンプトキャッシュを先に作っても縮む時間は起動より短く、反応のたびに使用枠を使うためである。
- 発話が届かないまま5分たったら、準備のために開いたセッションを閉じる。
- 端末を調べられなければwarnログ `assist.prepare_failed`、セッションを開けなければ会話のエラーログ `conversation.operation_failed` を記録し、発話が届いた時に改めて開く。
- 端末がLuna以外の会話エージェントを使っているかは見分けない。その場合に無駄になるのは、プロセスの起動だけである。

返事の速さを確かめるため、応答ごとにinfoログ `assist.responded` を出す。聞き取りの開始から発話を受け取るまでの時間（`listeningMs`。分からなければ `null`）と、受け取ってから応答を返すまでの時間（`responseMs`）を含める。

## 内部設計

```text
HA REST ◄── HomeAssistantRestClient ◄── ha_* ツール / 家の一覧 / assist_respond の actions / assist_announce
HA WebSocket ◄─► HomeAssistantConnection ──state_changed──┬─► StateChangeSource ──publish──► TriggerService
                     ▲ 登録情報・公開の一覧                └─► assist_satellite が listening ──► AssistService ──prepare──► ConversationCoordinator
                     └──── ha_list_entities（area 指定時） / 家の一覧
ha-luna ──POST /home-assistant/conversation──► AssistService ──accept──► ConversationCoordinator（集約なし）
        ◄──────────── speech ──────────────── AssistResponseRegistry ◄── assist_respond ツール
```

- `HomeAssistantConnection` は1本のWebSocketで認証・購読・ping・再接続を担い、`id` で応答を対応づける要求（登録情報と、公開の一覧 `homeassistant/expose_entity/list` の取得）も同じ接続で送る。
- `ConversationCoordinator` は `isLightweight(session)` が真の会話で、集約の待機、記憶の保存、`memory_changed` と `worker_board` を省く。判定はコンポジションルートが渡し、`conversation` は `home-assistant` に依存しない。
- `ConversationCoordinator.prepare(session)` は、入力なしでセッションを開き、`AgentSession.prepare()` を呼んで `IDLE` に入る。準備だけのセッションは、最初の入力が届くまで5分の期限で閉じる。
- HAの `async_prepare`（聞き取りの開始時に会話エージェントへ準備を頼む呼び出し）は使わない。渡るのは言語だけで、どの端末かが分からないため。
- `AssistResponseRegistry` は `assist_respond` の時点で応答待ちのPromiseを解決する。`http_respond` と違い実行の完了を待たないのは、音声の応答待ちを縮め、返答の後も実行を続けられるようにするため。`actions` は、応答待ちであることを確かめてから実行する。実行の完了は `onBatchSettled` で受け、未応答なら `speech: null` または失敗で解決する。
- ルートはHTTPイベントAPIと同じHonoアプリに加える。
