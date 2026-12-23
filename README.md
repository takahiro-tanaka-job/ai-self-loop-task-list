# AI Self-Loop タスク管理の案

AI が自分で題を出し、案を作り、見直して次の題を出す「拡張的な自己要求ループ」で、大規模なウォーターフォール開発で使うタスク管理の画面とデータ構造の案を作り続けるリポジトリです。

- 案の一覧：[proposals/README.md](proposals/README.md)（1つの案が1フォルダ。解説は md。画面は draw.io で直せる SVG で、解説の中に画像として出る）
- データ構造：案ごとに、その案で使う項目だけを、案の `README.md` の「データ構造」に書く
- ループの進め方：[CLAUDE.md](CLAUDE.md)
- 題の一覧：[GitHub Issue](https://github.com/takahiro-tanaka-job/ai-self-loop-task-list/issues?q=is%3Aissue+label%3A%E8%A6%81%E4%BB%B6)
- これまでの記録：[loop/LOG.md](loop/LOG.md)

以前はカンバン型タスク管理のアプリを実装していました。2026-12-22 に実装コードを削除し、案を作り続ける形に変えています。以前のコードは Git の履歴にあります。
