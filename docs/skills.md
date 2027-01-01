# スキル

特定タスクの手順書（[Agent Skills](https://agentskills.io/specification) の `SKILL.md`）を必要な時に読み込む仕組みを定める。

## 置き場所と探索

| 置き場所       | ディレクトリ                          | 用途                                                                              |
| -------------- | ------------------------------------- | --------------------------------------------------------------------------------- |
| ワークスペース | `LUNA_HOME/workspace/.agents/skills/` | エージェントが自分で作り、直す                                                    |
| ユーザー共通   | `~/.agents/skills/`                   | 同じ環境のほかのエージェントと共有する                                            |
| 組み込み       | Lunaに同梱（`src/builtin-skills/`）   | Lunaの更新で入れ替わる。`cron`・`heartbeat`・`skill-creator`・`source`・`trigger` |

同名 skill は表の上位を優先する（組み込みを上書きしたい場合は同名をワークスペースへ置く）。

- `<名前>/SKILL.md` を再帰的に探索する（直下の `.md` も説明があれば対象）。説明なし・frontmatter 不正・`disable-model-invocation: true`（手動呼出 UI がないため）は除外する。
- 読み込み問題や仕様違反は出現時に warn ログ `skill.load_problem` を1度だけ記録し、ダッシュボードへ出す。

## `luna-sessions`（一覧に載せるセッションの指定）

Agent Skills 拡張の `metadata` に `luna-sessions` を指定すると、一覧に載せるセッション種類を絞れる（省略時は `all`）。

- 値は `all`、または `conversation`（Discord/HTTP 会話）・`event`（イベント実行）・`worker`（作業エージェント）・`subagent`（`explore`/`general` 共通）の1つ以上の配列。`skills-ref` 互換のため YAML のブロック配列（`- conversation`）で書く。
- `luna-` 始まりの未知キーや不正な値は安全側で skill ごと除外し問題として通知する（タイプミスで全セッションへ露出するのを防ぐ）。
- 絞るのは一覧掲載のみであり、名前を知っていれば他セッションからも `load_skill` で読める。同名 skill は先に置き場所優先で1つに決めてから `luna-sessions` を判定する。

## 一覧の提示・`load_skill`・使用記録

- **一覧の提示**: システムプロンプト（[agent.md](./agent.md#システムプロンプト)）に名前と説明のみ載せる（本文・パスは載せない）。実行中に追加・削除・名前/説明/`luna-sessions` が変わったら次のリクエスト前に system メッセージで差し替える。
- **`load_skill`**: `{ name }` を受け、frontmatter を除いた本文と場所（`<skill name="..." location="...">` + 相対パス基準ディレクトリ）を返す。呼び出しごとに再走査するため作成した直後の skill も読め、見つからなければ読み込み問題を添えて失敗とする。
- **使用記録**: `load_skill` 成功時に `LUNA_HOME/state/skill-usage.json` の回数と最終使用時刻を更新する（`read`/シェル・再生時は数えない）。日次整理は30日未使用のワークスペース skill を `.agents/skills-archive/` へ移す。書き込み失敗時は error ログ `skill.usage_write_failed` を残し読み込み自体は成功とする（破損ファイルは上書きしない）。

## 内部設計

- **ファイル監視を持たない理由**: 監視の取りこぼしや後から作られるディレクトリ対応を避けるため、リクエスト前・`load_skill`・ダッシュボード取得のたびに pi-coding-agent の `loadSkills` で再走査する。`loadSkills` が返さない `metadata` のみ自前で frontmatter を読んで Zod 検証する。
- **同梱物の直接参照**: 組み込み skill はワークスペースへコピーせずビルド出力の隣から直接読むことで、Luna 更新時に自動で最新版が反映される。
- **汎用ツール扱いの理由**: `load_skill` の本文を JSON で包まずそのまま返し、長い結果の切り詰め対象から外すため汎用ツールとして渡す。
