# BACKLOG

2026-12-22 から、ループが作るのは実装ではなく案です。`A-NNN` が実装方式の案の題（2026-12-23 から）、`P-NNN` が画面の案の題（2026-12-23 に停止）、`R-NNN` はそれより前の実装の要件です。

要件は **GitHub Issue** で管理しています（2026-12-22 に移行）。

- 着手待ち：[ラベル `要件` + `ready` の open な Issue](https://github.com/takahiro-tanaka-job/ai-self-loop-task-list/issues?q=is%3Aissue+is%3Aopen+label%3A%E8%A6%81%E4%BB%B6+label%3Aready+sort%3Acreated-asc)（番号の小さい順に着手）
- 実装中：[ラベル `作業中`](https://github.com/takahiro-tanaka-job/ai-self-loop-task-list/issues?q=is%3Aissue+label%3A%E4%BD%9C%E6%A5%AD%E4%B8%AD)
- 見送り：[ラベル `icebox`](https://github.com/takahiro-tanaka-job/ai-self-loop-task-list/issues?q=is%3Aissue+label%3Aicebox)
- 完了：[閉じた `要件` の Issue](https://github.com/takahiro-tanaka-job/ai-self-loop-task-list/issues?q=is%3Aissue+is%3Aclosed+label%3A%E8%A6%81%E4%BB%B6)

運用ルールは [CLAUDE.md](../CLAUDE.md) の「題の管理（GitHub Issue）」を参照してください。

## 移行前に完了した要件

- Loop 0：最小カンバン（To Do / Doing / Done、追加・移動・削除、localStorage 保存）
- Loop 1：R-001 タスクのタイトルを編集できる
- Loop 2：R-002 ドラッグ＆ドロップで列を移動できる
- Loop 3：R-003 列ごとに WIP 制限を設定できる
- Loop 4：R-004 タスクに説明（詳細）を書ける
- Loop 5：R-005 削除したタスクを取り消せる（Undo）
- Loop 6：R-006 Done までのリードタイムを表示できる
