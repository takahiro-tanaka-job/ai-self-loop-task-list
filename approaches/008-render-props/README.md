# 008 中身を render prop で渡し、途中のコンポーネントに Props を通さない

## 狙い

composite が中身を render prop と React 要素で受け取り、末端のパーツへの Props は、組み立てる `App.tsx` が直接渡すアーキテクチャです。

- **構成**：末端の Presentational コンポーネントと純粋関数、中身を render prop で受け取る composite（再帰するボードの `TreeBoard`、選択の state を持つ `Workspace`）
- **状態の持ち方**：005 と同じ。タスクは `App` が、選んだ枝と開いたカードは `Workspace` が、それぞれ Zustand の store で持つ。`Workspace` は、その値と更新する関数を render prop の引数で渡す
- **データフロー**：store → 派生状態 → render prop のクロージャ → 末端のパーツの Props → コールバック → store の単方向。composite は通らない
- **依存の向き**：composite も末端のパーツも、ほかのパーツを import せず、相手の Props の型も知らない。`App.tsx` だけが全部のパーツを知る
- **トレードオフ**：カードの操作や表示を足すとき、composite を直さずに済み、Props の型も1か所で済む。一方、`App.tsx` の render prop の入れ子が深くなり、開閉だけでもサマリーが再レンダリングされる

## 全体の形

```mermaid
flowchart TB
  A["App.tsx（組み立て）<br/>タスクの store を持つ"]
  A -->|"children（view）"| W["Workspace（composite）<br/>選んだ枝と開いたカードの store を持つ"]
  A -->|"renderColumns / renderInside"| B["TreeBoard（composite）<br/>state を持たない"]
  B -->|"開いたカードごとに再帰"| B
  A -->|"renderCard"| C["Columns"]
  A -->|"Props"| K["Card・MoveButtons・ToggleButton・Inside"]
  A -->|"Props"| L["BranchList・TwoPanes・Tabs"]
```

矢印は、Props を渡す向きです。`TreeBoard` から `Card` への矢印がないのが、005 との違いです。

決まりは3つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. composite は、置く場所だけを決める。中身は、データごとに変わるなら render prop、1つに決まるなら React 要素（`ReactNode`）で受け取る。
3. render prop の中でフックを直接呼ばない。state が要るなら、コンポーネントに分けてから置く。

| 受け取り方 | 使うところ | 例 |
| --- | --- | --- |
| render prop | 中身が、composite の持つデータごとに変わる | `renderCard(card, column)`、`children(view)` |
| React 要素 | 中身が1つに決まる | `Card` の `actions`、`TwoPanes` の `left` |

## 共通ライブラリ

1ファイル、17行です。005 の `compose`（21行）は使いません。中身を渡すのは、React の Props だけで足りました。

**`library/saved-state.ts`** Zustand の store を持ち、保存するカスタムフック。005 と同じ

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

## パーツ群

14個です。composite が2個、末端のコンポーネントが8個、純粋関数が4個。

| パーツ | 種類 | Props（関数は引数） | 005 から |
| --- | --- | --- | --- |
| `TreeBoard` | composite（再帰） | `rootId` `columnsOf` `isOpen` `renderColumns` `renderInside` | 書き直した |
| `Workspace` | composite | `first` `saveAs` `storage` `children` | 書き直した |
| `Columns` | 末端 | `columns` `renderCard` | 書き直した |
| `Card` | 末端 | `title` `note` `actions` | 書き直した |
| `MoveButtons` | 末端 | `title` `moves` `onMove` | `Card` から分けた |
| `ToggleButton` | 末端 | `title` `open` `onToggle` | `Card` から分けた |
| `Inside` | 末端 | `title` `note` `children` | `TreeBoard` から分けた |
| `BranchList` `TwoPanes` `Tabs` | 末端 | 005 と同じ | そのまま |
| `moveBranch` `countBelow` `branchRows` `statusColumns` | 純粋関数 | 005 と同じ | そのまま |

### composite

**`parts/TreeBoard.tsx`** 再帰するボード。カードの `id` のほかは、何も知らない

```tsx
import { Fragment, type ReactNode } from 'react'

type Column = { cards: { id: string }[] }
type Props<C extends Column> = {
  rootId: string
  columnsOf: (rootId: string) => C[]
  isOpen: (id: string) => boolean
  renderColumns: (columns: C[]) => ReactNode
  /** 開いたカードの中。board は、1つ下の階層のボード */
  renderInside: (card: C['cards'][number], board: ReactNode) => ReactNode
}

export const TreeBoard = <C extends Column>(props: Props<C>) => {
  const { rootId, columnsOf, isOpen, renderColumns, renderInside } = props
  const columns = columnsOf(rootId)
  const opened = columns.flatMap((column) => column.cards).filter((card) => isOpen(card.id))
  return (
    <>
      {renderColumns(columns)}
      {opened.map((card) => (
        <Fragment key={card.id}>{renderInside(card, <TreeBoard {...props} rootId={card.id} />)}</Fragment>
      ))}
    </>
  )
}
```

`columnsOf` の戻り値から型引数 `C` が推論されるので、`renderColumns` と `renderInside` の引数には、`TreeBoard` の知らない `title` や `upper` も型付きで届きます。

**`parts/Workspace.tsx`** 選んだ枝と、開いたカードを持つ

```tsx
import type { ReactNode } from 'react'
import { useSavedState, type Store } from '../library/saved-state'

type Saved = { pickedId: string; openIds: string[] }
type View = {
  pickedId: string
  onPick: (id: string) => void
  isOpen: (id: string) => boolean
  onToggle: (id: string) => void
}
type Props = {
  /** 最初に選んでおく枝と、開いておくカード */
  first: Saved
  saveAs: string
  storage: Store
  children: (view: View) => ReactNode
}

export const Workspace = ({ first, saveAs, storage, children }: Props) => {
  const [{ pickedId, openIds }, change] = useSavedState(storage, saveAs, first)
  return children({
    pickedId,
    onPick: (id) => change((now) => ({ ...now, pickedId: id })),
    isOpen: (id) => openIds.includes(id),
    onToggle: (id) =>
      change((now) => ({
        ...now,
        openIds: now.openIds.includes(id) ? now.openIds.filter((x) => x !== id) : [...now.openIds, id],
      })),
  })
}
```

カスタムフックではなくコンポーネントにしたのは、画面によって1個か2個に変わるからです。フックなら、`App` が呼ぶ回数を変えられません。

### 末端のコンポーネント

**`parts/Columns.tsx`** 列を並べる

```tsx
import { Fragment, type ReactNode } from 'react'

type Column = { id: string; label: string; cards: { id: string }[] }
type Props<C extends Column> = { columns: C[]; renderCard: (card: C['cards'][number], column: C) => ReactNode }

export const Columns = <C extends Column>({ columns, renderCard }: Props<C>) => {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8 }}>
      {columns.map((column) => (
        <section key={column.id} aria-label={column.label} style={{ background: '#eef1f5', padding: 8 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>
            {column.label} {column.cards.length}
          </h3>
          {column.cards.map((card) => (
            <Fragment key={card.id}>{renderCard(card, column)}</Fragment>
          ))}
        </section>
      ))}
    </div>
  )
}
```

**`parts/Card.tsx`** カード1枚。操作は `actions` で受け取る

```tsx
import type { ReactNode } from 'react'

export const Card = ({ title, note, actions }: { title: string; note: string; actions: ReactNode }) => {
  return (
    <article aria-label={title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
      {title} {note}
      <div>{actions}</div>
    </article>
  )
}
```

**`parts/MoveButtons.tsx`**

```tsx
type Props<Id extends string> = { title: string; moves: { id: Id; label: string }[]; onMove: (to: Id) => void }

export const MoveButtons = <Id extends string>({ title, moves, onMove }: Props<Id>) => {
  return (
    <>
      {moves.map((to) => (
        <button key={to.id} aria-label={`${title}を${to.label}へ`} onClick={() => onMove(to.id)}>
          {to.label}へ
        </button>
      ))}
    </>
  )
}
```

**`parts/ToggleButton.tsx`**

```tsx
type Props = { title: string; open: boolean; onToggle: () => void }

export const ToggleButton = ({ title, open, onToggle }: Props) => {
  return (
    <button aria-expanded={open} aria-label={`${title}の中`} onClick={onToggle}>
      {open ? '閉じる' : '開く'}
    </button>
  )
}
```

**`parts/Inside.tsx`** 開いたカードの中を囲む

```tsx
import type { ReactNode } from 'react'

export const Inside = ({ title, note, children }: { title: string; note: string; children: ReactNode }) => {
  return (
    <section
      aria-label={`${title}の中`}
      style={{ borderLeft: '3px solid #9db2cc', margin: '8px 0 8px 4px', paddingLeft: 8 }}
    >
      <h3 style={{ margin: '0 0 4px', fontSize: 13 }}>
        {title} {note}
      </h3>
      {children}
    </section>
  )
}
```

**`parts/BranchList.tsx`** 枝の一覧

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

4つとも、005 と同じです。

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
import { useSavedState, type Store } from './library/saved-state'
import { branchRows } from './parts/branch-rows'
import { BranchList } from './parts/BranchList'
import { Card } from './parts/Card'
import { Columns } from './parts/Columns'
import { countBelow } from './parts/count-below'
import { Inside } from './parts/Inside'
import { moveBranch } from './parts/move-branch'
import { MoveButtons } from './parts/MoveButtons'
import { statusColumns } from './parts/status-columns'
import { Tabs } from './parts/Tabs'
import { ToggleButton } from './parts/ToggleButton'
import { TreeBoard } from './parts/TreeBoard'
import { TwoPanes } from './parts/TwoPanes'
import { Workspace } from './parts/Workspace'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }

const SCREENS = ['1つの枝', '2つの枝を並べる']

export const App = ({ first, storage }: { first: Task[]; storage: Store }) => {
  const [tasks, changeTasks] = useSavedState(storage, 'tasks', first)
  const [screen, changeScreen] = useSavedState(storage, 'screen', SCREENS[0]!)
  const counts = countBelow({ items: tasks })
  const rows = branchRows({ items: tasks, counts })
  const columnsOf = statusColumns({ items: tasks, counts })
  const move = (id: string, to: Task['status']) => changeTasks((now) => moveBranch(now, id, to))

  const workspace = (saveAs: string, pickedId: string, openIds: string[]) => (
    <Workspace saveAs={saveAs} first={{ pickedId, openIds }} storage={storage}>
      {(view) => (
        <TwoPanes
          widths="220px 1fr"
          left={<BranchList rows={rows} pickedId={view.pickedId} onPick={view.onPick} />}
          right={
            <TreeBoard
              rootId={view.pickedId}
              columnsOf={columnsOf}
              isOpen={view.isOpen}
              renderColumns={(columns) => (
                <Columns
                  columns={columns}
                  renderCard={({ id, title, note, upper }, column) => (
                    <Card
                      title={title}
                      note={note}
                      actions={
                        <>
                          <MoveButtons
                            title={title}
                            moves={columns.filter((to) => to.id !== column.id)}
                            onMove={(to) => move(id, to)}
                          />
                          {upper && (
                            <ToggleButton title={title} open={view.isOpen(id)} onToggle={() => view.onToggle(id)} />
                          )}
                        </>
                      }
                    />
                  )}
                />
              )}
              renderInside={(card, board) => (
                <Inside title={card.title} note={card.note}>
                  {board}
                </Inside>
              )}
            />
          }
        />
      )}
    </Workspace>
  )

  const top = rows[0]!.id
  const uppers = rows.filter((row) => row.depth === 1).map((row) => row.id)
  return (
    <>
      <Tabs labels={SCREENS} picked={screen} onPick={(label) => changeScreen(() => label)} />
      {screen === SCREENS[0] ? (
        workspace('one', top, uppers.slice(0, 2))
      ) : (
        <TwoPanes
          widths="1fr 1fr"
          left={workspace('left', uppers[0] ?? top, [])}
          right={workspace('right', uppers[1] ?? top, [])}
        />
      )}
    </>
  )
}
```

カードの操作は、`App` が `renderCard` の中で直接つなぎます。`move` は `Workspace` も `TreeBoard` も `Columns` も通りません。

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

検証したのは、中身を render prop と React 要素で受け取る形にすると、末端の Props を途中の composite に通さずに済むかです。結果は、**カードの操作と表示では通さずに済みました**。composite の state を使う操作を足すときは、composite も直しました。

`node scripts/try-approach.mjs approaches/008-render-props /tmp/try` で、このファイルのコードを取り出し、型の確認・下の8つのテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

005 と 008 に、同じ変更を3つしました。どれも型の確認を通り、テストで狙いどおりに動きました。数字は、**前からあるファイル**で足した行と消した行です（字下げだけの変更と、新しいパーツのファイルは数えない）。

| 変更 | 005 | 008 |
| --- | --- | --- |
| カードに「削除」ボタンを足す | 4ファイル、+16 −4（`App` `Workspace` `TreeBoard` `Card`） | 1ファイル、+4（`App`） |
| 上位のカードに進み具合の棒を足す | 3ファイル、+7 −3（`TreeBoard` `Card` `status-columns`） | 2ファイル、+4 −2（`App` `status-columns`） |
| 「全部閉じる」ボタンを足す | 1ファイル、+3（`Workspace`） | 2ファイル、+5（`App` `Workspace`） |

3つ目は 005 のほうが少なく済みました。開いたカードの state は `Workspace` の中にあり、008 では、`Workspace` が操作を引数に足し、`App` がボタンを置くことになるからです。

ほかに分かったこと：

- **パーツは独立している。** 14個のパーツの import は、`react` と `library/` だけだった。`TreeBoard` と `Workspace` のコードには、`title`・`note`・`onMove` が出てこない。
- **005 と同じ画面が、同じ動きをする。** 005 の「枝ごとに違う深さまで開く」「上位を動かすと下の階層も動く」「2つ並べても選択は別々に残る」のテストが、中身を変えずに通った。Chromium でも、リロード後に同じ表示に戻った。
- **足した操作は、再帰の全部の階層に効く。** `renderCard` に「複製」ボタンを足すと、3つの階層のカードに出た。005 のように `Self` を渡す仕組みは要らなかった。
- **型エラーになる間違い**は、render prop の渡し忘れ、データにないフィールドの使用、置いたコンポーネントの Props の渡し忘れ。**ならない間違い**は、受け取った `board` の置き忘れで、下の階層が出ないだけだった。
- **render prop の中でフックを直接呼ぶと、カードが増えたときにエラーになった。** そのフックは `Columns` のものとして数えられるため。コンポーネントに分ければ動いた。
- **React Compiler は、10個のコンポーネント・`useSavedState`・`App` をコンパイルした。** ただし、カードを開閉すると、005 では起きない `BranchList` の再レンダリングが1回起きた。render prop の中で作る要素が、開閉のたびに作り直されるため。

速さは、作った例（1,102件、サマリー240行）を Chromium で開いて測りました。クリックから次の描画までの中央値です。最初の画面は、3つとも同じ2階層・カード122枚にそろえました（各60回。全部の階層を開いた行は各20回）。

| 操作 | スロットリング | 001 | 005 | 008 |
| --- | --- | --- | --- | --- |
| 末端のカードを動かす | なし | 22ミリ秒 | 22ミリ秒 | 23ミリ秒 |
| 末端のカードを動かす | CPU 4倍 | 64ミリ秒 | 70ミリ秒 | 72ミリ秒 |
| カードを開閉する | なし | （開閉がない） | 22ミリ秒 | 22ミリ秒 |
| カードを開閉する | CPU 4倍 | （開閉がない） | 43ミリ秒 | 43ミリ秒 |
| 全部の階層（1,101枚）を開いて動かす | なし | （開けない） | 52ミリ秒 | 56ミリ秒 |
| 全部の階層（1,101枚）を開いて動かす | CPU 4倍 | （開けない） | 238ミリ秒 | 265ミリ秒 |

全部の階層を開くと、008 は 005 より1割ほど遅くなりました。例の形が違うので、005 の解説にある数字とは比べられません。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { example } from './example'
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

test('どのパーツも、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(14)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/[a-z-]+)$/.test(x))).toEqual([])
  // composite は、カードの Props を知らない
  for (const name of ['TreeBoard', 'Workspace']) expect(files[`./parts/${name}.tsx`]).not.toMatch(/title|note|onMove/)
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

const columnsOf = (id: string) => [
  { id: 'todo' as const, label: '左', cards: id === 'abc' ? [] : [{ id: `${id}${'abc'[id.length]}`, title: `作業${id}` }] },
  { id: 'done' as const, label: '右', cards: [] },
]

test('カードの操作を足すのは renderCard だけで、再帰の全部の階層に効く', () => {
  const onCopy = vi.fn()
  render(
    <TreeBoard
      rootId=""
      columnsOf={columnsOf}
      isOpen={() => true}
      renderColumns={(columns) => (
        <Columns
          columns={columns}
          renderCard={({ id, title }) => (
            <Card title={title} note="" actions={<button onClick={() => onCopy(id)}>複製</button>} />
          )}
        />
      )}
      renderInside={(_, board) => board}
    />,
  )
  for (const button of screen.getAllByRole('button', { name: '複製' })) fireEvent.click(button)
  expect(onCopy.mock.calls).toEqual([['a'], ['ab'], ['abc']])
})

test('組み立ての間違いのうち、型エラーになるもの', () => {
  const board = { rootId: '', columnsOf, isOpen: () => false }
  // @ts-expect-error renderInside を渡していない
  void (<TreeBoard {...board} renderColumns={() => null} />)
  // @ts-expect-error columnsOf の戻り値にないフィールドを使っている
  void (<TreeBoard {...board} renderColumns={() => null} renderInside={(card) => card.due} />)
  // @ts-expect-error コンポーネントが必須にしている Props（note）を渡していない
  void (<TreeBoard {...board} renderColumns={() => null} renderInside={(card) => <Card title={card.title} actions="" />} />)
  // @ts-expect-error renderCard を渡していない
  void (<Columns columns={columnsOf('')} />)
})

test('受け取った board を置き忘れても型エラーにならず、下の階層が出ない', () => {
  render(
    <TreeBoard
      rootId=""
      columnsOf={columnsOf}
      isOpen={() => true}
      renderColumns={(columns) => <Columns columns={columns} renderCard={(card) => card.title} />}
      renderInside={(card) => <h2>{card.title}の中</h2>}
    />,
  )
  expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1)
  expect(screen.queryByText('作業a')).toBeNull()
})

test('render prop の中で直接フックを呼ぶと、カードが増えたときにエラーになる', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const list = (ids: string[]) => [{ id: 'x', label: '列', cards: ids.map((id) => ({ id })) }]
  const useRender = ({ id }: { id: string }) => useState(id)[0]
  const { rerender } = render(<Columns columns={list(['a'])} renderCard={useRender} />)
  expect(() => rerender(<Columns columns={list(['a', 'b'])} renderCard={useRender} />)).toThrow(/more hooks/)
  // コンポーネントに分ければ、カードごとに state を持てる
  const Name = ({ id }: { id: string }) => useState(id)[0]
  cleanup()
  const ok = render(<Columns columns={list(['a'])} renderCard={(card) => <Name id={card.id} />} />)
  ok.rerender(<Columns columns={list(['a', 'b'])} renderCard={(card) => <Name id={card.id} />} />)
  expect(ok.container.textContent).toBe('列 2ab')
})
```

## ほかの方式との違い

| | [004 React コンポーネント](../004-react-parts/README.md) | [005 composite の入れ子](../005-nested-composites/README.md) | 008 この案 |
| --- | --- | --- | --- |
| 末端のパーツに値を届ける方法 | Context と、つなぐコンポーネント | 段ごとに Props で渡し直す | `App.tsx` のクロージャから、直接 Props で渡す |
| composite が受け取るもの | （composite がない） | コンポーネント（`parts`） | render prop と React 要素 |
| 末端の Props の型を書く場所 | そのパーツだけ | そのパーツと、使う composite | そのパーツだけ |
| カードに操作を足すとき | 組み立てと `Card` を直す見込み（試していない） | 間の composite も直す | `App.tsx` だけを直す |
| 中身を差し替える方法 | JSX を書き換える | `replace` | render prop を書き換える |
| `App.tsx` の行数 | 例の画面が違うので比べない | 55行 | 91行 |

Context でも、途中のコンポーネントに Props を通さずに済みます。違いは、008 では値の出どころが `App.tsx` の中で見え、渡し忘れが型エラーになることです。

使い分けの目安は、画面の作りが決まっていて何度も置くなら 005、カードの中身がよく変わるなら 008 です。

## 弱い点とオーナーの指摘

弱い点：

- **`App.tsx` の入れ子が深い。** `Workspace` → `TreeBoard` → `Columns` → `Card` と、render prop が重なる。カードの種類が増えると、読みにくくなる見込み。
- **組み立てた結果を、そのままでは再利用できない。** 005 の `TaskWorkspace` にあたるものがなく、`App` の中の関数 `workspace` で使い回した。別のファイルで使うには、`rows` や `move` を受け取るコンポーネントに包むことになり、そこでは Props の渡し直しが戻る。
- **composite の state を使う操作には、効き目がない。** 「全部閉じる」では、005 より直すファイルが増えた。
- **置き忘れに気づきにくい。** `board` を使わなくても、型エラーにも実行時エラーにもならない。
- **再レンダリングを止めにくい。** render prop は `App` や `Workspace` が再レンダリングされるたびに新しくなりうるので、`Card` の手前で止まらない。1件動かすと、見えているカードが全部再レンダリングされるのは 005 と同じ。
- **1件動かすと、派生状態を全件分再計算する。** 001・005 と同じ弱い点。

オーナーの指摘：まだない。
