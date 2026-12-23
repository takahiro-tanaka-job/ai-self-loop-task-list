# 001 引数と戻り値の型でつなぐ

## 狙い

ロジックを関数、UI を Presentational コンポーネントとして作り、1つのファイルで依存性注入（DI）して組み立てるアーキテクチャです。

- **構成**：非UI のパーツは、依存を引数で受け取り、読み取り専用の store とアクションを返すファクトリー関数。UI のパーツは、Props だけの Presentational コンポーネント
- **状態の持ち方**：`saved-value` が Zustand の store を作り、読み取り専用の `Value` と setter に分けて返す。派生状態も `Value` として計算する
- **データフロー**：store → 派生状態 → Props → UI → コールバック → アクション → store の単方向
- **依存の向き**：パーツどうしは import しない。`assemble.ts`（Composition Root）だけが全体を知り、パーツの戻り値を、別のパーツの引数や Props に渡す
- **トレードオフ**：データの流れを1ファイルで追え、渡し間違いは型エラーになる。一方、パーツを追加するたびに `assemble.ts` を直し、1件の更新で全件の派生状態を再計算する

## 全体の形

```mermaid
flowchart TB
  subgraph A["組み立て（assemble.ts）"]
    direction LR
    W["どの戻り値を、どの引数・Props に渡すか"]
  end
  subgraph P["パーツ群（parts/）"]
    direction LR
    L["非UI のパーツ<br/>引数 → 戻り値 の関数"]
    V["UI のパーツ<br/>ふつうの React コンポーネント"]
  end
  subgraph F["共通ライブラリ（library/）"]
    direction LR
    VAL["value.ts<br/>読み取り専用の値 Value"]
    APP["app.ts<br/>登録・接続・図の出力"]
  end
  A --> P
  A --> APP
  L --> VAL
  APP --> VAL
  VAL --> Z["Zustand"]
```

決まりは3つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. 依存するものは、全部引数か Props で受け取る。`localStorage` のような外部の依存も同じ。
3. パーツをつなぐのは `assemble.ts` だけ。

| 登場するもの | 形 | 知っているもの |
| --- | --- | --- |
| 非UI のパーツ | `(引数) => 戻り値` の関数。戻り値は、値とメソッドのオブジェクト | `Value`（読み取りと購読だけができる store）だけ |
| UI のパーツ | ふつうの React コンポーネント。Props で受け取り、操作は `onMove` のようなコールバックで知らせる | React だけ。共通ライブラリも知らない |
| 組み立て | パーツを登録し、戻り値を別のパーツの引数や Props に渡す `assemble.ts` | 全部のパーツ |

Zustand を import するのは共通ライブラリだけです。パーツは、状態が Zustand で動いていることを知りません。

共通の「タスク」の型も置きません。どのパーツも、自分が使うプロパティだけを自分のファイルに書きます。TypeScript は形が合えばつなげるので、`title` を使わない「下の件数」は `title` を知らないまま、`title` を持つタスクを受け取れます。

## 共通ライブラリ

2ファイル、合わせて115行です。

**`library/value.ts`** Zustand の store を、読み取り専用の `Value` と、更新する関数に分ける

```ts
import { createStore, type StoreApi } from 'zustand/vanilla'

/** 読み取り専用の store。読むことと購読だけができ、更新はできない。 */
export type Value<T> = Pick<StoreApi<T>, 'getState' | 'getInitialState' | 'subscribe'>

/** 値と、それを書き換える関数を作る。 */
export const state = <T>(first: T): { value: Value<T>; set: (next: T) => void } => {
  const store = createStore<T>(() => first)
  return { value: store, set: (next) => store.setState(next, true) }
}

/** ほかの値から計算する値（派生状態）。元の値が変わったときだけ再計算する。 */
export const derive = <From extends unknown[], T>(
  sources: { [I in keyof From]: Value<From[I]> },
  make: (...now: From) => T,
): Value<T> => {
  let last: { from: unknown[]; made: T } | undefined
  const getState = () => {
    const from = sources.map((s) => s.getState())
    if (!last || from.some((v, i) => !Object.is(v, last?.from[i]))) {
      last = { from, made: make(...(from as From)) }
    }
    return last.made
  }
  return {
    getState,
    getInitialState: getState,
    subscribe: (tell) => {
      let before = getState()
      const stops = sources.map((s) =>
        s.subscribe(() => {
          const now = getState()
          if (Object.is(now, before)) return
          const old = before
          before = now
          tell(now, old)
        }),
      )
      return () => stops.forEach((stop) => stop())
    },
  }
}
```

**`library/app.ts`** パーツを登録し、引数と Props に値を渡し、依存関係を記録する

```ts
import { createElement, type ComponentType } from 'react'
import { useStore } from 'zustand'
import { derive, type Value } from './value'

/** Props に渡せるのは、値そのものか、その型の Value。 */
type Wires<Props> = { [K in keyof Props]?: Props[K] | Value<Props[K]> }
/** コンポーネントにない Props を渡したら、型エラーにする。 */
type OnlyKnown<Props, W> = { [K in Exclude<keyof W, keyof Props>]: never }

const isValue = (x: unknown): x is Value<unknown> =>
  typeof x === 'object' && x !== null && 'getState' in x && 'subscribe' in x
const canTrace = (x: unknown): x is object =>
  (typeof x === 'object' && x !== null) || typeof x === 'function'

export const createApp = () => {
  const names = new Set<string>()
  const origin = new WeakMap<object, string>()
  const wires: { from: string; to: string; port: string }[] = []

  const connect = (name: string, needs: object) => {
    if (names.has(name)) throw new Error(`「${name}」という名前は、もう使っている`)
    names.add(name)
    for (const [port, given] of Object.entries(needs)) {
      const from = canTrace(given) ? origin.get(given) : undefined
      if (from) wires.push({ from, to: name, port })
    }
  }

  return {
    /** 非UI のパーツを登録する。 */
    use: <Needs extends object, Gives extends object>(
      name: string,
      part: (needs: Needs) => Gives,
      needs: NoInfer<Needs>,
    ): Gives => {
      connect(name, needs)
      const gives = part(needs)
      for (const given of Object.values(gives)) if (canTrace(given)) origin.set(given, name)
      return gives
    },

    /** UI のパーツを登録する。ここで渡さなかった Props は、使う側が渡す Props として残る。 */
    show: <Props extends object, W extends Wires<Props>>(
      name: string,
      View: ComponentType<Props>,
      needs: W & OnlyKnown<Props, W>,
    ): ComponentType<Omit<Props, keyof W>> => {
      connect(name, needs)
      const ports = Object.keys(needs)
      const sources = Object.values(needs).map((given) =>
        isValue(given) ? given : { getState: () => given, getInitialState: () => given, subscribe: () => () => {} },
      )
      const wired = derive(sources, (...now) => Object.fromEntries(ports.map((port, i) => [port, now[i]])))
      const Connected = (open: Omit<Props, keyof W>) => {
        const given = useStore(wired)
        return createElement(View, { ...open, ...given } as unknown as Props)
      }
      Connected.displayName = name
      origin.set(Connected, name)
      return Connected
    },

    /** 依存関係を、Mermaid の図にする。 */
    diagram: (): string => {
      const ids = new Map([...names].map((name, i) => [name, `p${i + 1}`]))
      return [
        'flowchart LR',
        ...[...ids].map(([name, id]) => `  ${id}["${name}"]`),
        ...wires.map((w) => `  ${ids.get(w.from)} -->|${w.port}| ${ids.get(w.to)}`),
      ].join('\n')
    },
  }
}
```

`use` は、パーツの関数を呼んで結果を返すだけです。後に登録したパーツは、先に登録したパーツの戻り値しか使えないので、循環する依存は書けません。

`show` は、Props に `Value` を渡すと購読し、いまの値を Props に入れます。値が変わればコンポーネントを再レンダリングします。Props は部分適用できます。渡さなかった Props は、戻り値のコンポーネントの必須の Props になります。下の組み立てでは、内側のボードの `rootId` を渡さずにおき、外側のボードがカードごとに渡しています。

## パーツ群

8個です。非UI のものが5個、UI のものが3個。

| パーツ | 引数（UI は Props） | 戻り値 |
| --- | --- | --- |
| `saved-value` 状態の永続化 | `key` `first` `storage` | `value` `set` |
| `move-branch` 枝を動かすアクション | `items` `save` | `move` |
| `count-below` 下の件数を数える | `items` | `counts` |
| `branch-rows` 枝を行に並べる | `items` `counts` | `rows` |
| `status-columns` 状態の列に分ける | `items` `counts` | `columnsOf` |
| `BranchList` 枝の一覧 | `rows` `pickedId` `onPick` | （UI） |
| `Board` 列とカード | `rootId` `columnsOf` `onMove` `Inside` | （UI） |
| `TwoPanes` 左右に並べる | `Left` `Right` | （UI） |

### 種類ごとの仕様書

パーツは、役割で5種類に分かれます。種類ごとに代表を1つ選び、仕様書を1ファイルずつ書きました。

| 種類 | 役割 | 代表の仕様書 | 同じ種類のパーツ |
| --- | --- | --- | --- |
| 状態（永続化） | state を持ち、`localStorage` に保存する | [saved-value](specs/saved-value.md) | （これだけ） |
| アクション | state を更新する | [move-branch](specs/move-branch.md) | （これだけ） |
| 派生状態 | ほかの state から計算する | [count-below](specs/count-below.md) | `branch-rows` `status-columns` |
| Presentational コンポーネント | Props を表示し、操作をコールバックで知らせる | [Board](specs/board.md) | `BranchList` |
| レイアウトコンポーネント | 子コンポーネントの配置を決める | [TwoPanes](specs/two-panes.md) | （これだけ） |

### 非UI のパーツ

**`parts/saved-value.ts`**

```ts
import { state } from '../library/value'

type Needs<T> = { key: string; first: T; storage: Pick<Storage, 'getItem' | 'setItem'> }

export const savedValue = <T>({ key, first, storage }: Needs<T>) => {
  const text = storage.getItem(key)
  const { value, set } = state<T>(text === null ? first : JSON.parse(text))
  value.subscribe((now) => storage.setItem(key, JSON.stringify(now)))
  return { value, set }
}
```

**`parts/move-branch.ts`**

```ts
import type { Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }
type Needs<T extends Item> = { items: Value<T[]>; save: (next: T[]) => void }

export const moveBranch = <T extends Item>({ items, save }: Needs<T>) => {
  const move = (id: string, to: Status) => {
    const all = items.getState()
    const parents = new Set(all.map((t) => t.parentId))
    const branch = new Set([id])
    // 親は子より前に並んでいる
    for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
    const leaves = all.filter((t) => branch.has(t.id) && !parents.has(t.id))
    // 上位を「進行中」にしても、済んだ作業は戻さない
    const keepDone = to === 'doing' && leaves.some((t) => t.status !== 'done')
    const moving = new Set(leaves.filter((t) => !(keepDone && t.status === 'done')).map((t) => t.id))
    save(all.map((t) => (moving.has(t.id) ? { ...t, status: to } : t)))
  }
  return { move }
}
```

**`parts/count-below.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; status: 'todo' | 'doing' | 'done' }
type Count = { todo: number; doing: number; done: number }

export const countBelow = ({ items }: { items: Value<Item[]> }) => {
  const counts = derive([items], (all) => {
    const parents = new Set(all.map((t) => t.parentId))
    const byId = new Map<string, Count>(all.map((t) => [t.id, { todo: 0, doing: 0, done: 0 }]))
    // 親は子より前に並んでいるので、後ろから足し上げる
    for (const t of all.toReversed()) {
      const own = byId.get(t.id)!
      if (!parents.has(t.id)) own[t.status] = 1
      const above = t.parentId === null ? undefined : byId.get(t.parentId)
      if (above) for (const s of ['todo', 'doing', 'done'] as const) above[s] += own[s]
    }
    return byId
  })
  return { counts }
}
```

**`parts/branch-rows.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }
type Needs = { items: Value<Item[]>; counts: Value<Map<string, Count>> }

export const branchRows = ({ items, counts }: Needs) => {
  const rows = derive([items, counts], (all, byId) => {
    const parents = new Set(all.map((t) => t.parentId))
    const depth = new Map<string | null, number>([[null, -1]])
    for (const t of all) depth.set(t.id, (depth.get(t.parentId) ?? -1) + 1)
    return all
      .filter((t) => parents.has(t.id))
      .map((t) => {
        const c = byId.get(t.id)!
        return { id: t.id, title: t.title, depth: depth.get(t.id)!, done: c.done, total: c.todo + c.doing + c.done }
      })
  })
  return { rows }
}
```

**`parts/status-columns.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }
type Needs = { items: Value<Item[]>; counts: Value<Map<string, Count>> }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

export const statusColumns = ({ items, counts }: Needs) => {
  const columnsOf = derive([items, counts], (all, byId) => {
    const children = Map.groupBy(all, (t) => t.parentId)
    return (rootId: string) => {
      const cards = (children.get(rootId) ?? []).map((t) => {
        const c = byId.get(t.id)!
        const total = c.todo + c.doing + c.done
        const status = c.done === total ? 'done' : c.todo === total ? 'todo' : 'doing'
        const upper = children.has(t.id)
        return { id: t.id, title: t.title, note: upper ? `${c.done} / ${total}` : '', upper, status }
      })
      return (['todo', 'doing', 'done'] as const).map((id) => ({
        id,
        label: LABELS[id],
        cards: cards.filter((card) => card.status === id),
      }))
    }
  })
  return { columnsOf }
}
```

### UI のパーツ

**`parts/BranchList.tsx`**

```tsx
type Row = { id: string; title: string; depth: number; done: number; total: number }
type Props = { rows: Row[]; pickedId: string; onPick: (id: string) => void }

export const BranchList = ({ rows, pickedId, onPick }: Props) => {
  return (
    <nav aria-label="上位のタスク">
      {rows.map((row) => (
        <button
          key={row.id}
          aria-pressed={row.id === pickedId}
          onClick={() => onPick(row.id)}
          style={{ display: 'block', width: '100%', textAlign: 'left', paddingLeft: 8 + row.depth * 16 }}
        >
          {row.title} {row.done} / {row.total}
        </button>
      ))}
    </nav>
  )
}
```

**`parts/Board.tsx`**

```tsx
import type { ComponentType } from 'react'

type Card = { id: string; title: string; note: string; upper: boolean }
type Column<Id extends string> = { id: Id; label: string; cards: Card[] }
type Props<Id extends string> = {
  rootId: string
  columnsOf: (rootId: string) => Column<Id>[]
  onMove: (cardId: string, to: Id) => void
  /** 上位のカードの中に出すもの。渡さなければ何も出ない。 */
  Inside?: ComponentType<{ rootId: string }>
}

export const Board = <Id extends string>({ rootId, columnsOf, onMove, Inside }: Props<Id>) => {
  const columns = columnsOf(rootId)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8 }}>
      {columns.map((column) => (
        <section key={column.id} aria-label={column.label} style={{ background: '#eef1f5', padding: 8 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>
            {column.label} {column.cards.length}
          </h3>
          {column.cards.map((card) => (
            <article key={card.id} aria-label={card.title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
              {card.title} {card.note}
              <div>
                {columns
                  .filter((to) => to.id !== column.id)
                  .map((to) => (
                    <button key={to.id} aria-label={`${card.title}を${to.label}へ`} onClick={() => onMove(card.id, to.id)}>
                      {to.label}へ
                    </button>
                  ))}
              </div>
              {card.upper && Inside && <Inside rootId={card.id} />}
            </article>
          ))}
        </section>
      ))}
    </div>
  )
}
```

**`parts/TwoPanes.tsx`**

```tsx
import type { ComponentType } from 'react'

export const TwoPanes = ({ Left, Right }: { Left: ComponentType; Right: ComponentType }) => {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
      <Left />
      <Right />
    </div>
  )
}
```

## 組み立て

アプリの全体は、この1ファイルを読めば分かります。`saved-value` はタスクと選んだ枝の2か所、`Board` は外側と内側の2か所で使っています。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

export const assemble = (first: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // UI。同じ Board を、外側と内側の2か所で使う
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move })
  const Outside = app.show('外側のボード', Board<Status>, { columnsOf, onMove: move, rootId: picked.value, Inside })
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right: Outside })

  return { Screen, diagram: app.diagram }
}
```

`diagram()` が、この組み立てから出した図です（手では書いていません）。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["選んだ枝の保存"]
  p3["枝を動かす"]
  p4["下の件数"]
  p5["枝の行"]
  p6["状態の列"]
  p7["サマリー"]
  p8["内側のボード"]
  p9["外側のボード"]
  p10["画面"]
  p1 -->|items| p3
  p1 -->|save| p3
  p1 -->|items| p4
  p1 -->|items| p5
  p4 -->|counts| p5
  p1 -->|items| p6
  p4 -->|counts| p6
  p5 -->|rows| p7
  p2 -->|pickedId| p7
  p2 -->|onPick| p7
  p6 -->|columnsOf| p8
  p3 -->|onMove| p8
  p6 -->|columnsOf| p9
  p3 -->|onMove| p9
  p2 -->|rootId| p9
  p8 -->|Inside| p9
  p7 -->|Left| p10
  p9 -->|Right| p10
```

動かすための残りのファイルです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 例のデータ。いちばん下の作業は7件

```ts
import type { Task } from './assemble'

/** 枝ごとに深さと件数が違う例。[深さ, 名前, 状態]。状態は、いちばん下の作業だけが持つ。 */
const LINES: [number, string, Task['status']?][] = [
  [0, '受注システムの入れ替え'],
  [1, '受注の受付'],
  [2, '画面の設計', 'done'],
  [2, '入力の確認'],
  [3, '必須の項目', 'done'],
  [3, '在庫との照合', 'doing'],
  [3, '与信の照合', 'todo'],
  [1, '古いデータの移行'],
  [2, '取引先の移行', 'todo'],
  [2, '受注の移行', 'todo'],
  [1, '利用者への案内', 'todo'],
]

const above: string[] = []
export const example: Task[] = LINES.map(([depth, title, status], i) => {
  const id = `t${i + 1}`
  above[depth] = id
  return { id, parentId: above[depth - 1] ?? null, title, status: status ?? 'todo' }
})
```

## 確かめたこと

検証したのは、この形だけで、子を持つタスクを動かせるボードまで作れるかです。結果は、作れました。

`node scripts/try-approach.mjs approaches/001-typed-ports /tmp/try` で、このファイルのコードを取り出し、型の確認・下の9つのテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **パーツは独立している。** 8個のパーツの import は、`react` と `library/value` だけだった。
- **つなぎ間違いは、コンパイル時に分かる。** 引数の型の違い・引数の渡し忘れ・コンポーネントにない Props・部分適用で残った必須の Props の渡し忘れの4つが、型エラーになった。
- **上位のタスクを動かせる。** 上位のカードを動かすと下の作業が全部動き、内側のボードで動かすと外側のカードとサマリーの件数が合った。
- **単体でテストできる。** 「下の件数」は値を1つ、`Board` は props を渡すだけで、ほかのパーツも共通ライブラリの `createApp` も要らなかった。
- **React Compiler が効く。** 3つの UI のパーツと、共通ライブラリがつなぐコンポーネントの、4つとも変換された。
- **1,102件でも動く。** 作った例（1,102件、サマリー240行、カード56枚）を Chromium で開き、内側のカードを20回動かした。押してから次の描画までの中央値は17ミリ秒、CPU を4倍スロットリングすると39ミリ秒だった。

作りながら分かったこと：

- タスクを書き換えるパーツは、型を `T extends Item` と書く必要があった。自分が使うプロパティだけの型で受けると、`save` に `title` のないタスクを渡すことになり、型エラーになる。読むだけのパーツには要らない。
- `storage` も引数にしたので、テストで `localStorage` のモックを渡すだけで済んだ。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { derive, state } from './library/value'
import { Board } from './parts/Board'
import { countBelow } from './parts/count-below'

afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(8)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('上位のカードを動かすと、下の作業が動き、サマリーの件数も変わる', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  fireEvent.click(screen.getByRole('button', { name: '古いデータの移行を終わったへ' }))
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
})

test('内側のボードで動かしても、外側のカードとサマリーが合う', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  fireEvent.click(screen.getByRole('button', { name: '取引先の移行を終わったへ' }))
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 2')
  expect(columnOf('古いデータの移行')).toBe('進行中')
})

test('選んだ枝にボードが絞られ、作り直しても残っている', () => {
  const storage = memory()
  const first = assemble(example, storage)
  render(<first.Screen />)
  fireEvent.click(branch(/^入力の確認/))
  fireEvent.click(screen.getByRole('button', { name: '与信の照合を進行中へ' }))
  cleanup()
  const second = assemble(example, storage)
  render(<second.Screen />)
  expect(branch(/^入力の確認/).getAttribute('aria-pressed')).toBe('true')
  expect(columnOf('与信の照合')).toBe('進行中')
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
})

test('計算のパーツは、値を1つ渡すだけで確かめられる', () => {
  const items = state([
    { id: 'a', parentId: null, status: 'todo' as const },
    { id: 'b', parentId: 'a', status: 'done' as const },
    { id: 'c', parentId: 'a', status: 'todo' as const },
  ])
  expect(countBelow({ items: items.value }).counts.getState().get('a')).toEqual({ todo: 1, doing: 0, done: 1 })
})

test('UI のパーツは、共通ライブラリなしで props を渡すだけで確かめられる', () => {
  const onMove = vi.fn()
  const card = { id: 'x', title: '作業', note: '', upper: false }
  const columns = [
    { id: 'left' as const, label: '左', cards: [card] },
    { id: 'right' as const, label: '右', cards: [] },
  ]
  render(<Board rootId="r" columnsOf={() => columns} onMove={onMove} />)
  fireEvent.click(screen.getByRole('button', { name: '作業を右へ' }))
  expect(onMove).toHaveBeenCalledWith('x', 'right')
})

test('同じ元から分かれた2つの値をまた合わせても、食い違った途中の値は出ない', () => {
  const n = state(1)
  const double = derive([n.value], (x) => x * 2)
  const both = derive([n.value, double], (x, y) => [x, y])
  const seen: number[][] = []
  both.subscribe((now) => seen.push(now))
  n.set(2)
  expect(seen).toEqual([[2, 4]])
})

test('つなぎ間違いは、型エラーになる', () => {
  const app = createApp()
  const words = state(['a'])
  // @ts-expect-error 作業の一覧の引数に、文字の一覧は渡せない
  void (() => app.use('件数', countBelow, { items: words.value }))
  // @ts-expect-error 必須の引数を渡していない
  void (() => app.use('件数', countBelow, {}))
  // @ts-expect-error コンポーネントにない Props
  void (() => app.show('ボード', Board<string>, { onMoved: () => {} }))
  const Open = app.show('ボード', Board<string>, { columnsOf: () => [] })
  // @ts-expect-error 残した Props（onMove）を渡していない
  void (<Open rootId="r" />)
})

test('依存関係の図が、組み立てからできる', () => {
  const text = assemble(example, memory()).diagram()
  expect(text).toContain('-->|Inside|')
})
```

## ほかの方式との違い

| 方式 | パーツが知っているもの | この案との違い |
| --- | --- | --- |
| 1つの store を、みんなが直接読む | store の形の全部 | パーツを別のアプリへ持って行くと、store も付いてくる。この案は、型さえ合えばつなげる |
| ふつうの React（親が props で渡す） | 自分の props だけ | UI のパーツは同じ。この案は、状態・計算・保存も「引数と戻り値」の関数にそろえ、親コンポーネントではなく1か所でつなぐ |
| Module Federation などのマイクロフロントエンド | 読み込む相手の名前 | 別々にビルドして公開するための仕組み。この案は、1つのビルドの中でパーツを小さくする |

正直に言うと、`use` がなくても、パーツの関数を順に呼べば同じアプリは作れます。共通ライブラリが足しているのは、`Value` を購読して UI のパーツの Props に渡すこと、つなぎ間違いを型で止めること、依存関係の図を出すことの3つです。

## 弱い点とオーナーの指摘

弱い点：

- **1件動かすと、全件を再計算し、UI も再レンダリングする。** 「下の件数」から先は毎回全件を計算し直す。1,102件では間に合ったが、件数に比例して重くなる見込み。→ A-003（#239）で試す。
- **入れ子の深さが、組み立てで決まる。** いまは外側と内側の2段。もう1段見せるには `assemble.ts` に1行足す。枝ごとに違う深さまでは開けない。→ A-004（#240）で試す。
- **パーツを追加するたびに、組み立てを直す。** パーツが増えると `assemble.ts` が長くなる。→ A-002（#238）で、依存を明示しない方式と比べる。
- 同じ形の型（件数の `Count` など）を、使うパーツがそれぞれ書いている。独立の代わりに、プロパティ名を変えるときは全部を直す。
- 図に出るのは、パーツの戻り値を別のパーツへ渡した依存だけ。`localStorage` のような外部の物は出ない。引数をそのまま返すパーツがあると、元のパーツの名前が消える。
- 登録したパーツを破棄する方法がない。`saved-value` は、アプリを閉じるまで store を購読し続ける。
- `setItem` が失敗する（容量不足など）と、state は変わるのに再レンダリングされない（[saved-value の仕様書](specs/saved-value.md)を書くときに見つけた）。
- 保存したデータが壊れていたり、形が古かったりすると開けない。
- 例のアプリは、方式を確かめるための小さいもの。カードはボタンで動かし、ドラッグはできない。

オーナーの指摘：

- 2026-12-23：「狙い」で、どのようなアーキテクチャかがテックリードに分かるように、俯瞰してポイントだけを書く。→ 構成・状態の持ち方・データフロー・依存の向き・トレードオフの5項目に書き直した。
- 2026-12-23：「受け取る口」「出す口」は分かりづらい。読む人は React のプロなので、React で使われている表現にする。→ どの案も、引数・戻り値・Props・コールバック・派生状態など、React と TypeScript の用語に直した。案の名前も「差し込み口の型でつなぐ」から変えた（フォルダ名はそのまま）。
- 2026-12-23：「フレームワーク」という呼び名を改める。→ どの案も「共通ライブラリ・パーツ群・組み立て」と呼ぶようにした。
- 2026-12-23：種類別に、代表的なパーツ1つの仕様書を md で個別に作る。→ `specs/` に5つ作った。
