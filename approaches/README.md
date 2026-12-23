# 実装方式の案の一覧

他に依存しない小さいパーツを組み上げて、1つのアプリを作る方式の案です。1つの案を1フォルダにまとめ、`README.md` に、仕組みを提供するフレームワークと、それを使って作ったパーツ群を、コードごと載せています。

載せたコードは、Vite・TypeScript・React（React Compiler）・Zustand・Vitest の本物の版で動かして確かめています。手元で動かすときは `node scripts/try-approach.mjs approaches/001-typed-ports /tmp/try`。

| 案 | 要点 | 状態 |
| --- | --- | --- |
| [001 差し込み口の型でつなぐ](001-typed-ports/README.md) | パーツは受け取る口と出す口だけを持ち、組み立ての1ファイルだけがつなぐ。つなぎ間違いは型の間違いになる | 検討中 |
