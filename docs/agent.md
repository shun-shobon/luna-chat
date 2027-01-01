# エージェントの実行基盤

エージェントのセッションを開いて実行する仕組み（モデルの提供元、システムプロンプト、再試行と圧縮、認証と使用枠、再生）を定める。セッションに渡すツールは [tools.md](./tools.md) にある。

## モデルの提供元

エージェントは、Lunaのプロセス内でpi（`@earendil-works/pi-agent-core` と `@earendil-works/pi-ai`）を使って実行する。モデルの提供元は次の3つで、`[models]` ごとに選べる。

- `openai-codex`: ChatGPTのサブスクリプションをOAuthで使う。
- `claude-code`: Claudeのサブスクリプション（Pro・Max）を、Claude Code CLI を通して使う。モデルは `claude-fable-5-2`・`claude-opus-5-6`・`claude-opus-5-5`・`claude-sonnet-5-6`・`claude-sonnet-5-5`・`claude-haiku-5-5`。5.6 のモデルには Claude Code 2.1.354 以降を使う（それより古い版は最大出力を 32,000 トークンに下げて送る）。
- `antigravity`: GoogleのAntigravityのアカウントを、Antigravity CLI（`agy`）を通して使う。モデルは `gemini-4-neon`（Google AI Pro・Ultraの有料プランだけ）と `gemini-4-hydrogen`（無料のアカウントでも使える）で、推論強度は `low`・`medium`・`high`・`xhigh` のいずれか（`off`・`minimal` は選べない）。

`antigravity` のモデルは、たとえば次のように選ぶ。

```toml
[models.conversation]
model = "antigravity/gemini-4-hydrogen"
thinking = "high"

[models.worker.choices.heavy]
model = "antigravity/gemini-4-neon"
thinking = "xhigh"
description = "Hard work that needs deep reasoning, such as complex implementation, debugging, or design."
```

会話・イベント実行は、それぞれ `[models]` で指定したモデルと推論強度を使う。会話は `/luna model` でセッションごとに変更できる。作業エージェントは `session_start` で選んだもの（[sessions.md](./sessions.md)）、サブエージェントは種類ごとの `[models.subagent.*]`（[subagents.md](./subagents.md)）、音声モードの返事とAssistの会話は `[models.voice]` を使う。

## システムプロンプト

エージェントのセッションを開くたびに、固定の開発者指示、skill一覧（[skills.md](./skills.md)）、`LUNA.md` と `MEMORY.md` の全文をこの順に連結してシステムプロンプトとする。

- 作業エージェントとサブエージェントは `LUNA.md` と `MEMORY.md` を読み込まず、作業に必要な時に自分で読む。
- Assistの会話にはskill一覧を入れず、末尾に家の一覧を入れる（[home-assistant.md](./home-assistant.md#家の一覧)）。使うツールがないためである。
- セッションごとに変わる文は入れない。同じ区分の次のセッションでも、ここまでのプロンプトキャッシュを使えるようにするためである。
- 開いた後に変わったskill一覧は、会話の途中のsystemメッセージで渡し直す。`LUNA.md` と `MEMORY.md` は開いた時の版のままとし、会話セッションへは `memory_changed` で変化を渡す（[SPEC.md](./SPEC.md)）。
- skillの本文、日次記憶 `memory/YYYY-MM-DD.md`、トピック記憶 `memory/topics/*.md` は事前に読み込まず、エージェントが必要な時に読む。
- 開発者指示は実行元の区分（[tools.md](./tools.md)）ごとに固定で、`src/runtime/session-instructions.ts` が組み立てる。会話とイベント実行で指示を分け、その区分に渡すツールの使い方だけを書く。Home Assistantの接続や `[voice]` を設定した場合は、その使い方を加える。
- 開発者指示はエージェントを二人称で指し、名前・人格・性別に触れない。名前と人格は `LUNA.md` だけで決まり、利用者やエージェントが書き換えれば次のセッションから変わる。

## 実行と失敗

- モデルへの各リクエストには `request_timeout_ms` を適用する。
- 一時的な失敗（HTTP 5xx、接続の失敗・切断、タイムアウト）は、15秒・60秒・180秒待って最大3回、同じセッションの続きから再実行する。待機中に届いた割り込み入力は、再実行の前に入る。使用枠の上限到達（HTTP 429 の `usage_limit_reached`、`claude-code` の超過課金の拒否）、認証の失敗、それ以外の失敗は再実行しない。
- 成功した応答に提供元の障害の診断情報（WebSocketが使えずSSEで送り直した等）が付いていたら、warnログ `agent.pi.provider_diagnostic` に種類・詳細・エラーメッセージを記録する。障害を伴わない診断情報（`claude-code` の再生用の状態や使用枠の状態）は記録しない。
- 会話の長さが基準を超えたら、次のリクエストを送る前に圧縮する（「会話の圧縮」）。文脈長の超過で断られた時は、圧縮して1回だけ送り直し、それでも断られたら失敗とする。
- セッションの記録は [SPEC.md](./SPEC.md) の「記録の保持」のとおり追記する。

## 会話の圧縮

長くなった会話の古い部分を、そのセッションのモデルが書いた要約に置き換えて続ける。要約だけでは依頼の条件や細部が落ちるため、受け取った入力の原文と、全文を調べ直すための記録の場所を添える。

### 圧縮する時

最後に成功した応答の入力と出力のトークン数の和が、モデルの文脈長から「文脈長の10%と33000トークンの大きい方」を引いた値を超えたら、次のリクエストを送る前に圧縮する。文脈長が1Mのモデルでは900000、272000のモデルでは239000トークンが基準になる。入力にはキャッシュから読んだ分と書いた分を含め、提供元が応答に付けた値をそのまま使う。

判定は実行の始めだけでなく、ツールを呼びながら続ける作業の途中でも、モデルへのリクエストのたびに行う。圧縮の後は同じ実行のまま作業を続ける。

応答の後に加わった入力とツールの結果は数えず、引いておいた分で受ける。圧縮した後は、次の応答が成功するまで判定しない。

### 要約の作り方

- セッションと同じモデルと推論強度に、それまで送っていたシステムプロンプト・ツール・会話をそのまま送り、末尾に要約の指示を足す。会話を文字列に直したり、ツールの結果を切り詰めたりしない。送り済みの部分はプロンプトキャッシュから読まれる。
- 要約するのは最後に成功した応答までとする。その応答がツールを呼んでいて、結果をモデルがまだ読んでいなければ、その応答の前までとする。
- 要約には次のことを書かせる。頼まれたことと条件、決めたこととその理由、済んだこと（外部への送信や変更を含む）、残っていることと次にすること、失敗したことと直し方、調べて分かったこと、関わったファイルの絶対パス、会話の相手との約束や話の流れ、使っているskillの名前、動いているバックグラウンド実行（サブエージェントを含む）と作業エージェントのID。
- ツールは呼ばせない。ツールを呼んだ応答、本文のない応答、途中で切れた応答は要約として使わず、一時的な失敗と同じ間隔と回数でやり直す。それ以外の失敗の扱いは通常のリクエストと同じで、要約を作れなければ実行を失敗とする。
- 文脈長の小さいモデルへ変えた後など、会話と要約が文脈長に収まらない時は、収まるまで会話を古い方から除いて要約させる。

要約を待つ間に届いた入力は、圧縮の後に渡す。待っている間のセッションの状態は `compacting` とする。

### 圧縮の後に送るもの

次の順に送る。

1. システムプロンプト。
2. 引き継ぎ。次のものを含める。
   - 要約。
   - 置き換えた部分にある入力の原文。セッションの最初の入力は合計30000文字まで、それより後の入力は新しい方から合計20000文字まで載せる。後の入力は1件4000文字を超えたら、先頭と末尾を残して中間を省き、省いた文字数を添える。`worker_board`・`background_exit`・`subagent_status` は載せない。
   - 記録ファイルの絶対パスと、形式と調べ方。
   - 引き継ぎは過去の記録で新しい入力ではないこと、細部が要る時は答えたり動いたりする前に記録で確かめること、ファイルや外部の状態は今のものを優先すること、skillの手順が要る時は読み直すこと。
3. 直近の約20000トークン分のメッセージの原文。モデルがまだ読んでいない入力とツールの結果は、この量を超えても必ず原文で残す。

2回目以降は、前回の引き継ぎとその後の会話を要約させ、引き継ぎを新しいものに置き換える。入力の原文は要約から写さず、毎回セッションの先頭からの元の入力で作り直す。

## 記録からの再開

閉じたセッションを、セッションIDを指定して記録から開き直せる。停止した作業エージェントを続ける時（[sessions.md](./sessions.md)）と、再起動の後にDiscordの会話を続ける時（[SPEC.md](./SPEC.md#再起動をまたぐ会話)）に使う。

- 記録は `LUNA_HOME/sessions/` の日付のディレクトリから `<セッションID>.jsonl` を探す。見つからなければ再開できない。同じIDのセッションが開いている場合、記録が読めない場合、形式に合わない行がある場合は再開の失敗とする。
- システムプロンプト・ツール・モデルは開き直す時に渡したものを使い、記録からは会話（入力、モデルの応答、ツールの結果、途中のsystemメッセージ）と最後の圧縮の位置・要約を戻し、引き継ぎはそこから作り直す。要約のない圧縮の記録は、形式に合わない行として扱う。参照で書かれた画像は、保存した画像を読み込んで戻す（WebPに変換したものは、見た時のPNGではなくWebPになる）。参照先の画像がなければ再開の失敗とする。エラーで終わった応答は戻さない。開き直す時点で記録の末尾にある、中断した応答（中断で終わった応答と、結果のないツール呼び出しを含む応答以降）も戻さない。
- 開き直したセッションは元と同じセッションIDを使い、同じ記録ファイルに追記を続ける。

## 認証と使用枠

- ChatGPTの資格情報は `LUNA_HOME/auth/credentials.json`（ディレクトリは0700、ファイルは0600）に保存する。`luna-chat login` を実行すると、デバイスコード方式でログインして保存する。表示されたコードを任意の端末のブラウザで入力する。
- アクセストークンは期限の5分前からリクエストの直前に更新する。更新に失敗した実行は再試行せずに失敗とし、エラーログを記録する。次に実行が成功するまで、ダッシュボードに再ログインが必要であることを示す。
- 使用枠は `openai-codex`・`claude-code`・`antigravity` のそれぞれについて、起動時と、前回の取得が終わってから10分ごとに取得し、ダッシュボードに表示する。どの取得もモデルの生成を伴わない。取得は提供元ごとに独立させ、1つの失敗をほかへ広げない。失敗したらwarnログ `agent.usage_fetch_failed` を記録し、最後に取得できた値に失敗の内容を添えて残す。
- `claude-code`・`antigravity` のCLIが未インストールか未ログインのとき、またはプランの枠がないアカウントのときは、失敗ではなく、その理由を表示する。
- `openai-codex` の使用枠は `LUNA_HOME/state/usage.json` にも書き出す。書き出す内容は `UsageSnapshot`（取得時刻、プラン、limitごとのprimary・secondaryウィンドウの使用率・長さ・リセット時刻）とする。
- `claude-code` は、Lunaのプロセスと同じユーザーで `claude`（Claude Code CLI）がPATHにあることを前提とする。Claude Codeの設定ディレクトリには `LUNA_HOME/claude-code` を使い（`CLAUDE_CONFIG_DIR`）、ログインは `CLAUDE_CONFIG_DIR=$LUNA_HOME/claude-code claude auth login` で行う。エージェントがシェルから使う `claude` には渡さず、そちらは通常の設定ディレクトリを使う。資格情報はClaude Codeが持ち、Lunaは読まない。`ANTHROPIC_API_KEY` はClaude Codeへ渡さず、認証や接続先を差し替える環境変数（`ANTHROPIC_AUTH_TOKEN`・`ANTHROPIC_BASE_URL`・Bedrock・Vertex・Foundry）があればリクエストを失敗とする。未インストール・未ログインもその実行の失敗とし、ダッシュボードの認証状態（ChatGPTのもの）は変えない。
- `claude-code` の応答がプランの枠ではなく超過課金（usage credits）に回されたら、その実行を失敗にして以後のリクエストを止める。Anthropicが超過課金を求めて拒否した場合も同じ。高速モード（[voice.md](./voice.md)）は `openai-codex` だけが対象である。
- `antigravity` は、Lunaのプロセスと同じユーザーで `agy`（Antigravity CLI）がPATHにあることを前提とする。動作は agy 1.5.17 で確認した。agyのデータディレクトリには `LUNA_HOME/antigravity` を使い（`--gemini-dir`。agyの設定・ログイン・ログ・会話の記録がすべてこの下に入る）、ログインは `agy acp --login --gemini-dir "$LUNA_HOME/antigravity"` で行う。表示されたURLをブラウザで開いてGoogleでログインし、認証後のページのURLか認可コードを貼る。エージェントがシェルから使う `agy` は通常のデータディレクトリ（`~/.gemini`）を使い、Lunaのものと混ざらない。資格情報はagyが持ち、Lunaは読まない。
- `antigravity` は、agy自身のGoogleのログインだけを使う。agyが生成を中継以外へ送る設定があれば、agyを起動せずにその実行を失敗にする。対象は、空でない値の環境変数 `AGY_LLM_GATEWAY_*`（企業のモデルゲートウェイ）・`AGY_ACP_ENABLE_GATEWAY_AUTH`・`AGY_ADC_AUTH`・`GEMINI_API_KEY`・`GOOGLE_GEMINI_BASE_URL` と、`LUNA_HOME/antigravity` の中の設定（`antigravity-cli/settings.json` の `modelProvider`、`antigravity-cli/cache/acp-auth-state.json` に保存された `oauth-personal` 以外の認証方法）である。どちらも黙って取り除いたり別の認証へ切り替えたりはしない。
- `antigravity` の未インストール、未ログイン、そのアカウントで使えないモデル（無料のアカウントの `gemini-4-neon` など）は、その実行の失敗とし、ダッシュボードの認証状態（ChatGPTのもの）は変えない。リクエストはAntigravityのアカウントの枠で送られ、上限に達したときのHTTP 429は使用枠の上限到達として扱う。
- `antigravity` は、agyがモデルとの通信に使う未文書のAPI（Cloud Code Assist の `v1internal`）の形に依存する。agyの更新でこの形が変わると、Lunaは要求を送らずに失敗する。agyの自動更新は止めて起動し、agyを更新したら実際に会話して動作を確かめる。agyの要求の中身をLunaのものに置き換えるこの使い方を、GoogleがAntigravityの利用として認めているかは確認していない。

## 再生

`luna-chat replay --scenes <file> --out <ディレクトリ> <名前>=<ディレクトリ>...` は、記録した入力を会話の指示で再生し、指示の違いによる振る舞いを比べる。エージェントが自分の人格や記憶の変更案を確かめるのにも使う。

- 場面ファイルはJSONの配列で、各場面は `{ id, note?, inputs: [{ kind, text }] }`。`inputs` は会話の記録の `luna_input` と同じ形で、1回の実行に渡す入力の列とする。
- 位置引数の指示の組（`<名前>=<ディレクトリ>`）ごとに、そのディレクトリの `LUNA.md` と `MEMORY.md` を、Discordの会話と同じ開発者指示と、会話に載せるskillの現在の一覧に連結してシステムプロンプトとする。指示の組は1つ以上、名前は重複不可。
- モデルは `[models.conversation]`、リクエストのタイムアウトは `request_timeout_ms` を使う。資格情報は通常の実行と同じものを使う。
- ツールはDiscordの会話と同じものを渡すが、外へ作用させない。Discordへの投稿・編集・削除・リアクション、`session_message`・`session_start`・`session_stop`・`subagent` は呼び出しを記録して成功を返す。`session_list` は記録して空の一覧を返し、`session_show` は記録して失敗を返す。Home Assistantのツールは渡さない。`exec_command`・`write_stdin`・`stop_background`・`edit`・`write`・`image_gen` は実行せずに記録して成功を返す。`read`・`view_image`・`web_run` は実際に実行する。Discordの履歴の読み取りは空を返す。
- 1つの場面でツール呼び出しが12回に達したら、その場面の実行を打ち切る。
- 出力先に、全結果の `results.json`（場面・指示の組・終了状態・ツール呼び出しの列）、場面ごとに候補の並びを無作為に入れ替えて A, B… と名付けた `blind.json`、その対応の `blind-key.json` を書く。再生の会話記録は残さない。

## 内部設計

### セッション

- `PiAgentRuntime` は `AgentRuntimePort` を実装し、`open(spec)` と `restore(spec, sessionId)` ごとに pi の `Agent` を作る。pi-ai の `Models`（提供元と資格情報ストア）は全セッションで共有する。
- `sessionId`（openai-codex の `prompt_cache_key` と WebSocket の接続キー）はセッションごとに固定し、キャッシュを効かせる。

### CLIのプロセスの使い回しと準備

`claude-code` と `antigravity` は、CLIの子プロセスを通してモデルを使う。起動を待たせないため、どちらも `ProcessPool`（`adapters/outbound/pi/cli/process-pool.ts`）にプロセスを置き、次のリクエストで使い回す。

| 提供元        | 置き場のキー                                   | プロセスが受けられるリクエスト                       |
| ------------- | ---------------------------------------------- | ---------------------------------------------------- |
| `claude-code` | セッションID。待機させておくのは4つまで        | 起動の条件が同じで、流し終えた会話のすぐ次に来るもの |
| `antigravity` | 起動の条件（実行ファイル、モデル、環境変数等） | 起動の条件が同じものすべて                           |

- キーごとにプロセスを1つ持ち、リクエストを1つずつ順に通す。待っている間の中断は、そのリクエストだけを終える。
- リクエストが失敗したら、そのプロセスは捨てる。5分使われなかったプロセスと、待機の上限を超えた分（最後に使ってから長いもの）も片付ける。
- 先に用意する時も、キーを専有する。次のリクエストは用意が終わるのを待ち、そのプロセスで始まる。用意の失敗は報告せず、次のリクエストが自分で起動して、同じ失敗を報告する。
- セッションを閉じると、そのキーの枠を閉じる。使用中や用意の途中のプロセスも残さない。

先に用意する口は `prepareRequest(model, context, options)` の1つで、`context` は次のリクエストより前の会話とする。モデルへのリクエストは送らず、記録にも残さない。

- `AgentSession.prepare()` は、ここまでの会話を渡す。Assistの聞き取りが始まった時に使う（[home-assistant.md](./home-assistant.md#聞き取りの間の準備)）。実行中と閉じた後は何もしない。
- 音声モードの表（`PiModelStreams`）は、毎回独立したリクエストを送るため、`claude-code` ではリクエストごとにセッションIDを分け、今のリクエストが流れている間に、空の会話で次の分を用意する。
- `claude-code` は、応答がツール呼び出しで終わった時も、ツールの実行中に自分で次の分を用意する。
- `openai-codex` は何もしない。

短縮できるのはプロセスの起動と履歴の再生の時間だけである。提供元の側のプロンプトキャッシュは、実際にリクエストを送るまで作られない。

### 失敗と再試行

- pi の Agent は自動では再試行せず、既定ではタイムアウトも持たない。`streamFn` を包んで `request_timeout_ms` と `maxRetries: 0` を渡す。
- 失敗の種類は、pi のエラー文字列ではなく、レスポンスのHTTPステータスとプロバイダの生のイベントで判定する。一時的な失敗は、エラーで終わったアシスタントメッセージを記録から外して `continue()` で再開する。待機中の steer はキューに残る。

### システムプロンプトの区画

- `AgentSessionSpec` は、固定の `systemPrompt` と、名前付きの区画を返す `promptSections()`（`skills`・`luna`・`memory`）を持つ。アダプターは先頭の system メッセージの `sections` に区画を入れる。
- `run` の開始時と、同じ実行の次のリクエストの前に `promptSections()` を呼び直し、会話に積まれた system メッセージから求めた今の区画と比べる。変わった区画だけを持つ system メッセージを会話の末尾に足す。先頭を書き換えないのは、そこまでのプロンプトキャッシュを保つため。
- 途中の system メッセージを受け付けないモデルには、pi-ai と各アダプターが、先頭の system メッセージへまとめ直して送る。
- 開き直した会話には前回の差し替えが残っているため、最初の `run` で今の区画との差を渡し直す。

### 圧縮と記録

- 圧縮は `prepareRequest` で行う。要約の依頼はセッションの `streamFn` と同じ `sessionId` で送り、`agent.state.messages` にも `message` の記録にも加えない。pi-coding-agent の要約は、会話を文字列に直してツールの結果を2000文字に切り詰めるため使わない。
- 文脈長の超過は pi-ai の `isContextOverflow` で見分ける。
- 直近に残す量と、要約の依頼が文脈長に収まるかは、pi-coding-agent の `estimateTokens` に「提供元が返したトークン数と見積もりの比」を掛けて量る。`estimateTokens` は4文字を1トークンと数え、日本語では実際の半分以下になる。
- 要約の依頼の失敗は `prepareRequest` の例外として pi がエラーの応答に変えるため、通常のリクエストと同じ分類と再試行に乗る。
- 圧縮した時点の最後の応答を覚え、次の応答が成功するまで判定しない。開き直した時は、圧縮の記録より前にある最後の応答から戻す。
- 圧縮の記録（`compaction`）には、切り口の位置、要約、圧縮前のトークン数、要約に使ったモデルとトークン数を書く。
- 圧縮の切り口は pi-coding-agent の `findCutPoint` で選び、引き継ぎと合わせてアダプターが保持する。`transformContext` で毎回のリクエストを「システム → 引き継ぎ → 切り口以降」に置き換え、記録（`agent.state.messages`）は書き換えない。
- 記録は `message_end` ごとにJSONLへ追記する。先頭の system メッセージは `message_end` で出ないため、開いた時点で書く。
- 記録の削除は、長く開いているセッションが開いた日のファイルに追記し続けるため、日付ではなく更新時刻で判断する。
- 記録からの再開は、記録を先頭から読んで `agent.state.messages` を組み立て直す。開いていた時と同じく、エラーで終わった応答は除き、開き直しの印（`session_restore`）の時点で末尾の中断した応答を除く。圧縮の記録の `firstKeptIndex` は開いていた時の `agent.state.messages` の位置なので、同じ規則で組み立てれば同じメッセージを指す。先頭の system メッセージは開き直す時の新しいものに置き換える。
- 開き直したセッションは同じIDで `Agent` を作り、`sessionId` も変えない。記録には `session_restore` の行と新しい先頭の system メッセージを追記する。

### 認証と使用枠

- 資格情報は自前の `CredentialStore`（ファイル、0600、一時ファイルからの rename、プロバイダごとの直列化）に保存する。トークンの更新は pi-ai がリクエストの直前に行う。
- ChatGPTのバックエンド（`wham/usage`、`codex/alpha/search`、`codex/images/generations`）は、同じ資格情報で直接呼ぶ。

### Claude Code プロバイダ

```text
PiAgentSession ─► Models.streamSimple ─► claude-code provider
                                            │ 履歴を stream-json のフレームにして stdin へ
                                            ▼
                                   claude -p（子プロセス, --max-turns 1）
                                            │ ANTHROPIC_BASE_URL=ループバックの中継
                                            ▼
                                   TurnRelay ─► api.anthropic.com（1ターンに1リクエストだけ通す）
                                            │ SSE をそのまま捕まえて pi のイベントへ
                                            ▼
                                   AssistantMessage（ツール呼び出しは Luna が実行）
```

- `adapters/outbound/pi/claude-code/` は earendil-works/pi-claude-code（d5b5e04、MIT、`LICENSE` を同梱）の移植である。npm に公開されておらず、Git からの導入はしない方針のため取り込んだ。上流の修正を手で追えるよう、構造と関数名は上流に合わせてある。上流から外したのは Windows 対応、`PI_CLAUDE_CODE_*` の環境変数、モデルの探索、超過課金を許す設定。
- `CLAUDE_CONFIG_DIR` はプロセスの環境変数に入れず、ログイン状態の確認とリクエストの子プロセスにだけ重ねる。シェルのツールの子プロセスへ伝えないため。
- Claude Code にはツールを実行させない。ツールの一覧は、呼ばれても拒否だけを返す MCP サーバーとして見せ、モデルが出したツール呼び出しは中継で捕まえた応答から取り出す。MCP サーバーはバンドル後に `import.meta.url` からファイルを探せないため、文字列で持って一時ディレクトリへ書き出して起動する。
- 中継は Claude Code が足した user メッセージのリマインダを捨て、pi の履歴の内容で組み直す。履歴と合わなければ推測で送らずに失敗にする。
- Claude Code が画像と文書の合計サイズの上限で古い画像を間引いた要求（`[media removed: request limit.` の注記がある要求）では、間引かれた画像を履歴から戻さず、注記に置き換わった画像は注記のまま、跡なく消えた画像は落として送る。
- 同じセッションの直線的な続き（直前の応答にツール呼び出しがない）は、起動済みのプロセスに新しい入力だけを書く。それ以外は新しいプロセスで履歴全体を再生する。プロセスは起動から5分で入れ替える。
- 応答がツール呼び出しで終わったら、そのプロセスは捨て（inert MCP の拒否が Claude Code の隠れた履歴に残るため）、ツールの実行中に新しいプロセスを起動してその応答までの履歴を流しておく。次の要求は、ツール結果を書くだけで受ける。縮まる待ち時間は、プロセスの起動と履歴の再生がツールの実行と重なった分だけである。
- 応答のネイティブの内容（署名付きの思考を含む）は assistant メッセージの diagnostics（`claude-code.native-assistant.v1`）に載せ、次の再生で使う。そのぶんセッションの記録が大きくなる。
- モデルの一覧は静的で、pi-ai の anthropic のカタログから写し、料金は0にする。文脈長（1M）と最大出力（128K）は、Max のアカウントで Claude Code が報告する値と一致する。
- 署名付きの思考は、書かれた時点のシステムプロンプト・ツール・履歴と結び付いており、それらが変わった履歴で送り返すと API が 400 で拒む（5.6 と Fable 5.2 は全アカウントが対象）。Luna は圧縮で古い部分を引き継ぎに置き換え、再開でシステムプロンプトを新しくするため、`thinking.block_binding.prefix_mismatch_behavior` を `drop_block` にし、合わなくなった思考だけを API に外させて続ける。外された思考は応答の `input_transformations` に載る。
- 文脈長の上限は API の拒否だけで判定し、Claude Code の送信前の判定は `CLAUDE_CODE_BLOCKING_LIMIT_OVERRIDE` で外す。履歴を流し込んだプロセスは使用量を知らず、思考の本文などのバイト数を3で割って見積もるため、英語の思考が多い履歴では実際の約2倍になり、1M に届く前に「Prompt is too long」で止まる（2026-12 に本番で実測 49万トークンで発生）。
- 使用枠は、使い捨ての `claude -p` に stream-json の制御要求 `get_usage` を送って読む（Agent SDK の `SDKControlGetUsageResponse`。実験的な形とされている）。Claude Code が自分のログインで問い合わせ、5時間・週・モデルごとの週の枠を返す。
- `rate_limit_event` の `isUsingOverage` が立った応答と、超過課金を求める拒否は「Claude Code billing」で始まるエラーにし、`classifyAgentError` が `usage_limit` に分類する。

### Antigravity プロバイダ

```text
PiAgentSession ─► Models.streamSimple ─► antigravity provider
                                            │ ACP（起動時に initialize、要求ごとに session/new → set_config_option → session/prompt）
                                            ▼
                                   agy acp（常駐する子プロセス, 起動条件ごとに1つ, 空の一時ディレクトリ）
                                            │ --cloud_code_endpoint=ループバックの中継
                                            ▼
                                   AntigravityRelay ─► daily-cloudcode-pa.googleapis.com
                                            │ 生成要求の中身を pi の文脈に置き換え、上流の SSE を pi のイベントへ
                                            │ agy には関数呼び出しを含まない固定の応答だけを返す
                                            ▼
                                   AssistantMessage（ツール呼び出しは Luna が実行）
```

- `agy acp` は、起動の条件（agyの実行ファイル、`--gemini-dir`、上流、モデル、agyに渡す環境変数のすべて）が同じリクエストのあいだで、専用の中継と一時ディレクトリとともに常駐させて使い回す。最初のセッションを作るまでの起動に agy 1.5.17 で約2秒かかり、2つ目以降の `session/new` は約0.01秒で済むため、ツールを往復するたびに起動し直さない。`initialize` は起動時に一度だけ送り、リクエストごとに `session/new` で新しいセッションを作る。前のリクエストの履歴はagyのセッションに持ち越さない。
- 同じ常駐プロセスへのリクエストは、到着順に1つずつ通す。時間切れは、プロセスを使い始めてから数える。前のリクエストが長い生成を流している間に、待っているリクエストを時間切れにしないため。
- リクエストは、上流の生成が終わり、かつagyが固定の応答を読み終えて `session/prompt` に答えたところで終える。それまでは次のセッションへ進めない。agyが初期化で `agentCapabilities.sessionCapabilities.close` を示したときだけ、終えたセッションを `session/close` で閉じる。示さなければ閉じずに次の `session/new` へ進む。
- 失敗したリクエスト（中断と時間切れ、agyの終了、ACPや中継での違反、上流のエラーを含む）のあとは、そのプロセスをプロセスグループごと止め、中継と一時ディレクトリを片付ける。次のリクエストで起動し直す。リクエストの合間に違反や終了が起きたときも同じように片付ける。待機中の常駐プロセスはLunaのプロセスの終了を妨げず、Lunaのプロセスが終わるときにプロセスグループごと止める。
- 引数は `--gemini-dir LUNA_HOME/antigravity`、`--cloud_code_endpoint <中継>`、`--include-default-customizations=false`、`--disable-telemetry` で、環境変数に `AGY_CLI_DISABLE_AUTO_UPDATE=true` を足す。作業ディレクトリは空の一時ディレクトリにし、ワークスペースのファイルをagyに読ませない。
- ACPでは `fs`・`terminal` の能力を宣言しない。`session/set_config_option` でモデル（`gemini-4-hydrogen` など）と推論強度（`thought_level`）を選び、agyが報告した値が選んだものと違えば失敗にする。`session/prompt` には固定の短い文を送る。この文は中継が捨てるので、モデルには届かない。
- 中継はループバックで待ち受け、URLにランダムな接頭辞を付ける。`Origin` の付いた要求、接頭辞の違う要求、POST以外は404で断る。agyが起動時に呼ぶ `v1internal` のメソッド（`loadCodeAssist`・`fetchUserInfo`・`fetchAvailableModels`・`fetchAdminControls`・`retrieveUserQuotaSummary`・`listExperiments`）だけを、そのまま上流へ通す。それ以外のメソッドは失敗にする。転送するヘッダーは `authorization`・`content-type`・`user-agent`（起動時のメソッドでは `accept-encoding` も）だけで、値は記録しない。要求の本文は16MiBまでで、圧縮された本文は断る。
- `streamGenerateContent` の要求は `requestType` で分ける。`checkpoint`（agyが会話の題名などに使う補助の生成）は上流へ送らず、固定の応答を返す。`agent` は最初の1回だけ上流へ送り、2回目以降（agyの再試行や続き）は送らない。送る前に、`labels.cascade_id` が今のリクエストの `session/new` のセッションID、`model` が選んだCLIのスラッグと一致することを確かめる。セッションの照合は重複の判定より先に行い、遅れて届いた前のセッションの生成や、リクエストの合間に届いた生成は、今のリクエストへ流さずに失敗にする。補助の生成の数と重複の数はリクエストごとに数え直す。元の要求からは `project`・`requestId`・`model`・`userAgent`・`requestType` と `request.sessionId`・`request.labels` だけを残し、`contents`・`systemInstruction`・`tools`・`toolConfig`・`generationConfig` はpiの文脈から作り直す。agyの組み込みのシステムプロンプトとツールはモデルに届かない。それ以外の `requestType` は失敗にする。
- agyへの応答は、上流の結果にかかわらず、関数呼び出しを含まない固定のSTOPだけにする。agyにはモデルの応答が一切届かないので、agyが実行できるツール呼び出しは生まれない。これがツールをLunaだけが実行することの根拠である。加えて、agyからの権限の要求（`cancelled` で答える）、`fs`・`terminal` などの要求、ツールの呼び出しの通知、固定の応答以外の本文の通知が届いたら、異常として止める。本文の通知は、今のリクエストの `session/new` で得たセッションごとに組み立てて照合し、別のセッションの通知を混ぜない。それ以外の（未知や終えた）セッションの本文の通知も照合は省かず、組み立てずに1通ずつ固定の応答と照らし合わせる。
- 推論強度は、CLIのスラッグの末尾と `thinkingConfig.thinkingLevel` の組で送る。agy 1.5.17 が送る値に合わせ、`low` は `-low` と `"LOW"`、`medium` は `-medium` と `"MEDIUM"`、`high` は `-high` と `"HIGH"`、`xhigh` は `-xhigh` と数値の `100` にする。`maxOutputTokens` はpi-aiのGoogleの提供元と同じく、要求の上限をモデルの文脈長に収めた値にする。
- 履歴とツールは、pi-aiの `google-shared` の `convertMessages`・`convertTools` でGeminiの形にする。これらはAPIが `google-generative-ai` のモデルとメッセージだけを扱い、同じAPI・提供元・モデルのassistantメッセージに限って思考の署名を残す。そのため、このプロバイダのモデルとassistantメッセージはAPIの名前だけを読み替えて渡し、同じモデルの応答の署名（ツール呼び出し・本文・思考）を次の要求に戻す。別のモデルの応答の署名は落とす。ツールの結果の画像は `functionResponse` の中に入れる。
- ツールの入力スキーマは `parametersJsonSchema` としてそのまま送る。Geminiは、オブジェクトの値が自分自身を参照するスキーマ（`z.json()` などが作る `$ref` のループ）を含む要求を、HTTP 400で丸ごと拒否する。そのため、どのツールの入力スキーマにも自分を参照する定義を使わない。任意のJSONを受ける引数は `z.record(z.string(), z.unknown())` などで受け、`parseInput` で検証する。
- 上流のSSEは1行ずつ読み、`data:` 以外の行、検証できない行、本文・思考・関数呼び出しのどれでもない部品は失敗にする。関数呼び出しのIDが無い・重複する、宣言していないツールの名前は失敗にする。停止理由の無いまま終わった応答、途中で切れた応答は、部分的な成功にせず失敗にする。上流がHTTP 200以外を返したら、その状態を `onResponse` で渡し（`classifyAgentError` が429を使用枠の上限、401を認証の失敗、5xxを一時的な失敗に分ける）、本文のエラーの説明を添えて失敗にする。
- 中断と時間切れ（`request_timeout_ms` の間、中継に要求も上流の応答の続きも届かない）では、そのリクエストを失敗にしてagyを止めて片付ける。
- 起動の前に、生成の経路を変える環境変数と設定を調べて、あれば起動しない（外部仕様は「認証と使用枠」）。agyが見つからない場合も、経路を変える設定があればその拒否を先に報告する。常駐プロセスを使い回すときも、プロセスを専有するたびに設定を読み直し、経路を変える設定があればそのリクエストを失敗にして常駐プロセスを捨てる。環境変数は起動の条件に含めるので、違う環境変数のリクエストが既存のプロセスを使うことはない。環境変数は agy 1.5.17 のバイナリと同梱の changelog で確かめたものだけを対象にする。`AGY_LLM_GATEWAY_URL` があると、agyはGoogleにログインしていなくても `session/new` に成功し、ゲートウェイへ接続することを実機で確かめた。設定は資格情報を含まない2つのファイルだけを読み、ログインの情報（`antigravity-oauth-token`）は読まない。ACPの `authenticate` で認証方法を毎回選び直す方法は、未ログインで画面のある環境ではagyがブラウザを開こうとするので採らない。
- ログインの確認（`checkAuth`）も、同じ中継を通してagyを起動し、`session/new` が成功するか（未ログインなら `-32000`）で判断する。生成は送らない。確認には常駐プロセスを使わず、確認のたびに起動して止める。
- 使用枠は、ログインの確認と同じくagyを起動して `session/new` まで進め、agyが問い合わせる `retrieveUserQuotaSummary` の応答を中継で読む。グループごとに5時間・週などの残量が返る。中継が読めるよう、この応答だけは圧縮させない。この問い合わせの失敗は、生成の失敗にしない。`agy usage` は `--gemini-dir` を受け付けず、Lunaとは別のログインの枠を返し得るため使わない。
- モデルの一覧は静的で、料金は0にする。Hydrogenの文脈長（1048576）と最大出力（262144）は、agy 1.5.17 の `fetchAvailableModels` とACPの `usage_update` が報告する値である。Neonの文脈長（524288）は公式の値で、最大出力は無料のアカウントの `fetchAvailableModels` がNeonに示す値（262144）である。NeonのCLIのスラッグ（`gemini-4-neon-low` から `-xhigh`）は公式のheadlessの説明に載っているが、有料のアカウントでの動作は実機で確かめていない。
- agyは会話の記録を `LUNA_HOME/antigravity` に残す。中身は固定の文と固定の応答だけで、Lunaの会話の内容は入らない。

### モデルの応答のストリーム

`ModelStreamPort` は、システムプロンプトとツールの定義を固定した `ModelStream` を開き、1つの user 文ごとに本文の差分とツール呼び出しを流す。ツールは実行せず、記録・圧縮・再試行もしない。音声モードの表が使う。

### 再生

- `luna-chat replay` は、常駐プロセスとは別のプロセスで `PiAgentRuntime` を作り、場面ごと・指示の組ごとにセッションを開いて閉じる。会話の開発者指示は常駐側と同じものを使う。
- Lunaのツールは本物の定義を、ポートだけ記録用の偽物に差し替えて組み立てる。
- 記録は一時ディレクトリへ書き、終了時に消す。本物の会話記録に混ぜると、エージェントが次に記録を見直す時に再生を本物の会話と取り違えるため。
