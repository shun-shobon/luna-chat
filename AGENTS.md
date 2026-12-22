# 作業規約 (Repository Workflow)

本書は開発時の作業規約です。機能をまたぐ外部仕様は `docs/SPEC.md`、内部設計は `docs/ARCHITECTURE.md` にあり、機能ごとの仕様と設計は `docs/` の機能別のファイル（一覧は `docs/SPEC.md` の冒頭）にあります。実装を変更した際は、ソースコードと該当するドキュメントを常に同期させてください。

## コミュニケーション

- ユーザーへの返答、コミットメッセージの件名（subject）および本文（body）は日本語で記述します。
- 仕様が不明瞭な点は実装で自己判断せず、必ずユーザーに確認してください。
- 根拠のない曖昧な選択肢を並べるのではなく、確認済みの事実と制約に基づいた具体的な推奨案を提示してください。

## 設計方針

- プロジェクト規模に応じたモジュラーヘキサゴナルアーキテクチャ、SOLID原則、DDDを適用します。
- YAGNI、KISS、DRYを重視します。
- 不要な互換処理やエイリアス、暗黙のフォールバック、デフォルト値による補完は追加しないでください。`docs/` の仕様で明記されたフォールバックやデフォルト値のみを実装します。
- モジュール間の連携は公開されたアプリケーションポートを直接呼び出し、内部イベントバスやDIフレームワークは導入しません。
- `shared` に特定の機能に依存する型を配置しないでください。

## 型安全性

- 未検証の環境変数、TOML、JSON、SDKやAPIレスポンスに対して型アサーション（`as`）を使用しないでください。
- `as unknown as` および `as any` は禁止です。
- 判別可能なUnion型、Zod、型ガードを用い、システムの外部境界でランタイムバリデーションを実施してください。
- 例外として、完全に自前で構築した送信ペイロードへの局所的な型補助のみを許容します。

## テスト方針

- 単なるカバレッジ率の向上を目的とせず、すべての状態遷移や外部との接続点における「成功・タイムアウト・不正なレスポンス・例外」を検証するテストを作成してください。
- スナップショットテストは、固定の開発者インストラクションおよび入力JSONの組み立て検証のみに限定します。
- テストは `isolate: false` で走り、同じワーカーのテストファイルがモジュールのキャッシュを共有します。`vi.mock` は使わないでください。先に読み込まれたモジュールには効かず、差し替えたモジュールが後のファイルに残ります。外部との接点は引数で渡して差し替え、アプリケーション全体を組み立てるテストでは `src/runtime/runtime-adapters.ts` の接点だけを差し替えます。
- 時間の窓に頼って状態を待たないでください。プロセス内で完結する処理は、完了のPromiseを `await` するか、偽物だけで動くなら `settleMicrotasks` で続きを進めます。ポーリングの `waitFor` は、子プロセスが書くファイルのように完了を知る手段がないものだけに使います。
- 子プロセスを待つ時間が長いテストは `describe.concurrent` で並行に走らせ、偽物と後始末を `test.extend` のfixtureでテストごとに持たせます。並行に走るテストでは `vi.fn` の呼び出し記録を検証に使わないでください。別のテストの開始時に `clearMocks` で消えます。

## 開発コマンド

```sh
mise install
pnpm install --frozen-lockfile
pnpm run dev       # ダッシュボードのフロントエンドを一度ビルドし、サーバーのソースを監視して再起動する
pnpm run dev:web   # ダッシュボードのフロントエンドをViteの開発サーバーで動かす（/api は起動中のLunaへ中継する）
```

```sh
pnpm run format:check
pnpm run lint
pnpm run knip
pnpm run typecheck
pnpm run test
pnpm run build
jactionlint
zizmor .
docker build .
```

ソースコードを変更した際は、コミット前に関連テストとすべてのクオリティゲート（CIチェック項目）を通過させてください。実装完了時にはローカルでのDockerビルドも確認します。

## GitHub Actions

- `uses:` はタグで記述し、SHAは `.github/workflows/actions.lock` で固定します。`uses:` を変更したら `gh-actions-lock`（miseで導入）を実行してロックファイルを更新してください。

## リリース

GitHub Actionsの `release` ワークフローをmainブランチから手動実行し、`patch`・`minor`・`major` を選びます。easy-releaseが最新の安定版Gitタグ（なければ `0.0.0`）から次のバージョンを計算し、`package.json` の更新と `pnpm format` の結果を含む準備PRを作ります。更新対象のファイルは `.github/easy-release.json` にあります。

準備PRをmainへマージすると、`vX.Y.Z` のタグとドラフトReleaseを作り、Linuxのamd64・arm64向けDockerイメージをビルドしてGitHub Artifact Attestationsを付けてGHCRへpushし、`latest` を更新してGitHub Releaseを公開します。通常のPR、未マージで閉じたPR、別リポジトリからのPRは公開しません。ビルドや証明の付与に失敗した場合はドラフトのまま残り、`latest` は更新されません。

準備PRの作成には、GitHubの「Settings > Actions > General > Workflow permissions」で「Allow GitHub Actions to create and approve pull requests」を有効にしておく必要があります。

## Git運用

- Conventional Commits形式（`<type>: <日本語の要約>`）を使用します。
- 3行目以降の本文に変更の具体的な背景や内容を記述してください。
- 1つのコミットには1つの目的を持たせ、ドキュメント、基盤、機能実装、カットオーバー、旧実装の削除などはコミットを分けてください。
- GPG署名を無効化しないでください。署名に失敗した場合はユーザーに報告してください。
- ユーザーによる既存の変更を勝手に上書き・リセット・チェックアウトしないでください。
