# 外部の source

GitHub・メール・RSS など Luna 本体が接続していないサービスの出来事を、別プロセスのプログラムから受け取り `triggers.toml`（[triggers.md](./triggers.md)）へ流す仕組みを定める。信頼境界の詳細は [SPEC.md](./SPEC.md#信頼境界とセキュリティ) にある。

決まった時刻の監視で1回完結する処理は `cron.toml` の `check`（[automation.md](./automation.md#事前判定コマンド)）を使い、会話や作業エージェントへ届けたい場合や複数 trigger で反応したい場合に source を使う。

## `sources.toml`

ワークスペースの `sources.toml` に書く（ファイルがなければ外部 source なし）。

```toml
[[sources]]
id = "github"
command = "python3 tools/sources/github.py"
interval_seconds = 60

[sources.events]
notification = ["repository", "reason", "subject_type", "author"]
```

- `id`: 一意な `[a-z][a-z0-9_]*`（予約語 `discord`・`home_assistant`・`luna`・`system` は不可）。
- `command`: 空白のみでないシェルコマンド（認証情報は Git 記録される `command` に書かず、外部ファイルや CLI ログインから読む）。
- `interval_seconds`: 任意（1〜86400 整数）。指定時は終了後にこの秒数待って再実行（定期実行）、省略時は常駐プロセスとして扱う。
- `events`: 1つ以上のイベント名と条件項目名リスト（書式は `id` と同じ）。イベント種別は `<id>.<イベント名>` となる。プログラム未起動時でも `triggers.toml` の誤りを検出できるよう設定側に宣言させる。

## 実行と失敗

- ワークスペースを cwd、閉じた標準入力、子プロセス向け環境変数（[SPEC.md](./SPEC.md#環境変数)）で `/bin/sh -c <command>` を実行する。同一 source を多重実行せず、実行時間上限も設けない（タイムアウトや切断検知はプログラム側の責務）。
- 非0終了・シグナル終了・起動失敗（常駐では終了コード0も含む）を失敗とし、error ログ `source.failed` を記録する。待機時間は定期実行なら `interval_seconds`、常駐なら10秒から失敗のたびに2倍（上限600秒、`interval_seconds` がそれを超える場合は延長しない）。正常終了または10分継続稼働で連続失敗数をリセットする。
- 5回連続失敗で `luna.source.failed.v1`（`subject` / `source_id` は source の `id`）を1度だけ起こす。

## 出来事の通知プロトコル

プログラムは標準出力へ1出来事1行の JSON（最大 32,000 文字、空行無視、最終行は改行なしでも終了時に処理）を書く。

- 項目: `event`（必須、`events` に宣言済み）、`subject`（必須、空白のみ不可、`cooldown_seconds` の単位）、`fields`（必須、宣言済みキーと `string | null`、省略項目は `null`、未知キーは不正）、`detail`（任意 JSON、省略時 `null`）、`occurred_at`（任意、オフセット付き ISO 8601）。
- 不正・長すぎる行は捨てて warn ログ `source.line_invalid` を記録し、プログラムは止めず次の行へ進む。stderr 末尾 2,000 文字は調査用に状態ファイルへ残す。
- 届け先には `type: "<id>.<event>"`・`source: "source/<id>"`・`data: { fields, detail }` の `LunaEvent` として渡す。
- **既読位置の管理**: Luna は通知済みを記憶しないため、プログラム側が「行を出力してから」記録する。初回は現在時刻を起点にして過去分を流さず、エージェント自身の操作による出来事も除外する。一致する trigger がない出来事は捨てる。

## 読み直し・状態・セキュリティ

- `sources.toml` の変更を監視して再起動なしで反映する（変更・削除分を SIGTERM → 5秒後 SIGKILL で停止し、変更・追加分を開始。不変分は維持。反映後に `triggers.toml` を再検証する）。不正時は直前の有効設定を維持し error ログ `source.config_invalid` を記録する。
- プログラム本体の書き換えでは常駐プロセスを自動再起動しない（状態ファイルの `pid` のプロセスグループへ SIGTERM を送って再起動させる）。
- 状態は `LUNA_HOME/state/sources.json` に書き出す（エージェントが反映確認に読む。起動時は読み戻さない）。
- 標準で動く外部 source はなく、組み込み skill `source` に GitHub 通知の見本を同梱する。Webhook を受けたい場合も認証のない `POST /events` は使わず、署名検証を行う source として書く。公開の場を読む source では書いた人を `fields` に含め、trigger の `where` で絞る。

## 内部設計

- **trigger との統一**: 検証済み行は本体の source と同じ `TriggerService.publish` へ流し、`trigger` 側は子プロセス由来かを意識しない。
- **読み落とし防止とメモリ保護**: プロセス終了ではなく標準出力の EOF を実行終了とみなすことで末尾の行を取りこぼさない。32,000 文字を超える行は上限到達時点で次の改行まで読み捨ててメモリに溜めない。
- 起動順・終了順の制約は [ARCHITECTURE.md](./ARCHITECTURE.md#起動と終了) にある。
