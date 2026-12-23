# 003 共有の表でつなぐ

## 狙い

アプリを作る人が、1,000件を超えるタスクでも、**動かした所だけを再レンダリングするパーツ**を作れるようにするための方式です。

この案で確かめたいことは1つです。パーツどうしは引数の受け渡しもイベントも使わず、真ん中に置いた「タスクの表」の、読みたい項目と書きたい項目だけを宣言する形にすると、再レンダリングの範囲とパーツの独立がどうなるか。[001](../001-typed-ports/README.md) と [002](../002-event-stream/README.md) は、タスクが1件変わると全件を再計算し、UI も再レンダリングしていました。

決まりは3つだけです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/table` と React だけ。
2. パーツは、使う項目の名前と型だけを自分のファイルに書く。どのパーツがその項目を作り、書くかは知らない。
3. ほかの項目から計算できるもの（件数・上位の状態・ボードの列）も、表の項目として足す。

結果を先に書くと、**下の作業を1件動かす速さは、11,020件で 001・002 の3倍あまりになりました。上位をまとめて動かす速さはあまり変わらず、開くときと枝を選ぶときは遅くなりました**（[確かめたこと](#確かめたこと)）。

## 全体の形

```mermaid
flowchart LR
  subgraph L["計算するパーツ（項目を足す）"]
    direction TB
    C["下の件数"]
    S["上位にもある状態"]
    K["状態の列"]
  end
  subgraph T["タスクの表（1行が1つのタスク）"]
    direction TB
    F["はじめからある項目<br/>parentId / title / status / picked"]
    G["足した項目<br/>count / state / columns"]
  end
  subgraph V["UI のパーツ"]
    direction TB
    B["ボード"]
    M["枝の一覧"]
  end
  L <-->|読む・足す| T
  T -->|要るセルだけ読む| V
  B -->|state に書く| T
  M -->|picked に書く| T
  T <-->|書かれたセルだけ| D["保存のパーツ"]
```

| 登場するもの | 形 | 知っているもの |
| --- | --- | --- |
| 計算するパーツ | 表を受け取り、1行分の計算（と、書かれたときの書き方）を返す関数 | 自分が使う項目の名前と型だけ |
| UI のパーツ | 表を Props で受け取る、ふつうの React コンポーネント | 同上。セルは `useCell` で読む |
| 保存のパーツ | 1セルを読む・書く関数の組 | 表の中身は知らない |
| 組み立て | 表に項目を足し、画面に UI のパーツを置く | 全部のパーツ |

表の「セル」は、1つのタスクの1つの項目です。計算するセルは、計算の途中で読んだセルを依存先として記録し、そのどれかが変わったときだけ再計算します（signals や computed と呼ばれる仕組みと同じです）。

**「動かす」という命令はありません。** ボードは、上位のカードの `state` に「終わった」と書くだけです。`state` を足したパーツが、それを下の作業の `status` へ書き直します。

## 共通ライブラリ

2ファイル、合わせて168行です。001（115行）、002（126行）より長くなりました。

**`library/cell.ts`** 表の1セル。依存先を自動で記録し、変わったものだけを再計算する

```ts
import { shallow } from 'zustand/vanilla/shallow'
import { createStore, type StoreApi } from 'zustand/vanilla'

/** 表の1セル。make があれば、ほかのセルから計算する。 */
export type Cell<T> = {
  value: T
  make?: () => T
  save?: (now: T) => void
  /** 画面が読んだセルにだけ作る。 */
  store?: StoreApi<T>
  from: Set<Cell<any>>
  users: Set<Cell<any>>
  stale: boolean
  madeAt: number
  changedAt: number
}

let clock = 1
let reader: Cell<any> | undefined
let depth = 0
let waiting = new Set<Cell<any>>()

const blank = () => ({ from: new Set<Cell<any>>(), users: new Set<Cell<any>>(), madeAt: 0, changedAt: 0 })
export const written = <T>(value: T, save: (now: T) => void): Cell<T> => ({ ...blank(), value, save, stale: false })
export const computed = <T>(make: () => T): Cell<T> => ({ ...blank(), value: undefined as T, make, stale: true })

/** 古くなったセルを再計算する。読んだセルがどれも変わっていなければ、計算しない。 */
function refresh<T>(cell: Cell<T>) {
  if (!cell.stale || !cell.make) return
  const changed = (used: Cell<any>) => (refresh(used), used.changedAt > cell.madeAt)
  if (cell.madeAt === 0 || [...cell.from].some(changed)) {
    for (const used of cell.from) used.users.delete(cell)
    cell.from.clear()
    const outer = reader
    reader = cell
    try {
      const next = cell.make()
      if (cell.madeAt === 0 || !shallow(next, cell.value)) {
        cell.value = next
        cell.changedAt = clock
      }
    } finally {
      reader = outer
    }
    cell.madeAt = clock
  }
  cell.stale = false
}

/** セルを読む。計算の途中なら、どのセルを読んだかを依存先として記録する。 */
export function read<T>(cell: Cell<T>): T {
  refresh(cell)
  if (reader) {
    reader.from.add(cell)
    cell.users.add(reader)
  }
  return cell.value
}

export function storeOf<T>(cell: Cell<T>): StoreApi<T> {
  refresh(cell)
  return (cell.store ??= createStore<T>(() => cell.value))
}

function spoil(cell: Cell<any>) {
  waiting.add(cell)
  for (const user of cell.users) {
    if (user.stale) continue
    user.stale = true
    spoil(user)
  }
}

export function write<T>(cell: Cell<T>, value: T) {
  if (Object.is(cell.value, value)) return
  cell.value = value
  cell.changedAt = ++clock
  spoil(cell)
}

/** 中で書いた分を、終わってからまとめて画面と保存先へ届ける。 */
export function together(work: () => void) {
  depth++
  try {
    work()
  } finally {
    depth--
    if (depth === 0) {
      const cells = waiting
      waiting = new Set()
      for (const cell of cells) if (cell.store) storeOf(cell).setState(cell.value, true)
      for (const cell of cells) cell.save?.(cell.value)
    }
  }
}
```

**`library/table.ts`** セルを項目ごとにまとめ、パーツに見せる形にする

```ts
import { useStore } from 'zustand'
import type { StoreApi } from 'zustand/vanilla'
import { computed, read, storeOf, together, write, written, type Cell } from './cell'

/** 読める項目。行の id を渡すと、その行のセルだけを読む。 */
export type Column<T, Key = string> = { get: (key: Key) => T; store: (key: Key) => StoreApi<T> }
/** 書ける項目。 */
export type Open<T> = Column<T> & { set: (id: string, value: T) => void }
/** はじめから表にある項目。値から、その値を持つ行を引ける。 */
export type Source<T> = Open<T> & { rows: Column<string[], T> }

/** 計算する項目。set があれば、書かれたときに、ほかの項目へどう書くかも決める。 */
type Rule = { get: (id: string) => any; set?: (id: string, value: any) => void }
type Added<R extends Rule> = R extends { set: (id: string, value: any) => void }
  ? Open<ReturnType<R['get']>>
  : Column<ReturnType<R['get']>>

type Table<Columns> = {
  columns: Columns
  /** 項目を1つ足す。パーツには、ここまでにある項目と、自分の項目のほかの行の読み方を渡す。 */
  add: <N extends string, R extends Rule>(
    name: N extends keyof Columns ? `もうある項目：${N}` : N,
    part: (table: Columns, own: (id: string) => ReturnType<R['get']>) => R,
  ) => Table<Columns & Record<N, Added<R>>>
}

type Keep = { load: (name: string, id: string, first: any) => any; save: (name: string, id: string, now: any) => void }

function column<T, Key>(make: (key: Key) => Cell<T>): Column<T, Key> {
  const cells = new Map<Key, Cell<T>>()
  function cellOf(key: Key) {
    const cell = cells.get(key) ?? make(key)
    cells.set(key, cell)
    return cell
  }
  return { get: (key) => read(cellOf(key)), store: (key) => storeOf(cellOf(key)) }
}

function source<T>(name: string, first: Map<string, T>, keep: Keep): Source<T> {
  const cells = new Map(
    [...first].map(([id, value]) => [id, written<T>(keep.load(name, id, value), (now) => keep.save(name, id, now))]),
  )
  const groups = computed(() => Map.groupBy(cells.keys(), (id) => read(cells.get(id)!)))
  return {
    ...column((id: string) => cells.get(id)!),
    set: (id, value) => together(() => write(cells.get(id)!, value)),
    rows: column((value: T) => computed(() => read(groups).get(value) ?? [])),
  }
}

export function createTable<Row extends { id: string }>(first: Row[], keep: Keep) {
  type Sources = { [K in Exclude<keyof Row, 'id'>]: Source<Row[K]> }
  const names = Object.keys(first[0]!).filter((name) => name !== 'id') as (keyof Row & string)[]
  const sources = names.map((name) => [name, source(name, new Map(first.map((row) => [row.id, row[name]])), keep)])

  function tableOf<Columns>(columns: Columns): Table<Columns> {
    return {
      columns,
      add(name, part) {
        const { get, set } = part(columns, (id) => added.get(id))
        const added: Column<any> = column((id: string) => computed(() => get(id)))
        const open = set && { set: (id: string, value: unknown) => together(() => set(id, value)) }
        return tableOf({ ...columns, [name]: { ...added, ...open } } as any)
      },
    }
  }
  return tableOf(Object.fromEntries(sources) as Sources)
}

/** 1セルを読み、そのセルが変わったときだけ再レンダリングする。 */
export function useCell<T, Key>(column: Column<T, Key>, key: Key): T {
  return useStore(column.store(key))
}
```

- **読んだだけで、依存関係になる。** `count` の計算が `status` のセルを読めば、そのセルが変わったときに再計算します。どのセルを読むかを、別に書く必要はありません。
- **計算しても同じ値なら、そこで止まる。** 件数が変わっても `state` が「進行中」のままなら、その上位が入っている列は再計算しません。
- **1回の書き込みは、まとめて届ける。** 上位の `state` に書いて下の作業が100件変わっても、画面と保存先に届くのは、全部書き終わってからです。
- **画面が読むセルは、Zustand の store になる。** `useCell` は、1セル分の store を Zustand の `useStore` で読みます。

パーツが宣言するのは、項目の3つの型です。

| 型 | できること | 例 |
| --- | --- | --- |
| `Column` | 読む | `title` `count` `columns` |
| `Open` | 読む・書く | `state` |
| `Source` | 読む・書く・値から行を引く（`rows`） | `parentId` から子を引く、`picked` から選ばれた行を引く |

## パーツ群

6種類です。001・002 にあった「枝を行に並べる」は、枝の一覧が自分の子を読んで入れ子に描くので、要らなくなりました。

| パーツ | 読む項目 | 書く・足す項目 |
| --- | --- | --- |
| `count-below` 下の件数を数える | `parentId` `status` | 項目 `count` を足す |
| `branch-state` 上位にもある状態 | `parentId` `status` `count` | 項目 `state` を足す。書かれたら `status` に書く |
| `status-columns` 状態の列に分ける | `parentId` `state` | 項目 `columns` を足す |
| `saved-cells` 状態の永続化 | （書かれたセル） | なし |
| `BranchList` 枝の一覧 | `parentId` `title` `count` `picked` | `picked` に書く |
| `Board` 列とカード | `parentId` `title` `count` `state` `columns` `picked` | `state` に書く |

足す項目の名前は、パーツではなく組み立てが決めます。

### 非UI のパーツ

**`parts/count-below.ts`**

```ts
import type { Column, Source } from '../library/table'

type Status = 'todo' | 'doing' | 'done'
type Count = { todo: number; doing: number; done: number }
type Needs = { parentId: Source<string | null>; status: Column<Status> }

/** 行の下にある、いちばん下の作業の件数。すぐ下の行の件数を足すだけ。 */
export function countBelow({ parentId, status }: Needs, own: (id: string) => Count) {
  function get(id: string): Count {
    const below = parentId.rows.get(id)
    const count = { todo: 0, doing: 0, done: 0 }
    if (below.length === 0) count[status.get(id)] = 1
    for (const child of below.map(own)) for (const s of ['todo', 'doing', 'done'] as const) count[s] += child[s]
    return count
  }
  return { get }
}
```

**`parts/branch-state.ts`**

```ts
import type { Column, Open, Source } from '../library/table'

type Status = 'todo' | 'doing' | 'done'
type Count = { todo: number; doing: number; done: number }
type Needs = { parentId: Source<string | null>; status: Open<Status>; count: Column<Count> }

/** 上位にもある状態。読むと下の件数から決まり、書くと下の作業が動く。 */
export function branchState({ parentId, status, count }: Needs) {
  function get(id: string): Status {
    const { todo, doing, done } = count.get(id)
    if (todo + doing === 0) return 'done'
    return doing + done === 0 ? 'todo' : 'doing'
  }
  function leavesOf(id: string): string[] {
    const below = parentId.rows.get(id)
    return below.length === 0 ? [id] : below.flatMap(leavesOf)
  }
  function set(id: string, to: Status) {
    // 上位を「進行中」にしても、済んだ作業は戻さない
    const keepDone = to === 'doing' && get(id) !== 'done'
    for (const leaf of leavesOf(id)) if (!(keepDone && status.get(leaf) === 'done')) status.set(leaf, to)
  }
  return { get, set }
}
```

**`parts/status-columns.ts`**

```ts
import type { Column, Source } from '../library/table'

type Status = 'todo' | 'doing' | 'done'
type Needs = { parentId: Source<string | null>; state: Column<Status> }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

/** すぐ下の行の id を、状態の列に分ける。 */
export function statusColumns({ parentId, state }: Needs) {
  function get(id: string) {
    const below = Map.groupBy(parentId.rows.get(id), (child) => state.get(child))
    return (['todo', 'doing', 'done'] as const).map((to) => ({ id: to, label: LABELS[to], cards: below.get(to) ?? [] }))
  }
  return { get }
}
```

**`parts/saved-cells.ts`**

```ts
type Needs = { key: string; storage: Pick<Storage, 'getItem' | 'setItem'> }

/** 書かれたセルだけを、1セルずつ保存する。 */
export function savedCells({ key, storage }: Needs) {
  const place = (name: string, id: string) => `${key}/${name}/${id}`
  return {
    load(name: string, id: string, first: unknown) {
      const text = storage.getItem(place(name, id))
      return text === null ? first : JSON.parse(text)
    },
    save: (name: string, id: string, now: unknown) => storage.setItem(place(name, id), JSON.stringify(now)),
  }
}
```

### UI のパーツ

**`parts/BranchList.tsx`**

```tsx
import { useCell, type Column, type Source } from '../library/table'

type Needs = {
  parentId: Source<string | null>
  title: Column<string>
  count: Column<{ todo: number; doing: number; done: number }>
  picked: Source<boolean>
}

function Branch({ table, id, depth }: { table: Needs; id: string; depth: number }) {
  const below = useCell(table.parentId.rows, id)
  const title = useCell(table.title, id)
  const { todo, doing, done } = useCell(table.count, id)
  const picked = useCell(table.picked, id)
  function pick() {
    for (const before of table.picked.rows.get(true)) table.picked.set(before, false)
    table.picked.set(id, true)
  }
  if (below.length === 0) return null
  return (
    <>
      <button
        aria-pressed={picked}
        onClick={pick}
        style={{ display: 'block', width: '100%', textAlign: 'left', paddingLeft: 8 + depth * 16 }}
      >
        {title} {done} / {todo + doing + done}
      </button>
      {below.map((child) => (
        <Branch key={child} table={table} id={child} depth={depth + 1} />
      ))}
    </>
  )
}

export function BranchList({ table }: { table: Needs }) {
  const top = useCell(table.parentId.rows, null)
  return (
    <nav aria-label="上位のタスク">
      {top.map((id) => (
        <Branch key={id} table={table} id={id} depth={0} />
      ))}
    </nav>
  )
}
```

**`parts/Board.tsx`**

```tsx
import { memo } from 'react'
import { useCell, type Column, type Open, type Source } from '../library/table'

type Status = 'todo' | 'doing' | 'done'
type Needs = {
  parentId: Source<string | null>
  title: Column<string>
  count: Column<{ todo: number; doing: number; done: number }>
  state: Open<Status>
  columns: Column<{ id: Status; label: string; cards: string[] }[]>
  picked: Source<boolean>
}

/** 同じ列のほかのカードが動いても再レンダリングしないように、memo で包む。 */
const Card = memo(function Card({ table, id, levels }: { table: Needs; id: string; levels: number }) {
  const title = useCell(table.title, id)
  const { todo, doing, done } = useCell(table.count, id)
  const state = useCell(table.state, id)
  const upper = useCell(table.parentId.rows, id).length > 0
  const columns = useCell(table.columns, id)
  return (
    <article aria-label={title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
      {title} {upper && `${done} / ${todo + doing + done}`}
      <div>
        {columns
          .filter((to) => to.id !== state)
          .map((to) => (
            <button key={to.id} aria-label={`${title}を${to.label}へ`} onClick={() => table.state.set(id, to.id)}>
              {to.label}へ
            </button>
          ))}
      </div>
      {upper && levels > 1 && <Columns table={table} id={id} levels={levels - 1} />}
    </article>
  )
})

function Columns({ table, id, levels }: { table: Needs; id: string; levels: number }) {
  const columns = useCell(table.columns, id)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8 }}>
      {columns.map((column) => (
        <section key={column.id} aria-label={column.label} style={{ background: '#eef1f5', padding: 8 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>
            {column.label} {column.cards.length}
          </h3>
          {column.cards.map((card) => (
            <Card key={card} table={table} id={card} levels={levels} />
          ))}
        </section>
      ))}
    </div>
  )
}

/** 選ばれた行の下を、levels 段までのボードにする。 */
export function Board({ table, levels }: { table: Needs; levels: number }) {
  return useCell(table.picked.rows, true).map((id) => <Columns key={id} table={table} id={id} levels={levels} />)
}
```

## 組み立て

**`assemble.tsx`**

```tsx
import { createTable } from './library/table'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchState } from './parts/branch-state'
import { countBelow } from './parts/count-below'
import { savedCells } from './parts/saved-cells'
import { statusColumns } from './parts/status-columns'

type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status; picked: boolean }

export function assemble(first: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>) {
  const table = createTable(first, savedCells({ key: 'tasks', storage }))
    .add('count', countBelow)
    .add('state', branchState)
    .add('columns', statusColumns).columns

  function Screen() {
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <BranchList table={table} />
        <Board table={table} levels={2} />
      </div>
    )
  }
  return { Screen, table }
}
```

`add` は、そこまでに足した項目しかパーツに渡しません。`count` より先に `state` を足すと、型エラーになります。

選んだ枝も、別の場所には置かず、表の `picked` という項目にしました。

動かすための残りのファイルです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 例のデータ。001・002 と同じ、いちばん下の作業が7件のもの。`picked` だけ足した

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
  return { id, parentId: above[depth - 1] ?? null, title, status: status ?? 'todo', picked: i === 0 }
})
```

## 確かめたこと

`node scripts/try-approach.mjs approaches/003-shared-table /tmp/try` で、このファイルのコードを取り出し、型の確認・下の9つのテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 001・002 と、速さを比べる

同じ例を3つの案に入れ、ビルドしたものを Chromium で開きました。押してから、React が画面を書き換え、ブラウザが配置を計算し終わるまでの真ん中の値です（ミリ秒）。順番を逆にして2回測り、2回の値を並べました。

| 件数 | 操作 | 001 | 002 | 003 |
| --- | --- | --- | --- | --- |
| 1,102件 | 内側のカードを1枚動かす | 4.6 / 3.9 | 5.2 / 4.0 | **2.1 / 1.9** |
| 1,102件 | 外側のカード（上位）を動かす | 5.7 / 4.2 | 6.7 / 4.7 | 5.1 / 3.9 |
| 1,102件 | 枝を選び直す | 3.1 / 2.3 | 3.1 / 2.3 | 3.4 / 2.6 |
| 11,020件 | 内側のカードを1枚動かす | 22.8 / 21.8 | 22.5 / 22.2 | **6.2 / 6.9** |
| 11,020件 | 外側のカード（上位）を動かす | 24.1 / 24.8 | 24.5 / 25.2 | 19.8 / 19.3 |
| 11,020件 | 枝を選び直す | 7.6 / 6.7 | 6.1 / 6.2 | 8.6 / 8.4 |

- **1件動かすのは速くなった。** CPU を4分の1に遅くすると差が見える。11,020件で、001 が91〜99ミリ秒、002 が102〜109ミリ秒、この案が28〜30ミリ秒だった。
- **上位を動かすのは、あまり変わらない。** 下の作業が全部変わるので、動いた所だけを計算しても量が多い。
- **開くのは遅くなった。** 11,020件で、最初に画面が出るまで、001 が156〜188ミリ秒、002 が156〜164ミリ秒、この案が256〜280ミリ秒。CPU を4分の1に遅くすると、001・002 が0.5〜0.6秒、この案が0.9秒だった。
- **1,102件では、どれも十分に速い。** CPU を4分の1に遅くしても、001 の1件の移動は17〜22ミリ秒だった。速さだけを理由にこの案を選ぶのは、数千件を超えてからでよい。

### そのほか

- **再レンダリングするのは、変わった作業とその上位だけ。** 「入力の確認」を「これから」に動かすと、再レンダリングしたのは5行（動かした枝、その下で変わった作業2件、上位の2件）だけだった。
- **ただし、上位のカードが列を移ると、その中は再マウントされる。** 内側のカードを動かして、外側のカードの状態も変わったときは、となりの内側のカードも再レンダリングした。
- **React Compiler だけでは足りなかった。** UI のコンポーネントは6つとも変換されたが、列のカードの並びが変わると、動いていないカードも再レンダリングした。カードを React の `memo` で包むと止まった。
- **パーツは独立している。** 6種類のパーツの import は、`react` と `library/table` だけだった。
- **合わないパーツは、型エラーになる。** まだない項目を読む・型が違う・同じ名前の項目を2回足す・計算する項目に書く・合わない値を書く、の5つを確かめた。
- **間に入る変更は、001 と同じくらい楽だった。** 動かす前に「動かしますか」と確かめるパーツを、`state` を読んで別の項目 `asked` を足す形で作った。前からあるファイルで直したのは、組み立ての +4 −2 だけ（001 も +4 −2、002 は前からあるパーツも直した）。断ると、画面も保存も変わらなかった。
- **サマリーを外すのは、組み立ての2行だけ。** 残りの型の確認が通った。
- **保存も、書いたセルだけになった。** 枝を選んで作業を1件動かすと、`localStorage` に増えたのは3つ（選びを外した行・選んだ行・動かした作業）だった。Chromium で開き直しても、選んだ枝と件数が残っていた。

作りながら分かったこと：

- 命令をなくせたのは、`state` を「読むと下から決まり、書くと下へ届く」項目にできたから。001 の「枝を動かす」と「状態を決める」が、1つのパーツにまとまった。
- 選んだ枝を項目にすると、枝の一覧で再レンダリングするのは、選びを外した行と選んだ行だけで済む見込み（数えてはいない）。そのかわり「選べるのは1つだけ」を、書く側のパーツが守ることになった。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import { example } from './example'
import { computed, read, storeOf, together, write, written } from './library/cell'
import * as table from './library/table'
import { createTable, type Column, type Open } from './library/table'
import { branchState } from './parts/branch-state'
import { countBelow } from './parts/count-below'

// 画面のどのパーツが、どの行の項目を読み直したかを数える
vi.mock('./library/table', { spy: true })
afterEach(cleanup)

function memory() {
  const kept = new Map<string, string>()
  return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const idOf = (title: string) => example.find((t) => t.title === title)!.id
const titleOf = (id: unknown) => example.find((t) => t.id === id)?.title

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(6)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/table)$/.test(x))).toEqual([])
})

test('上位のカードを動かすと、下の作業が動き、サマリーの件数も変わる', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  fireEvent.click(screen.getByRole('button', { name: '古いデータの移行を終わったへ' }))
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(columnOf('取引先の移行')).toBe('終わった')
})

test('内側のボードで動かしても、外側のカードとサマリーが合う', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  fireEvent.click(screen.getByRole('button', { name: '取引先の移行を終わったへ' }))
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 2')
  expect(columnOf('古いデータの移行')).toBe('進行中')
})

test('上位を進行中にしても、済んだ作業は戻らない', () => {
  const { table } = assemble(example, memory())
  table.state.set(idOf('受注の受付'), 'doing')
  expect(table.count.get(idOf('受注の受付'))).toEqual({ todo: 0, doing: 2, done: 2 })
})

test('選んだ枝にボードが絞られ、作り直しても残っている。保存するのは書いたセルだけ', () => {
  const storage = memory()
  const first = assemble(example, storage)
  render(<first.Screen />)
  fireEvent.click(branch(/^入力の確認/))
  fireEvent.click(screen.getByRole('button', { name: '与信の照合を進行中へ' }))
  cleanup()
  expect([...storage.kept.keys()].sort()).toEqual(
    [`picked/${idOf('受注システムの入れ替え')}`, `picked/${idOf('入力の確認')}`, `status/${idOf('与信の照合')}`].map((k) => `tasks/${k}`).sort(),
  )
  const second = assemble(example, storage)
  render(<second.Screen />)
  expect(branch(/^入力の確認/).getAttribute('aria-pressed')).toBe('true')
  expect(columnOf('与信の照合')).toBe('進行中')
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
})

test('動かしたとき、再レンダリングするのは、変わった作業とその上位だけ', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  const useCell = vi.mocked(table.useCell)
  function drawnBy(button: string) {
    useCell.mockClear()
    fireEvent.click(screen.getByRole('button', { name: button }))
    return [...new Set(useCell.mock.calls.map(([, key]) => titleOf(key)))].sort()
  }
  expect(drawnBy('入力の確認をこれからへ')).toEqual(
    ['受注システムの入れ替え', '受注の受付', '入力の確認', '必須の項目', '在庫との照合'].sort(),
  )
  // 上位のカードが列を移ると、その中のボードは再マウントされる
  expect(drawnBy('受注の移行を進行中へ')).toEqual(
    ['受注システムの入れ替え', '古いデータの移行', '受注の移行', '取引先の移行'].sort(),
  )
})

test('計算のパーツは、小さい表を1つ作るだけで確かめられる', () => {
  const rows = [
    { id: 'a', parentId: null, status: 'todo' as const },
    { id: 'b', parentId: 'a', status: 'done' as const },
    { id: 'c', parentId: 'a', status: 'todo' as const },
  ]
  const { columns } = createTable(rows, { load: (_name, _id, first) => first, save: () => {} }).add('count', countBelow)
  expect(columns.count.get('a')).toEqual({ todo: 1, doing: 0, done: 1 })
})

test('続けて書いても、届くのは最後の値が1回だけ。変わらない計算の先は、再計算しない', () => {
  const n = written(1, () => {})
  const odd = computed(() => read(n) % 2)
  const label = vi.fn(() => (read(odd) ? '奇数' : '偶数'))
  const both = computed(label)
  const seen = vi.fn()
  storeOf(both).subscribe(seen)
  together(() => {
    write(n, 2)
    write(n, 3)
  })
  expect(label).toHaveBeenCalledTimes(1)
  together(() => {
    write(n, 5)
    write(n, 6)
  })
  expect(seen.mock.calls).toEqual([['偶数', '奇数']])
})

test('表に合わないパーツは、型エラーになる', () => {
  const { columns, add } = createTable(example, { load: (_name, _id, first) => first, save: () => {} })
  // @ts-expect-error 表に count がまだない
  void (() => add('state', branchState))
  // @ts-expect-error title は文字で、数ではない
  void (() => add('long', ({ title }: { title: Column<number> }) => ({ get: (id: string) => title.get(id) > 9 })))
  // @ts-expect-error status は、もうある
  void (() => add('status', countBelow))
  const counted = add('count', countBelow)
  // @ts-expect-error count は計算する項目なので、書けない
  void (() => counted.add('x', ({ count }: { count: Open<{ done: number }> }) => ({ get: count.get })))
  // @ts-expect-error picked に入るのは true か false だけ
  void (() => columns.picked.set('t1', 'yes'))
})
```

## ほかの方式との違い

| 方式 | パーツが知っているもの | この案との違い |
| --- | --- | --- |
| [001 引数と戻り値の型でつなぐ](../001-typed-ports/README.md) | 自分の引数・Props と戻り値だけ | 001 は一覧をまるごと引数で渡す。引数の名前はパーツごとに自由で、組み立てが合わせる。この案は、項目の名前を全部のパーツでそろえる代わりに、つなぐ記述が要らず、セルの単位で届く |
| [002 イベントでつなぐ](../002-event-stream/README.md) | イベントの名前 | 002 は「起きたこと」をイベントで発行する。この案にあるのは「いまの値」だけで、何が起きたかは残らない |
| 1つの store を、みんなが直接読む | store の形の全部 | この案のパーツは、使う項目だけを宣言するので、その項目がある別の表にもそのまま置ける。計算した値も、はじめからある値と同じに読める |
| 表計算ソフト | セルの場所 | 考え方は近い。この案は、場所ではなく項目の名前と行の id で読む |

使い分けは、**何を一番速くしたいか、何が残ってほしいか**で決まります。件数が多く、1件ずつの操作が多いならこの案、「何が起きたか」を記録や通知に使うなら 002、件数が少なく、つながりを1か所で読みたいなら 001 が向いています。

## 弱い点とオーナーの指摘

弱い点：

- **行が増えたり減ったりしない。** 表の行は、開いたときに決まる。タスクを足す・消すパーツは、いまの共通ライブラリでは作れない。→ A-006（#245）で試す。
- **「何が起きたか」が残らない。** 002 で足した「動かした記録」は、この案では作っていない。表には作業の行しかなく、順番のある記録の置き場所がないため、表をもう1つ置くなどの工夫が要る見込み。
- **開くときと、枝を選ぶときは遅くなった。** 枝の一覧が、下に何もない作業の分もコンポーネントを作る（何も描かない）。これが主な理由という見込みで、確かめてはいない。
- **項目の名前が、全部のパーツの共通の約束になる。** `count` の意味や形を変えると、読むパーツを全部直す。001 のように、組み立てで引数の名前を合わせることはできない。
- **誰が書いたかを、たどりにくい。** `status` に書けるパーツは、いくつでも置ける。どれが書いたかは、名前で検索しないと分からない。001・002 にあった、依存関係の図を出す機能もない。
- **共通ライブラリが難しい。** 依存先を記録して再計算する `cell.ts` は、001・002 のどのコードよりも読みにくい。間違えると、古い値が残る。
- **「選べるのは1つだけ」を、表は守らない。** 別のパーツも `picked` に書くと、2つ選ばれることがある。
- **一度読んだセルは、消えない。** 画面から外れた後も、変わるたびに再計算する。→ A-006（#245）で試す。
- `memo` を付け忘れても間違いは出ず、再レンダリングが増えるだけ。
- 書いたセルだけを保存するので、残りは元のデータに頼る。元のデータの id が変わると、保存した分が別の作業に付くことがある。
- UI のパーツも、共通ライブラリの `useCell` を使う。001 では、ふつうの props だけで済んだ。

オーナーの指摘：

- 2026-12-23：呼び名と用語を、001 と同じように React で使われている表現に直す。→ 直した。
