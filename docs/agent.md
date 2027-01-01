# エージェントの実行基盤

エージェントのセッションの実行・モデル提供元・システムプロンプト・圧縮・記録と再開・認証と使用枠・再生を定める。セッションに渡すツールは [tools.md](./tools.md) にある。

## モデルの提供元

実行には pi（`@earendil-works/pi-agent-core`・`@earendil-works/pi-ai`）を使い、`[models]`（[SPEC.md](./SPEC.md#configtoml)）ごとに次の3つの提供元から選べる。

- `openai-codex`: ChatGPTのサブスクリプション（OAuth）。高速モード（[voice.md](./voice.md)）の対象はこの提供元のみ。
- `claude-code`: Claudeのサブスクリプション（Pro・Max）を Claude Code CLI 経由で利用。5.6系モデルには Claude Code 2.1.354 以降を使う（それより古い版は最大出力が 32,000 トークンに下がる）。
- `antigravity`: GoogleのAntigravityアカウントを Antigravity CLI（`agy`）経由で利用。モデルは `gemini-4-neon`（有料プランのみ）と `gemini-4-hydrogen`。推論強度は `low`・`medium`・`high`・`xhigh` のみ。

## システムプロンプト

セッションを開くたびに、固定の開発者指示、skill一覧（[skills.md](./skills.md)）、`LUNA.md`、`MEMORY.md` の順で連結して組み立てる。

- 作業エージェントとサブエージェントには `LUNA.md` と `MEMORY.md` を含めない。Assistの会話には skill一覧の代わりに家の一覧（[home-assistant.md](./home-assistant.md#家の一覧)）を含める。
- プロンプトキャッシュを次セッションでも使えるよう、セッション固有の文（一時ディレクトリのパス等）はシステムプロンプトに入れない。
- 実行中に変わった skill一覧は、キャッシュを保つため先頭を書き換えず会話末尾の system メッセージで差し替える。`LUNA.md`・`MEMORY.md` は開いた時点の版のままにし、会話への変化は `memory_changed` で渡す（[SPEC.md](./SPEC.md#記憶ファイルの変化)）。
- skill本文・日次記憶・トピック記憶は事前読み込みせず、必要な時にエージェント自身が読む。
- 開発者指示は区分ごとに固定し、名前・人格・性別に触れない（それらは `LUNA.md` のみで決める）。

## 実行と失敗

- 各リクエストに `request_timeout_ms` を適用する。
- 一時的な失敗（HTTP 5xx、接続障害、タイムアウト）は 15秒・60秒・180秒待って最大3回、同じセッションの続きから再実行する。待機中に届いた割り込み入力は再実行の前に入る。
- 使用枠の上限到達（HTTP 429 の `usage_limit_reached`、`claude-code` の超過課金拒否）、認証失敗、その他のエラーは再実行しない。
- 成功応答に提供元の障害診断情報（WebSocket→SSEフォールバック等）が付いていれば warn ログ `agent.pi.provider_diagnostic` に記録する。
- 会話の長さが基準を超えたら次のリクエスト前に圧縮する。文脈長超過で断られた時は圧縮して1回だけ送り直し、それでも断られたら失敗とする。

## 会話の圧縮

長くなった会話の古い部分をそのセッション自身のモデルに要約させ、引き継ぎに置き換えて続ける。

### 圧縮の基準と要約の生成

- 最後に成功した応答の総トークン数（入力＋キャッシュ読込/書込＋出力）が `文脈長 - max(文脈長の10%, 33000)` を超えたら、次のリクエスト前に圧縮する。圧縮後は次の応答が成功するまで再判定しない。
- 送り済みのシステムプロンプト・ツール・会話をそのまま送り、末尾に要約指示を足す（プロンプトキャッシュを利用するため、会話を文字列化・切り詰めしない）。ツール結果が未読なら、そのツール呼び出しの直前までを要約対象とする。
- 要約でツール呼び出し・空本文・途中切れが返った場合は一時的な失敗と同じ間隔で再試行し、作れなければ実行を失敗にする。文脈長に収まらない場合は古い方から落として要約させる。
- 要約待機中に届いた入力は圧縮後に渡す。待機中の状態は `compacting` とする。

### 圧縮後に送る構成

1. システムプロンプト
2. 引き継ぎ：要約、置き換えた範囲の入力原文（初回入力は合計30000文字まで、以降の入力は新しい方から合計20000文字・1件4000文字超は中略、`worker_board`・`background_exit`・`subagent_status` は除外）、記録ファイルのパスと参照上の注意
3. 直近約20000トークン分の原文（未読の入力・ツール結果は上限を超えても必ず残す）

2回目以降は前回の引き継ぎを含めて要約し直し、入力原文はセッション先頭からの元の入力で作り直す。

## 記録と再開

セッションは `LUNA_HOME/sessions/<YYYY-MM-DD>/<セッションID>.jsonl`（開いた日のローカル日付）に1行ずつ追記して記録する。

- 記録内の PNG・JPEG・WebP・GIF 画像は `LUNA_HOME/sessions/blobs/<SHA-256先頭2文字>/<ハッシュ>.<拡張子>` へ分離保存し、記録には参照を書く（PNG は小さくなる場合のみ品質80の WebP に変換、他形式はそのまま）。非対応形式は記録へ直接書く。
- 起動時および `transcript_cleanup_interval_ms` ごとに、最終更新から `transcript_retention_ms`（既定7日）を過ぎた記録・空の日付ディレクトリ・未参照の期限切れ画像を削除する（`transcript_cleanup_enabled = false` で無効化）。
- 閉じたセッションはID指定で記録から開き直せる（再起動後のDiscord会話と、停止後の作業エージェントで使用。イベント実行とサブエージェントは復元しない）。
- 開き直し時はシステムプロンプト・ツール・モデルを最新のものに差し替え、会話と最後の圧縮要約を復元する。エラー終了応答と末尾の中断・結果未返却のツール呼び出しは除く。参照画像が欠けていたり形式不正の行があれば失敗とする。

## 認証と使用枠

- **ChatGPT (`openai-codex`)**: `luna-chat login`（デバイスコード方式）で `LUNA_HOME/auth/credentials.json`（0600）へ保存する。トークンは期限5分前から自動更新し、失敗時は再試行せずダッシュボードに再ログイン必要を表示する。
- **Claude Code (`claude-code`)**: `CLAUDE_CONFIG_DIR=$LUNA_HOME/claude-code claude auth login` でログインする（シェルの `claude` とは分離）。`ANTHROPIC_API_KEY` は渡さず、認証・接続先を差し替える環境変数（`ANTHROPIC_AUTH_TOKEN`・`ANTHROPIC_BASE_URL`・Bedrock/Vertex/Foundry）があれば実行を失敗にする。超過課金（usage credits）に回された応答や拒否も失敗にして停止する。
- **Antigravity (`antigravity`)**: `agy acp --login --gemini-dir "$LUNA_HOME/antigravity"` でログインする（シェルの `agy` とは分離）。中継以外へ経路を変える環境変数（`AGY_LLM_GATEWAY_*`・`AGY_ACP_ENABLE_GATEWAY_AUTH`・`AGY_ADC_AUTH`・`GEMINI_API_KEY`・`GOOGLE_GEMINI_BASE_URL`）や設定（`settings.json` の `modelProvider`、`oauth-personal` 以外の認証状態）があれば起動せず失敗にする。未文書API（Cloud Code Assist `v1internal`）に依存するため、agyの自動更新は止めて運用する。
- **使用枠**: 起動時と以後10分ごとに3提供元を独立して取得し、ダッシュボードに表示する（生成は行わない）。`openai-codex` は `LUNA_HOME/state/usage.json` にも書き出す。CLI未導入・未ログイン・枠なしアカウントはエラーではなく理由として表示する。

## 再生

`luna-chat replay --scenes <file> --out <ディレクトリ> <名前>=<ディレクトリ>...` は、記録した入力場面を異なる `LUNA.md`・`MEMORY.md` の組で再生し、振る舞いを比較する。

- 場面ファイルは `{ id, note?, inputs: [{ kind, text }] }[]` のJSON。モデルは `[models.conversation]` を使用する。
- 読み取り専用のツール（`read`・`view_image`・`web_run`・`load_skill`）のみ実実行し、外部へ作用するツール（Discord投稿、セッション操作、シェル、ファイル編集、画像生成、サブエージェント等）は呼び出しを記録して成功を返す（`session_list`・Discord履歴読み取りは空、`session_show` は失敗）。Home Assistant・待機・ボイスチャンネルのツールは渡さない。
- 1場面あたりツール呼び出し12回で打ち切り、出力先に `results.json`・無作為並び替えの `blind.json`・対応表 `blind-key.json` を書く。再生の会話記録は本物の記録と混ぜないため一時ディレクトリに書いて終了時に削除する。

## 内部設計

### CLIプロセスの使い回しと準備

`claude-code` と `antigravity` は、起動・履歴再生の待ち時間を減らすため `ProcessPool` で子プロセスを常駐管理する（5分アイドルまたは失敗時に破棄）。

- `claude-code`: セッションIDごとに保持（待機上限4）。直線的な続きのみ再利用し、ツール呼び出し後は inert MCP の拒否が隠れた履歴に残るため破棄してツールの実行中に次プロセスへ先読み再生する。
- `antigravity`: 起動条件（実行ファイル・データディレクトリ・上流・モデル・環境変数）ごとに常駐し、要求ごとに `session/new` で新セッションを作る。
- 事前準備（`prepareRequest`）は Assist 聞き取り開始時・音声モードの表・Claude Code ツール実行中に使い、モデルへの生成は送らない。

### 中継アーキテクチャ（Claude Code / Antigravity）

```text
PiAgentSession ─► cli provider ─► CLI子プロセス（claude -p / agy acp）
                                      │ ローカル中継（ループバック・1ターン1要求）
                                      ▼
                                  上流 API（履歴・指示・ツールは Luna のものに置換）
                                  └─► CLI にはツール実行させず、応答は Luna が処理
```

- **Claude Code**: ループバック中継（`TurnRelay`）で1ターン1要求に限り、ツールは常に拒否を返す inert MCP として見せることでツール実行を Luna 側へ限定する。圧縮・再開による思考ブロック不整合は `drop_block` で外し、CLI側の送信前トークン見積もり制限は `CLAUDE_CODE_BLOCKING_LIMIT_OVERRIDE` で無効化してAPI判定に任せる。
- **Antigravity**: 空の一時ディレクトリで `agy acp` を起動し、ローカル中継（`AntigravityRelay`）が `streamGenerateContent` の中身を pi の文脈に差し替えて上流へ転送する。`agy` 側には関数呼び出しを含まない固定応答のみを返してツール実行を遮断し、ACP の権限/FS/端末要求や想定外通知は即座に違反として停止する。

### 圧縮・記録・再試行の設計判断

- **圧縮のトークン見積もり**: `pi-coding-agent` の `estimateTokens` は日本語で実際の半分以下になるため、提供元の実測トークン数との比を掛けて補正する。また `pi-coding-agent` 標準の要約は会話を文字列化してツール結果を切り詰めるため使わず、セッションと同じリクエスト形式で要約させる。
- **記録の削除判定**: 長時間開くセッションは開始日のファイルに追記し続けるため、ディレクトリの日付ではなくファイルの更新時刻で期限を判定する。
- **失敗分類**: pi のエラー文字列だけでは原因を区別できないため、HTTPステータスとプロバイダ生イベントを別経路で収集して分類する。
- **音声モードの表（`ModelStreamPort`）**: 記録・圧縮・再試行を持たない1リクエスト単位のストリーム口を別に用意する。
