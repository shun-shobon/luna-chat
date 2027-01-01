# オートメーション

人の入力を待たずにエージェントを動かす仕組み（ハートビート、日次整理、スケジュール実行）を定める。出来事をきっかけにする予定は [triggers.md](./triggers.md)、外部監視プログラムは [sources.md](./sources.md)、記録とゴミ箱の定期掃除の仕様は [SPEC.md](./SPEC.md) にある。

いずれもイベント実行として新しいセッションで1回実行し、完了後（バックグラウンド実行が残っていればその続きも終わった後。[tools.md](./tools.md#残っている間の待ち方)）に閉じる。各実行でエージェントが行う作業の詳細は開発者指示にある。

## ハートビート

前回の完了後、`min_interval_ms`〜`max_interval_ms` のランダム間隔で `HEARTBEAT.md` と `AGENDA.md` を読み込み、`system.heartbeat.fired.v1`（`data: { checklist, agenda }`）を実行する。どちらかが読めない場合はその回を実行せずエラーログを記録し、次回を予約する。

## 日次整理

`[memory].enabled = true` のとき、`maintenance_cron` のスケジュールで `memory_maintenance` 入力を渡して実行し、記憶・スキル・ワークスペースの整理を行う。

## スケジュール実行

`LUNA_HOME/workspace/cron.toml` を監視し、再起動なしで変更を反映する。

```toml
[[jobs]]
id = "daily-summary"
enabled = true
kind = "recurring"
cron = "0 21 * * *"
prompt = "今日の会話を確認して、必要ならDiscordへ要約を送る"

[[jobs]]
id = "one-time-reminder"
enabled = true
kind = "one_shot"
at = "2026-08-01T09:00:00+09:00"
prompt = "指定されたリマインドを実行する"
```

- 発火時刻に `system.schedule.fired.v1`（`data: { jobId, prompt, kind }`）を実行する。`one_shot` は実行開始直後に設定ファイルから削除する。
- `recurring` は前回の実行（`check` を含む）の完了を待たず独立して並行実行する。発火済みの実行は途中で `cron.toml` が変更・削除されても発火時点の定義で続く。

### 事前判定コマンド

`recurring` ジョブには任意の `check`（空白のみ不可、`one_shot` では不正）を指定できる。

- 発火時、ワークスペースを cwd、閉じた標準入力、子プロセス向け環境変数（[SPEC.md](./SPEC.md#環境変数)）で `/bin/sh -c <check>` を実行する。
- タイムアウトは 120 秒固定（超過時はプロセスグループへ SIGTERM → 5秒後に SIGKILL で失敗扱い）。
- `occurredAt` は `check` 完了時刻ではなく発火時刻とする。

| `check` の結果                              | 挙動                                                                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 終了コード 0 かつ trim 後 stdout あり       | `data.check_output` に stdout を入れて実行（32,000 文字超は先頭で切り詰め `check_output_truncated: true` を付与）         |
| 終了コード 0 かつ trim 後 stdout が空       | エージェントを起動せず info ログ `automation.schedule.check_skipped`                                                      |
| 非 0 終了・シグナル・タイムアウト・起動失敗 | エージェントを起動せず error ログ `automation.schedule.check_failed`（stderr 末尾 2,000 文字は `debug`/`trace` のみ出力） |

## 内部設計

- **アジェンダを無検証の Markdown にする理由**: `AGENDA.md` はエージェントが自由に読み書きする文書として扱うため、スキーマ検証を行わない。
- **`check` のメモリ保護と終了待ち**: 暴走した出力でメモリを枯渇させないよう、stdout は先頭・stderr は末尾を各 64,000 文字で打ち切る。`check` は発火実行の一部として追跡し、`drain` 時に実行中の `check` と後続のエージェント実行まで待機する。
- **定期掃除の共通化**: 記録の掃除とゴミ箱削除は同じ `RetentionCleaner` で起動時と一定間隔ごとに実行する（記録の掃除は `transcript_cleanup_enabled = false` の間だけ停止状態で保持し、設定変更時にすぐ再開できるようにする）。
