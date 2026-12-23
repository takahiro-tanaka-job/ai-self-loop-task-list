# 005 組み立てたコンポーネントを、また1つのパーツとして使う

## 狙い

パーツを組み立てた composite を、末端のパーツと同じ「Props を受け取るコンポーネント」にして、何段でも重ねるアーキテクチャです。

- **構成**：末端の Presentational コンポーネントと純粋関数、それらを中で使う composite。composite は、中で使うコンポーネントを `parts` という Props で受け取る
- **状態の持ち方**：タスクは `App` が、選んだ枝と開いたカードは `Workspace` が、それぞれ Zustand の store で持つ。再帰する `TreeBoard` は state を持たない
- **データフロー**：store → 派生状態 → Props → composite → 末端のパーツ → コールバック → store の単方向。どの段でも Props とコールバックだけを使う
- **依存の向き**：composite も末端のパーツも、ほかのパーツを import しない。`App.tsx` だけが、`compose` で下の段から順に組み立てる
- **トレードオフ**：画面の一部をまるごと再利用でき、再帰で枝ごとに違う深さまで開ける。一方、同じ Props を段ごとに渡し直し（prop drilling）、中で使うパーツの Props の型を composite にも書く

## 全体の形

```mermaid
flowchart TB
  A["App.tsx（組み立て）<br/>タスクの store を持つ"] --> T["Tabs"]
  A -->|"1つの枝：1個<br/>2つの枝を並べる：2個"| W["TaskWorkspace（composite）<br/>選んだ枝と開いたカードの store を持つ"]
  W --> P["TwoPanes"]
  W --> L["BranchList"]
  W --> B["TaskBoard（composite）<br/>state を持たない"]
  B --> C["Columns"]
  B --> K["Card"]
  B -->|"Self（開いたカードごとに）"| B
```

決まりは3つです。

1. 末端のパーツも composite も、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. composite は、中で使うコンポーネントを `parts` で受け取り、必要な Props の型を自分のファイルに書く。自分自身は `parts.Self` で使う。
3. `compose` は、`App.tsx` のモジュールのトップレベルで呼ぶ。レンダリング中には呼ばない。

| 種類 | 形 | 使う側から見えるもの |
| --- | --- | --- |
| 末端のパーツ | Presentational コンポーネント | Props とコールバック |
| composite | `compose(View, パーツ)` の戻り値 | 同じ。`parts` は Props に現れない |
| 派生状態とアクションの計算 | 純粋関数 | 引数と戻り値 |

## 共通ライブラリ

2ファイル、合わせて38行です。

**`library/compose.tsx`** パーツを受け取って組み立てる

```tsx
import type { FC } from 'react'

/** composite の View が受け取る Props。Self は組み立てた後の自分自身で、再帰に使う。 */
export type WithParts<Props, Parts> = Props & { parts: Parts & { Self: FC<Props> } }

/** 組み立てたコンポーネント。使う側からは、Props だけを持つふつうのコンポーネントに見える。 */
export type Composite<Props, Parts> = FC<Props> & {
  /** 中のパーツを差し替えた、新しいコンポーネントを作る。元のものは変わらない。 */
  replace: (next: Partial<Parts>) => Composite<Props, Parts>
}

/** View に、中で使うパーツを渡して組み立てる。レンダリング中ではなく、モジュールのトップレベルで呼ぶ。 */
export const compose = <Props extends object, Parts extends object>(
  View: FC<WithParts<Props, Parts>>,
  parts: NoInfer<Parts>,
): Composite<Props, Parts> => {
  const Composed = (props: Props) => <View {...props} parts={all} />
  const all = { ...parts, Self: Composed }
  const replace = (next: Partial<Parts>) => compose<Props, Parts>(View, { ...parts, ...next })
  return Object.assign(Composed, { replace })
}
```

**`library/saved-state.ts`** Zustand の store を持ち、保存するカスタムフック

```ts
import { useState } from 'react'
import { createStore, useStore } from 'zustand'

export type Store = Pick<Storage, 'getItem' | 'setItem'>

/** 使ったコンポーネントが state を持ち、storage に保存する。key と first は、マウントしたときの値だけを使う。 */
export const useSavedState = <T,>(storage: Store, key: string, first: T) => {
  const [store] = useState(() => {
    const text = storage.getItem(key)
    return createStore<T>(() => (text === null ? first : JSON.parse(text)))
  })
  const change = (make: (now: T) => T) => {
    store.setState(make(store.getState()), true)
    storage.setItem(key, JSON.stringify(store.getState()))
  }
  return [useStore(store), change] as const
}
```

`parts` を渡すのは `compose` だけです。戻り値の型からは `parts` が消えるので、`<TaskBoard>` は `<Card>` と同じ書き方で使え、別の composite の `parts` にも渡せます。

`Self` は、`compose` が作ったコンポーネント自身です。`TreeBoard.tsx` が自分を直接再帰させると、`parts` も自分で渡し直すことになります。`Self` なら、`replace` で差し替えたパーツが、再帰の全部の階層に効きます。

## パーツ群

11個です。composite が2個、末端のコンポーネントが5個、純粋関数が4個。

| パーツ | 種類 | Props（関数は引数） |
| --- | --- | --- |
| `TreeBoard` | composite（再帰） | `rootId` `columnsOf` `openIds` `onMove` `onToggle` |
| `Workspace` | composite | `rows` `columnsOf` `onMove` `first` `saveAs` `storage` |
| `Card` | 末端 | `title` `note` `open` `moves` `onMove` `onToggle` |
| `Columns` | 末端 | `columns` |
| `BranchList` | 末端 | `rows` `pickedId` `onPick` |
| `TwoPanes` | 末端 | `widths` `left` `right` |
| `Tabs` | 末端 | `labels` `picked` `onPick` |
| `moveBranch` | 純粋関数 | `all` `id` `to` |
| `countBelow` | 純粋関数 | `items` |
| `branchRows` | 純粋関数 | `items` `counts` |
| `statusColumns` | 純粋関数 | `items` `counts` |

### composite

**`parts/TreeBoard.tsx`** 再帰するボード。`Self` が、組み立てた後の自分自身

```tsx
import type { FC, ReactNode } from 'react'
import type { WithParts } from '../library/compose'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; title: string; note: string; upper: boolean }
type Props = {
  rootId: string
  columnsOf: (rootId: string) => { id: Status; label: string; cards: Item[] }[]
  openIds: string[]
  onMove: (id: string, to: Status) => void
  onToggle: (id: string) => void
}
type Parts = {
  Columns: FC<{ columns: { id: string; label: string; cards: ReactNode[] }[] }>
  Card: FC<{
    title: string
    note: string
    open: boolean | undefined
    moves: { id: Status; label: string }[]
    onMove: (to: Status) => void
    onToggle: () => void
  }>
}

export const TreeBoard = ({ parts, rootId, columnsOf, openIds, onMove, onToggle }: WithParts<Props, Parts>) => {
  const { Columns, Card, Self } = parts
  const columns = columnsOf(rootId)
  const opened = columns.flatMap((column) => column.cards).filter((card) => card.upper && openIds.includes(card.id))
  return (
    <>
      <Columns
        columns={columns.map((column) => ({
          id: column.id,
          label: column.label,
          cards: column.cards.map((card) => (
            <Card
              key={card.id}
              title={card.title}
              note={card.note}
              open={card.upper ? openIds.includes(card.id) : undefined}
              moves={columns.filter((to) => to.id !== column.id)}
              onMove={(to) => onMove(card.id, to)}
              onToggle={() => onToggle(card.id)}
            />
          )),
        }))}
      />
      {opened.map((card) => (
        <section
          key={card.id}
          aria-label={`${card.title}の中`}
          style={{ borderLeft: '3px solid #9db2cc', margin: '8px 0 8px 4px', paddingLeft: 8 }}
        >
          <h3 style={{ margin: '0 0 4px', fontSize: 13 }}>
            {card.title} {card.note}
          </h3>
          <Self rootId={card.id} columnsOf={columnsOf} openIds={openIds} onMove={onMove} onToggle={onToggle} />
        </section>
      ))}
    </>
  )
}
```

**`parts/Workspace.tsx`** 枝の一覧とボード。選んだ枝と、開いたカードを自分で持つ

```tsx
import type { FC, ReactNode } from 'react'
import type { WithParts } from '../library/compose'
import { useSavedState, type Store } from '../library/saved-state'

type View = { pickedId: string; openIds: string[] }
type Props<Row, ColumnsOf, Move> = {
  rows: Row[]
  columnsOf: ColumnsOf
  onMove: Move
  /** 最初に選んでおく枝と、開いておくカード */
  first: View
  saveAs: string
  storage: Store
}
type Parts<Row, ColumnsOf, Move> = {
  TwoPanes: FC<{ widths: string; left: ReactNode; right: ReactNode }>
  BranchList: FC<{ rows: Row[]; pickedId: string; onPick: (id: string) => void }>
  TreeBoard: FC<{
    rootId: string
    columnsOf: ColumnsOf
    openIds: string[]
    onMove: Move
    onToggle: (id: string) => void
  }>
}

export const Workspace = <Row, ColumnsOf, Move>(
  props: WithParts<Props<Row, ColumnsOf, Move>, Parts<Row, ColumnsOf, Move>>,
) => {
  const { parts, rows, columnsOf, onMove, first, saveAs, storage } = props
  const { TwoPanes, BranchList, TreeBoard } = parts
  const [view, change] = useSavedState(storage, saveAs, first)
  const toggle = (id: string) =>
    change((now) => ({
      ...now,
      openIds: now.openIds.includes(id) ? now.openIds.filter((x) => x !== id) : [...now.openIds, id],
    }))
  return (
    <TwoPanes
      widths="220px 1fr"
      left={
        <BranchList
          rows={rows}
          pickedId={view.pickedId}
          onPick={(pickedId) => change((now) => ({ ...now, pickedId }))}
        />
      }
      right={
        <TreeBoard
          rootId={view.pickedId}
          columnsOf={columnsOf}
          openIds={view.openIds}
          onMove={onMove}
          onToggle={toggle}
        />
      }
    />
  )
}
```

開いたカードの中のボードは、カードの中ではなく、列の下に全幅で出します。001 と 004 のようにカードの中へ入れると、階層ごとに幅が3分の1になります。

`Workspace` は `columnsOf` と `onMove` を渡すだけで中身を使わないので、型引数のままにしました。

### 末端のコンポーネント

**`parts/Card.tsx`** カード1枚

```tsx
type Props<Id extends string> = {
  title: string
  note: string
  /** 子を持たないカードでは undefined */
  open: boolean | undefined
  moves: { id: Id; label: string }[]
  onMove: (to: Id) => void
  onToggle: () => void
}

export const Card = <Id extends string>({ title, note, open, moves, onMove, onToggle }: Props<Id>) => {
  return (
    <article aria-label={title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
      {title} {note}
      <div>
        {moves.map((to) => (
          <button key={to.id} aria-label={`${title}を${to.label}へ`} onClick={() => onMove(to.id)}>
            {to.label}へ
          </button>
        ))}
        {open !== undefined && (
          <button aria-expanded={open} aria-label={`${title}の中`} onClick={onToggle}>
            {open ? '閉じる' : '開く'}
          </button>
        )}
      </div>
    </article>
  )
}
```

**`parts/Columns.tsx`** 列を並べる

```tsx
import type { ReactNode } from 'react'

type Column = { id: string; label: string; cards: ReactNode[] }

export const Columns = ({ columns }: { columns: Column[] }) => {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8 }}>
      {columns.map((column) => (
        <section key={column.id} aria-label={column.label} style={{ background: '#eef1f5', padding: 8 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>
            {column.label} {column.cards.length}
          </h3>
          {column.cards}
        </section>
      ))}
    </div>
  )
}
```

**`parts/BranchList.tsx`** 枝の一覧。001 と同じ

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

**`parts/TwoPanes.tsx`** 左右に並べる

```tsx
import type { ReactNode } from 'react'

export const TwoPanes = ({ widths, left, right }: { widths: string; left: ReactNode; right: ReactNode }) => {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: widths, gap: 16 }}>
      <div>{left}</div>
      <div>{right}</div>
    </div>
  )
}
```

**`parts/Tabs.tsx`** 画面を切り替える

```tsx
type Props = { labels: string[]; picked: string; onPick: (label: string) => void }

export const Tabs = ({ labels, picked, onPick }: Props) => {
  return (
    <div role="tablist" style={{ marginBottom: 12 }}>
      {labels.map((label) => (
        <button key={label} role="tab" aria-selected={label === picked} onClick={() => onPick(label)}>
          {label}
        </button>
      ))}
    </div>
  )
}
```

### 純粋関数

派生状態の3つは、004 と同じです。

**`parts/move-branch.ts`** 枝を動かした後のタスクを返す

```ts
type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }

export const moveBranch = <T extends Item>(all: T[], id: string, to: Status): T[] => {
  const parents = new Set(all.map((t) => t.parentId))
  const branch = new Set([id])
  // 親は子より前に並んでいる
  for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
  const leaves = all.filter((t) => branch.has(t.id) && !parents.has(t.id))
  // 上位を「進行中」にしても、済んだ作業は戻さない
  const keepDone = to === 'doing' && leaves.some((t) => t.status !== 'done')
  const moving = new Set(leaves.filter((t) => !(keepDone && t.status === 'done')).map((t) => t.id))
  return all.map((t) => (moving.has(t.id) ? { ...t, status: to } : t))
}
```

**`parts/count-below.ts`**

```ts
type Item = { id: string; parentId: string | null; status: 'todo' | 'doing' | 'done' }
type Count = { todo: number; doing: number; done: number }

export const countBelow = ({ items }: { items: Item[] }): Map<string, Count> => {
  const parents = new Set(items.map((t) => t.parentId))
  const byId = new Map<string, Count>(items.map((t) => [t.id, { todo: 0, doing: 0, done: 0 }]))
  // 親は子より前に並んでいるので、後ろから足し上げる
  for (const t of items.toReversed()) {
    const own = byId.get(t.id)!
    if (!parents.has(t.id)) own[t.status] = 1
    const above = t.parentId === null ? undefined : byId.get(t.parentId)
    if (above) for (const s of ['todo', 'doing', 'done'] as const) above[s] += own[s]
  }
  return byId
}
```

**`parts/branch-rows.ts`**

```ts
type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }

export const branchRows = ({ items, counts }: { items: Item[]; counts: Map<string, Count> }) => {
  const parents = new Set(items.map((t) => t.parentId))
  const depth = new Map<string | null, number>([[null, -1]])
  for (const t of items) depth.set(t.id, (depth.get(t.parentId) ?? -1) + 1)
  return items
    .filter((t) => parents.has(t.id))
    .map((t) => {
      const c = counts.get(t.id)!
      return { id: t.id, title: t.title, depth: depth.get(t.id)!, done: c.done, total: c.todo + c.doing + c.done }
    })
}
```

**`parts/status-columns.ts`**

```ts
type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

export const statusColumns = ({ items, counts }: { items: Item[]; counts: Map<string, Count> }) => {
  const children = Map.groupBy(items, (t) => t.parentId)
  return (rootId: string) => {
    const cards = (children.get(rootId) ?? []).map((t) => {
      const c = counts.get(t.id)!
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
}
```

## 組み立て

**`App.tsx`**

```tsx
import { compose } from './library/compose'
import { useSavedState, type Store } from './library/saved-state'
import { branchRows } from './parts/branch-rows'
import { BranchList } from './parts/BranchList'
import { Card } from './parts/Card'
import { Columns } from './parts/Columns'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { statusColumns } from './parts/status-columns'
import { Tabs } from './parts/Tabs'
import { TreeBoard } from './parts/TreeBoard'
import { TwoPanes } from './parts/TwoPanes'
import { Workspace } from './parts/Workspace'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Row = ReturnType<typeof branchRows>[number]
type ColumnsOf = ReturnType<typeof statusColumns>
type Move = (id: string, to: Task['status']) => void

// 1段目：末端のパーツから、再帰するボードを組み立てる
export const TaskBoard = compose(TreeBoard, { Columns, Card })
// 2段目：組み立てたボードを、ほかのパーツと同じように渡す
export const TaskWorkspace = compose(Workspace<Row, ColumnsOf, Move>, { TwoPanes, BranchList, TreeBoard: TaskBoard })

const SCREENS = ['1つの枝', '2つの枝を並べる']

// 3段目：同じ TaskWorkspace を、2つの画面で使う
export const App = ({ first, storage }: { first: Task[]; storage: Store }) => {
  const [tasks, changeTasks] = useSavedState(storage, 'tasks', first)
  const [screen, changeScreen] = useSavedState(storage, 'screen', SCREENS[0]!)
  const counts = countBelow({ items: tasks })
  const rows = branchRows({ items: tasks, counts })
  const shared = {
    rows,
    columnsOf: statusColumns({ items: tasks, counts }),
    onMove: (id: string, to: Task['status']) => changeTasks((now) => moveBranch(now, id, to)),
    storage,
  }
  const top = rows[0]!.id
  const uppers = rows.filter((row) => row.depth === 1).map((row) => row.id)
  return (
    <>
      <Tabs labels={SCREENS} picked={screen} onPick={(label) => changeScreen(() => label)} />
      {screen === SCREENS[0] ? (
        <TaskWorkspace {...shared} saveAs="one" first={{ pickedId: top, openIds: uppers.slice(0, 2) }} />
      ) : (
        <TwoPanes
          widths="1fr 1fr"
          left={<TaskWorkspace {...shared} saveAs="left" first={{ pickedId: uppers[0] ?? top, openIds: [] }} />}
          right={<TaskWorkspace {...shared} saveAs="right" first={{ pickedId: uppers[1] ?? top, openIds: [] }} />}
        />
      )}
    </>
  )
}
```

`TaskWorkspace` は、「1つの枝」の画面で1個、「2つの枝を並べる」の画面で2個使っています。タスクは `App` の store が1つなので、片方で動かすともう片方も変わります。選んだ枝と開いたカードは `TaskWorkspace` ごとに持ち、`saveAs` の名前で保存します。

動かすための残りのファイルです。例のデータは 001 と同じです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { example } from './example'

createRoot(document.getElementById('root')!).render(<App first={example} storage={localStorage} />)
```

**`example.ts`**

```ts
import type { Task } from './App'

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

検証したのは、組み立てたコンポーネントを末端のパーツと同じに扱えるか、再帰させて枝ごとに違う深さまで開けるかです。結果は、**どちらもできました**。

`node scripts/try-approach.mjs approaches/005-nested-composites /tmp/try` で、このファイルのコードを取り出し、型の確認・下の7つのテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **パーツは独立している。** composite も含む11個のパーツの import は、`react` と `library/` だけだった。
- **枝ごとに違う深さまで開ける。** 「受注の受付」は孫の階層まで開き、「古いデータの移行」は閉じておけた。いちばん下のカードを動かすと、上の2つの階層とサマリーの件数が合った。
- **composite を2つ並べられる。** タスクは共有し、選んだ枝と開いたカードは別々に残った。`StrictMode` でも同じだった。
- **中のパーツを差し替えられる。** `Card` を差し替えると、再帰の3つの階層に全部効き、元の composite は変わらなかった。
- **組み立ての間違いは、コンパイル時に分かる。** パーツの渡し忘れ、Props の合わないパーツ、存在しない名前のパーツ、組み立てた後の Props の渡し忘れの4種類が、型エラーになった。
- **カードが列を移っても、中のボードは作り直されない。** 中のボードを列の外に出したので、同じ DOM 要素のまま残った（003 では作り直しになった）。
- **React Compiler が効く。** `compose` が作るコンポーネント、2つの composite、末端のコンポーネント、`useSavedState`、`App` が、どれもコンパイルされた。

速さは、作った例（1,102件、サマリー240行）を Chromium で開き、末端のカードを20回動かして、クリックから次の描画までの中央値を測りました。001 も同じデータで測り直しています。

| 画面 | カードの枚数 | スロットリングなし | CPU を4倍スロットリング |
| --- | --- | --- | --- |
| 001（2階層） | 74 | 18ミリ秒 | 34ミリ秒 |
| 005（同じ2階層） | 74 | 18ミリ秒 | 37ミリ秒 |
| 005（同じ2階層を2つ並べる） | 148 | 20ミリ秒 | 61ミリ秒 |
| 005（全部の階層を開く） | 1,101 | 29ミリ秒 | 126ミリ秒 |

作りながら分かったこと：

- `parts` の型は、`ComponentType` ではなく `FC` にする必要があった。`ComponentType` はクラスコンポーネントも含み、その `defaultProps` の型のせいで、必要な Props がより広い型のコンポーネントを渡しても型エラーになる。
- レンダリング中に `replace` を呼ぶと、レンダリングのたびに別のコンポーネントになり、中の `input` が作り直された。
- 同じ `saveAs` で2つ置くと、画面では別々に動くのに、開き直すと両方とも、最後に保存したほうの状態になった。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode, type ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { App, TaskBoard, TaskWorkspace } from './App'
import { example } from './example'
import { compose } from './library/compose'
import { Card } from './parts/Card'
import { Columns } from './parts/Columns'
import { TreeBoard } from './parts/TreeBoard'

afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const press = (name: string, at = 0) => fireEvent.click(screen.getAllByRole('button', { name })[at]!)
const totals = (title: string) =>
  screen.getAllByRole('navigation').map((nav) => within(nav).getByRole('button', { name: new RegExp(`^${title}`) }).textContent)
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel

test('末端のパーツも composite も、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(11)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/[a-z-]+)$/.test(x))).toEqual([])
})

test('枝ごとに違う深さまで開き、いちばん下で動かしても、上の階層とサマリーが合う', () => {
  render(<App first={example} storage={memory()} />)
  // 「受注の受付」は孫まで、「古いデータの移行」は閉じる
  press('入力の確認の中')
  press('古いデータの移行の中')
  expect(screen.queryByRole('article', { name: '取引先の移行' })).toBeNull()
  press('在庫との照合を終わったへ')
  press('与信の照合を終わったへ')
  expect(columnOf('入力の確認')).toBe('終わった')
  expect(columnOf('受注の受付')).toBe('終わった')
  expect(totals('受注システムの入れ替え')).toEqual(['受注システムの入れ替え 4 / 7'])
})

test('上位のカードを動かすと、開いている下の階層も動き、中のボードは作り直されない', () => {
  render(<App first={example} storage={memory()} />)
  const inside = screen.getByRole('region', { name: '古いデータの移行の中' })
  press('古いデータの移行を終わったへ')
  expect(columnOf('取引先の移行')).toBe('終わった')
  expect(totals('受注システムの入れ替え')).toEqual(['受注システムの入れ替え 4 / 7'])
  expect(screen.getByRole('region', { name: '古いデータの移行の中' })).toBe(inside)
})

test('同じ composite を2つ並べると、タスクは共有し、選んだ枝と開いたカードは別々に残る（StrictMode）', () => {
  const app = (
    <StrictMode>
      <App first={example} storage={memory()} />
    </StrictMode>
  )
  render(app)
  fireEvent.click(screen.getByRole('tab', { name: '2つの枝を並べる' }))
  fireEvent.click(within(screen.getAllByRole('navigation')[1]!).getByRole('button', { name: /^受注の受付/ }))
  press('入力の確認の中', 1)
  press('与信の照合を終わったへ')
  cleanup()
  render(app)
  const [left, right] = screen.getAllByRole('navigation').map((nav) => within(nav).getByRole('button', { pressed: true }))
  expect([left!.textContent, right!.textContent]).toEqual(['受注の受付 3 / 4', '受注の受付 3 / 4'])
  // 開いたのは右だけ
  expect(screen.getAllByRole('button', { name: '入力の確認の中' }).map((b) => b.ariaExpanded)).toEqual(['false', 'true'])
  expect(screen.getAllByRole('article', { name: '与信の照合' })).toHaveLength(1)
})

test('中のパーツを差し替えると、再帰の全部の階層に効き、元の composite は変わらない', () => {
  const Plain = ({ title }: { title: string }) => <p>{title}</p>
  const PlainWorkspace = TaskWorkspace.replace({ TreeBoard: TaskBoard.replace({ Card: Plain }) })
  const cards = { a: 'b', b: 'c', c: 'd' } as Record<string, string>
  const props = {
    rows: [],
    columnsOf: (id: string) => [
      {
        id: 'todo' as const,
        label: 'これから' as const,
        cards: cards[id] ? [{ id: cards[id], title: cards[id], note: '', upper: true, status: 'todo' }] : [],
      },
    ],
    onMove: () => {},
    first: { pickedId: 'a', openIds: ['b', 'c'] },
    saveAs: 'x',
  }
  const { container } = render(<PlainWorkspace {...props} storage={memory()} />)
  expect([...container.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['b', 'c', 'd'])
  expect(screen.queryAllByRole('article')).toHaveLength(0)
  cleanup()
  render(<TaskWorkspace {...props} storage={memory()} />)
  expect(screen.getAllByRole('article')).toHaveLength(3)
})

test('composite は controlled で、末端のパーツと同じく、Props を渡すだけで確かめられる', () => {
  const onMove = vi.fn()
  const onToggle = vi.fn()
  const columnsOf = () => [
    { id: 'todo' as const, label: '左', cards: [{ id: 'x', title: '作業', note: '', upper: true }] },
    { id: 'done' as const, label: '右', cards: [] },
  ]
  render(<TaskBoard rootId="r" columnsOf={columnsOf} openIds={[]} onMove={onMove} onToggle={onToggle} />)
  press('作業を右へ')
  press('作業の中')
  expect(onMove).toHaveBeenCalledWith('x', 'done')
  expect(onToggle).toHaveBeenCalledWith('x')
  expect(columnOf('作業')).toBe('左')
})

test('組み立ての間違いは、型エラーになる', () => {
  const NeedsMore = ({ due }: { title: string; due: string }) => <p>{due}</p>
  const Slot = ({ children }: { children: ReactNode }) => children
  // @ts-expect-error Card を渡していない
  void (() => compose(TreeBoard, { Columns }))
  // @ts-expect-error View が渡さない Props（due）を必須にしたパーツ
  void (() => compose(TreeBoard, { Columns, Card: NeedsMore }))
  // @ts-expect-error 差し替えるパーツの Props が合わない
  void (() => TaskBoard.replace({ Columns: Slot }))
  // @ts-expect-error 中で使っていない名前のパーツ
  void (() => TaskBoard.replace({ Cards: Card }))
  // @ts-expect-error 組み立てた後の Props（onMove など）を渡していない
  void (<TaskBoard rootId="r" />)
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [004 React コンポーネント](../004-react-parts/README.md) | 005 この案 |
| --- | --- | --- | --- |
| 組み立ての段数 | 1段（`assemble.ts`） | 1段（`App.tsx`） | 何段でも（`compose` を重ねる） |
| ボードの深さ | 組み立てに書いた数（2階層） | 同じ | 開いた分だけ。枝ごとに違う |
| 画面の一部の再利用 | パーツの単位 | パーツの単位 | サマリーとボードをまとめた単位でもできる |
| 選んだ枝の state | アプリに1つ | アプリに1つ | `Workspace` ごとに1つ |
| 値の届け方 | `show` が store を購読して Props に入れる | Context | 上の段から Props で渡す |

ふつうの React でも、コンポーネントが子のコンポーネントを import すれば、組み立ては何段でも重ねられます。`compose` で増えるのは、**中のパーツを外から差し替えられることと、composite もほかのパーツを import しないこと**の2つです。差し替える予定がなければ、直接 import するほうが短く書けます。

## 弱い点とオーナーの指摘

弱い点：

- **prop drilling が起きる。** `columnsOf` と `onMove` は、`App` → `Workspace` → `TreeBoard` → `Self` と渡し直している。末端の操作を1つ増やすと、間の composite も直すことになる。
- **Props の型を2か所に書く。** `Card` の Props は、`Card.tsx` と `TreeBoard.tsx` の両方にある。食い違えば型エラーになるが、手間は増える。
- **深く開くと、縦に長くなる。** 中のボードを列の下に出すので、カードと離れる。どのカードの中かは、見出しと左の線で示すだけ。
- **2つ並べると、幅が足りない。** 1,280px の画面では、カードのボタンが縦に並んだ。
- **`saveAs` の重なりは、型エラーにも実行時エラーにもならない。** 名前が重ならないように、人が決める。
- **1件動かすと、派生状態を全件分再計算する。** 001 と同じ弱い点。全部の階層を開くと、遅さが目立つ。
- 保存したデータが JSON として壊れていると、エラーで開けない。001 と同じ。

オーナーの指摘：まだない。
