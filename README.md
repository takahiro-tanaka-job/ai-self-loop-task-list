# AI Self-Loop Kanban

AI が自分で要件を出し、実装し、レビューして次の要件を出す「拡張的な自己要求ループ」で進化し続けるカンバン型タスク管理 SPA です。

## 技術スタック

- Vite / TypeScript
- React + React Compiler（`babel-plugin-react-compiler`）
- Zustand（`persist` で localStorage に保存）
- Vitest（ユニット）/ Playwright（E2E）
- GitHub Pages（`main` ブランチの `docs/` フォルダから配信）

## 開発

```sh
npm install
npm run dev        # 開発サーバー
npm test           # Vitest
npm run test:e2e   # Playwright（本番ビルドを preview して検証）
npm run build      # 型チェック + docs/ へビルド
```

ループの進め方は [CLAUDE.md](CLAUDE.md)、要件一覧は [GitHub Issue](https://github.com/takahiro-tanaka-job/ai-self-loop-task-list/issues?q=is%3Aissue+label%3A%E8%A6%81%E4%BB%B6)、記録は [loop/LOG.md](loop/LOG.md) にあります。

`docs/` はビルド成果物ですが、GitHub Pages 配信のためコミットします。ソースを変えたら `npm run build` して `docs/` も一緒にコミットしてください（CI で差分を検査します）。
