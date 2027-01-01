# ボイスチャンネル

`config.toml` に `[voice]` を書くと、エージェントが Discord のボイスチャンネル（VC）に入り、音声認識で聞き取って文字または声で会話できる。ツールの配布範囲は [tools.md](./tools.md#ツールの一覧) にある。

## 設定

```toml
[voice]
stt_url = "http://127.0.0.1:8093/"
silence_ms = 300
turn_wait_ms = 500
unfinished_turn_wait_ms = 1500
interrupt_model = "openai/gpt-6-luna"
tts_url = "http://127.0.0.1:8090/"
tts_voice = "luna"
tts_speed = 1.0
tts_tags = false
```

- `stt_url`・`tts_url`（`http`/`https`）・`tts_voice` は必須、他は省略時に上記の値になる。
- 認識・読み上げは別プロセスの speech.cpp（`speech serve`、OpenAI 互換 API）を使う。認識サーバーは `silero-vad` を併せて起動する。`tts_tags` は文中の読み方タグ（Irodori-TTS v5 等）を読むモデルで `true` にする。
- `interrupt_model` は割り込み・話し終わり判定用モデル（`openai/gpt-6-luna` または TypeSafe の `typesafe/jev` 等）。カタログ外や対応する鍵（`OPENAI_API_KEY`・`TYPESAFE_API_KEY`）欠如は起動中止。音声モードの返事には `[models.voice]`（[SPEC.md](./SPEC.md#configtoml)）を使う。

## 参加・モード・会話セッション

VC には同時に1つだけ入る。自分を含む Bot の音声は聞き取らない。

| ツール         | 入力                                                   | 内容                                                                          |
| -------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `voice_join`   | `{ mode: "text" \| "voice", channel_id? \| user_id? }` | 指定 VC または指定ユーザーのいる VC に入り、呼び出した Discord 会話へ紐づける |
| `voice_leave`  | `{}`                                                   | VC から出る（未参加なら失敗）                                                 |
| `voice_report` | `{ text(1〜2000字) }`                                  | 音声モードの裏から表へ結果を返す（音声モードの紐づき会話以外からは失敗）      |

- **テキストモード**: 確定した発話を紐づき会話へ `voice_utterance` で渡し、エージェントは文字で返事する。VC では自分をミュートにする。
- **音声モード**: 速いモデル（`[models.voice]`＝「表」）が声で返事し、会話のエージェント（「裏」）が調べ物や操作を担う。ミュートは外す。
- 人が全員抜けたら即時退出、無人 VC へ入った場合は60秒待って誰も来なければ退出する（シャットダウン時も退出）。
- VC の入力（`voice_utterance`・`voice_delegation`・`voice_transcript`）は集約待機を飛ばして即座に会話へ渡す。聞き取りと表の返事はテキストチャットへ自動投稿しない。
- VC 紐づき中、紐づき会話の `openai-codex` リクエストは高速モード（Fast）で送る。

## 聞き取りとターンの確定

- 話者ごとに speech.cpp の `/v1/realtime`（WebSocket）へ接続し、声の始まり・途中文字起こし・区切り確定（`silence_ms` 無音または10秒上限）を受ける。Discord は無音を送らないため、100ms 途切れたら無音を補う。5秒無応答や接続異常時は error ログ `voice.listener.failed` を残して閉じ、次の発話で再接続する。
- 区切りが届くと、`interrupt_model` に言い終えた確率と返事前のひとこと（「うん」「へえ」「うーん」「そっか」またはなし）を1回で尋ねる（認識モデルの句点は外し、話者名・VC の人数・直近30件の会話記録を添える。テキストモードでは会話記録を添えない）。確率 0.9 以上で即確定、0.5 以上で `turn_wait_ms`、0.5 未満で `unfinished_turn_wait_ms` 待って確定する（判定遅延・失敗時は `turn_wait_ms`）。待ち中に続きを話し始めたら確定を止め、次の区切りをつなぐ。
- `@discordjs/voice` の既知不具合で後参加時に復号失敗が続くことがあるため、5秒間どの話者も復号できなければ同じ紐づけ・モードのまま入り直す。

## 音声モードの返事・割り込み・裏との連携

- **表の返事**: `[models.voice]` へ表の指示・`LUNA.md`・`MEMORY.md`（音声モード開始時に構築）、直近10分の会話記録（最大300件をメモリ保持。ひとことだけで終わった返事は除く）、きっかけを渡し、テキスト出力と `delegate` ツールのみを使う（30秒タイムアウト・再試行なし）。区切り時点で先行生成・先読み合成を始め、ターン確定後に再生する（確定前に続きや別話者が来たら作り直す）。確定した返事は別話者の発話では捨てず、その間に確定した別話者のターンには、話し終えてから答える。
- **ひとことと文分割**: 確定時に返事の声が未合成なら、判定が選んだ事前合成済みのひとこと（短くて読み上げを断られないよう `tts_speed` によらず等速）を先に出す（表が黙る場合や発話再開時は控える）。返事は文末記号・改行（最初の区切りのみ読点も）で切り、3文字未満の短すぎる区切りは TTS 拒否を避けるため次とつなげる。読み方タグは区切りごとに引き継ぎ、タグ・`<whisper>` 内では切らない。合成は1区切り15秒タイムアウトで、失敗区切りは飛ばす。
- **割り込み判定**: 再生中、または別話者への確定した返事を用意している間に人の声を検知したら、音量を下げて続け、途中文字起こしおよび区切り確定時に `interrupt_model` で3択（割り込み・相づち・エージェント向けでない発話）を判定する（話者名・返事の相手・直近30件の会話記録を添える。3秒タイムアウト・失敗時は割り込み扱い）。割り込みなら即座に再生と表を止めて再生済み位置まで記録し、その声を次ターンに回す。それ以外は記録のみ残して音量を戻す。
- **裏への依頼と報告**: `delegate` で未送信の会話記録とともに `voice_delegation` を裏へ渡し、依頼実行中は確定発話も `voice_utterance` として渡す。裏の `voice_report` は誰も話しておらず表も待機中の時に伝え、1文も声に出さないうちに止められたら次の機会に伝え直す。音声モード終了時に未送信の会話記録があれば `voice_transcript` として裏へ渡し、記憶保存で振り返れるようにする。
- 区間ごとのレイテンシは `voice.*` の info ログへ記録する。`voice.segment.transcribed` の `behindMs` は、話し終わりの知らせが届いた時点で送信済みの音声がその終わりよりどれだけ先まで進んでいたかで、認識サーバーの遅れを表す。

## 内部設計

```text
voice_* ツール ─► VoiceChannelService ─► DiscordVoiceGateway（@discordjs/voice）
                        │  ▲                      └─ 話者ごと Opus→24kHz ─► SpeechCppListener ─► speech.cpp
                        ▼  │
                   TurnTracker（版番号管理・TurnClassifierPort）
                        │ テキストモード: voice_utterance ─► ConversationCoordinator
                        ▼ 音声モード:
                   VoiceSession ─┬─► VoiceResponder ─► ModelStream（表）
                                 ├─► InterruptJudge ─► PiVoiceClassifier（pi-ai classify）
                                 ├─► SpeechOutput ─► speech.cpp TTS ─► 再生（音量制御）
                                 └─► 裏: voice_delegation / voice_utterance / voice_transcript
```

- **音量追従と無再接続ミュート**: 再生は 20ms フレーム単位で音量を掛けて逐次 Opus 化し、先読みを2フレームに抑えることで音量変更を即座に効かせる。ミュート切替は接続を張り直さず `rejoin` で音声状態のみ送り直す。Opus 復号器で直接 24kHz モノラルへ変換し自前リサンプルを持たない。
- **VAD 優先と順序保証**: 声の合図には雑音誤検知の多い Discord 発話通知ではなく認識サーバーの検知を使う。前発話の文字起こしより先に次発話が始まっても、必ず「始まり → 文字起こし」の順に並べて受け手の誤確定を防ぐ。
- **復号失敗の自動復旧**: `@discordjs/voice` は復号失敗を `debug` ログでしか通知しないため `debug: true` で接続し、連続失敗時間からゲートウェイ内で自動再接続する（上位の紐づけ・モード状態は変えない）。
- **分類器用 `Models` の分離**: `PiVoiceClassifier` は OpenAI・TypeSafe のみ登録した専用 `Models` を使い、会話用 `/luna model` の候補に分類用モデルが混ざるのを防ぐ。
- **高速モードの付与**: `pi-ai` の `streamSimple` は `serviceTier` を通さないため、リクエストごとに `fastMode()` を評価し `onPayload` で `service_tier: "priority"` を付与する。
