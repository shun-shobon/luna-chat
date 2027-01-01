# スキル

特定の種類の仕事の手順書（[Agent Skills](https://agentskills.io/specification) の `SKILL.md`）を、エージェントが必要な時に読み込む仕組みを定める。

## 置き場所

| 置き場所       | ディレクトリ                          | 用途                                                                              |
| -------------- | ------------------------------------- | --------------------------------------------------------------------------------- |
| ワークスペース | `LUNA_HOME/workspace/.agents/skills/` | エージェントが自分で作り、直す                                                    |
| ユーザー共通   | `~/.agents/skills/`                   | 同じ環境のほかのエージェントと共有する                                            |
| 組み込み       | Lunaに同梱（`src/builtin-skills/`）   | Lunaの更新で入れ替わる。`cron`・`heartbeat`・`skill-creator`・`source`・`trigger` |

同じ名前のskillがあれば、表の上の置き場所のものだけを使う。組み込みの手順を変えたい時は、同じ名前でワークスペースに作る。

- `<名前>/SKILL.md` を再帰的に探す。置き場所の直下の `.md` も、説明があればskillとして扱う。
- 名前は `SKILL.md` の `name`（なければディレクトリ名）とする。説明がない、またはfrontmatterを読めないskillは使わない。
- `disable-model-invocation: true` のskillは使わない。Lunaには、利用者がskillを名前で呼び出す操作がないため。
- 使わなかったskillと、仕様に合わない名前などの問題は、現れた時にwarnログ `skill.load_problem` を1度だけ記録し、ダッシュボードにも示す。

## Lunaだけの指定

Agent Skillsの標準にない指定は、frontmatterの `metadata` に `luna-` で始まるキーで書く。`metadata` は、標準がクライアントごとの拡張のために用意している項目である。標準は `metadata` の値を文字列と定めているが、複数の値を読みやすく書けるよう、Lunaのキーには配列も使う。

| キー            | 値                                                                              | 省略時 |
| --------------- | ------------------------------------------------------------------------------- | ------ |
| `luna-sessions` | `all`、または `conversation`・`event`・`worker`・`subagent` を1つ以上並べた配列 | `all`  |

`luna-` で始まる知らないキーや、表に合わない値があるskillは使わず、読み込みの問題として知らせる。`metadata` がキーと値の組になっていないskillも同じ扱いとする。書き間違いを無視すると、絞ったつもりのskillがすべてのセッションの一覧に載るためである。`luna-` で始まらないキーは読まない。

### 一覧に載せるセッションの種類

`luna-sessions` は、そのskillをどの種類のセッションの一覧（「一覧の提示」の節）に載せるかを決める。

| 値             | 一覧に載せるセッション                                                                |
| -------------- | ------------------------------------------------------------------------------------- |
| `all`          | 下の4種類すべて。配列には入れない                                                     |
| `conversation` | DiscordとHTTPの会話                                                                   |
| `event`        | イベント実行（ハートビート、日次整理、スケジュール実行、HTTPのワンショット）          |
| `worker`       | 作業エージェント（[sessions.md](./sessions.md#作業エージェント)）                     |
| `subagent`     | サブエージェント（[subagents.md](./subagents.md)）。`explore` と `general` は分けない |

たとえば次のskillは、会話と作業エージェントの一覧に載り、イベント実行とサブエージェントの一覧には載らない。1種類に絞る時も配列で書く。

```markdown
---
name: video-encode
description: 動画を配信用の形式に変換し、画質と容量を確かめる手順。
metadata:
  luna-sessions:
    - conversation
    - worker
---
```

配列は上のように縦に並べて書く。`[conversation, worker]` もLunaは同じ意味で読むが、標準の検証ツール（`skills-ref`）がエラーにする。

- 決めるのは一覧に載せるかどうかだけである。載っていないセッションでも、依頼文などで名前が分かれば `load_skill` で読み込める。
- 載せていないskillがあることは、一覧では知らせない。
- Assistの会話は `load_skill` を持たないため、`all` や `conversation` でも一覧を載せない。
- 同じ名前のskillは、先に置き場所の順で1つに決め、その後で種類を見る。ワークスペースの `cron` を `worker` に絞ると、会話の一覧には組み込みの `cron` も載らない。

## 一覧の提示

そのセッションの種類に載せるskillの名前と説明を、システムプロンプトに載せる（[agent.md](./agent.md#システムプロンプト)）。本文とパスは載せない。

セッションを開いた後に、追加・削除や名前・説明・`luna-sessions` の変更でそのセッションの一覧が変われば、次のモデルへのリクエストの前に、新しい一覧の全体を会話の途中のsystemメッセージとして渡す。実行の途中でも届く。本文だけの変更では渡さない。

## `load_skill`

`load_skill` は `{ name: string }` を受け取り、frontmatterを除いた `SKILL.md` の本文と、その場所を返す。

```text
<skill name="transit" location="/home/luna/.luna/workspace/.agents/skills/transit/SKILL.md">
Paths in this skill are relative to /home/luna/.luna/workspace/.agents/skills/transit.

<本文>
</skill>
```

- 呼ばれるたびに置き場所を読み直すため、一覧が届く前に作ったskillも読み込める。
- 名前が見つからなければツールの失敗とし、その時点の読み込みの問題を添える。

## 使用記録

`load_skill` が成功するたびに、`LUNA_HOME/state/skill-usage.json` のskill名ごとの回数（`uses`）と最終使用時刻（`lastUsedAt`）を更新する。`read` やシェルで `SKILL.md` を開いても数えない。再生での読み込みも数えない。

日次整理は、この記録で30日使われていないワークスペースのskillを見つけ、`.agents/skills-archive/` へ移す（[automation.md](./automation.md#日次整理)）。

記録の失敗はエラーログ `skill.usage_write_failed` に残し、読み込みは成功として続ける。壊れた記録は上書きしない。

## 内部設計

```text
SkillCatalog（3つの置き場所を読む）
   ├─ scan ─► formatSkillList（種類で絞る）─► promptSections().skills ─► PiAgentSession が差分を system メッセージにする
   ├─ scan ─► load_skill─► SkillLibrary.recordLoaded ─► SkillUsageStore
   └─ scan ─► SkillLibrary.status（使用記録と合わせる）─► ダッシュボード
```

- 探索と検証は pi-coding-agent の `loadSkills` を使う。ファイル監視は持たず、リクエストの前・`load_skill`・ダッシュボードの取得のたびに読み直す。監視の取りこぼしや、監視対象のディレクトリが後から作られる場合の扱いを持たずに済むため。
- `loadSkills` は `metadata` を返さないため、`SkillCatalog` が採用されたskillのfrontmatterを読み、`luna-` のキーをZodで検証する。
- `Skill` は一覧に載せる種類（`sessions`）を必ず持ち、省略と `all` は読み込む時に4種類すべてへ直す。`scan` は種類で絞らずに返す。`load_skill` とダッシュボードには全件が要るためである。
- 種類には `AgentSessionSpec.kind`（`AgentSessionKind`）を使う。再生は `conversation` として扱う。
- 組み込みのskillは、ビルドで `src/builtin-skills/` を `dist/builtin-skills/` に写し、エントリポイントの隣から読む。ワークスペースへは写さないため、更新がそのまま反映される。
- `load_skill` は汎用ツールとしてセッションへ渡す。本文をJSONに包まずに返し、長い結果の保存の対象からも外すため。
