---
name: heartbeat
description: ユーザーが定期確認、能動的なチェック、時刻を厳密に指定しない繰り返し作業を依頼したときに、HEARTBEAT.mdを運用する手順。
---

# ハートビートの運用

`HEARTBEAT.md` には、次のハートビートで確認する短いチェックリストを記載する。実行間隔は `LUNA_HOME/config.toml` の `[heartbeat]` でランダムに決まるため、正確な実行時刻は保証されない。

1. 依頼内容を `HEARTBEAT.md` の簡潔な項目として追記または更新する。
2. Discord へ連絡する項目には、必要なチャンネルやユーザーの ID を含める。
3. 使い分け: 正確な時刻に実行する仕事は `cron.toml`、出来事をきっかけに動かす予定は `triggers.toml`、続けたいことや約束は `AGENDA.md` に書く。
