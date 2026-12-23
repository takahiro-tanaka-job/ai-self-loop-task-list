# 029 値の前提を branded type で表し、確かめた値だけをパーツに渡す

## 狙い

「親は子より前に並ぶ」のような、配列の型には出ない前提を branded type で表し、確かめた値しかパーツに渡せないようにするアーキテクチャです。

- **構成**：001 の依存性注入に、並べ直して型を付ける `treeOrder` と、型を保ったまま1つのフィールドを変える `mapField` を足す。順番を前提にするパーツは、引数の型を `TreeOrdered<T>` にする
- **状態の持ち方**：001 と同じく、1つの Zustand の store にタスクの全件を持つ。store の型も `TreeOrdered<Task>` なので、並んでいない配列は入らない
- **データフロー**：例のデータ・保存データ → `treeOrder` → store → 派生状態 → Props → UI → コールバック → アクション（`mapField` か `treeOrder`）→ store の単方向
- **依存の向き**：パーツどうしは import しない。型と、それを作れる関数は共通ライブラリの `tree.ts` だけに置き、パーツはそこから型を import する
- **トレードオフ**：前提を破るつなぎ方が、動かす前に型エラーになり、読む側では検証が要らない。一方、`as` と `any` では破れ、2つの値の間の前提は表せず、共通ライブラリが木の形（`id` と `parentId`）を知る

## 全体の形

```mermaid
flowchart LR
  X["例のデータ<br/>保存データ"] -->|"Task[]"| O["treeOrder<br/>並べ直して確かめる"]
  O -->|"TreeOrdered&lt;Task&gt;"| S["タスクの store"]
  S -->|"TreeOrdered"| R["count-below / branch-rows<br/>move-targets"]
  S -->|"readonly Item[]"| C["status-columns"]
  S -->|"TreeOrdered"| M["move-branch<br/>status だけを変える"]
  M -->|"mapField：TreeOrdered のまま"| S
  S -->|"TreeOrdered"| U["move-under<br/>親を変える"]
  U -->|"map：ただの配列になる"| O
```

決まりは4つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value`・`library/tree` と React だけ。
2. 順番を前提にするパーツは、引数の型を `TreeOrdered<T>` と書く。前提にしないパーツは、`readonly T[]` と書く。
3. `as TreeOrdered` を書いてよいのは `library/tree.ts` だけ。型では止められないので、テストで守る。
4. アプリの外から来た値（例のデータと保存データ）は、組み立ての入り口で `treeOrder` に通す。

`TreeOrdered` は、「`id` が重ならず、どの親も子より前にある」という意味です。親のないタスクや循環した親子があると、この条件は満たせません。

## 共通ライブラリ

3ファイル、157行です。`value.ts` と `app.ts` は 001 のままで、`tree.ts`（42行）を足しました。

**`library/tree.ts`** 並んでいることを表す型と、それを作る関数（この案で足したもの）

```ts
type Node = { id: string; parentId: string | null }

/** export しない。このファイルの関数を通らないと、下の型の値は作れない。 */
declare const ordered: unique symbol

/** id が重ならず、どの親も子より前にある配列。readonly なので、順番を変えるメソッドは呼べない。 */
export type TreeOrdered<T extends Node> = readonly T[] & { readonly [ordered]: true }

const isOrdered = <T extends Node>(rows: readonly T[]): rows is TreeOrdered<T> => {
  const seen = new Set<string | null>([null])
  return rows.every((row) => seen.has(row.parentId) && !seen.has(row.id) && seen.add(row.id))
}

/** 親が子より前に来るように並べる。もう並んでいれば、同じ配列を返す。木として正しくなければ、例外を投げる。 */
export const treeOrder = <T extends Node>(rows: readonly T[]): TreeOrdered<T> => {
  if (isOrdered(rows)) return rows
  const children = Map.groupBy(rows, (row) => row.parentId)
  const sorted: T[] = []
  const rest = (children.get(null) ?? []).toReversed()
  for (let row = rest.pop(); row; row = rest.pop()) {
    sorted.push(row)
    for (const child of (children.get(row.id) ?? []).toReversed()) rest.push(child)
    children.delete(row.id)
  }
  if (sorted.length !== rows.length || !isOrdered(sorted)) {
    throw new Error('木として並べられない。id が重なっているか、親がないか、親子が循環している')
  }
  return sorted
}

/** 1つのフィールドだけを変える。id と parentId は変えられないので、順番は確かめ直さなくてよい。変わらない行は、同じ参照のまま返す。 */
export const mapField = <T extends Node, K extends keyof T>(
  rows: TreeOrdered<T>,
  field: K extends keyof Node ? never : K,
  make: (row: T) => T[K],
): TreeOrdered<T> => {
  const next = rows.map((row) => {
    const made = make(row)
    return Object.is(made, row[field]) ? row : { ...row, [field]: made }
  })
  return next as readonly T[] as TreeOrdered<T>
}
```

- **symbol を export しません。** `[ordered]` は型だけにあり、実行時の値には何も付きません。ほかのファイルからは名前を書けないので、`as` か `any` を使わない限り、`TreeOrdered` は作れません。
- **`readonly T[]` に付けます。** `T[]` に付けると、`sort` と `push` で中身が変わっても型が残ってしまいます。
- **`map` と `filter` の結果は、ただの配列に戻ります。** 順番が保たれるとは限らないからです。保たれると分かっている「1つのフィールドだけの変更」には、`mapField` を使います。`id` と `parentId` を渡すと型エラーになります。

**`library/value.ts`** 001 と同じ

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

**`library/app.ts`** 001 と同じ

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

## パーツ群

11個です。UI の `BranchList`・`Board`・`TwoPanes` は、001 のコードを1文字も直していません。

| パーツ | 001 から | 受け取るタスクの型 | 戻り値・すること |
| --- | --- | --- | --- |
| `saved-value` 状態の永続化 | +9 −3 | （`T` のまま） | 保存データを `parse` に通してから使う |
| `move-branch` 枝を動かすアクション | +5 −6 | `TreeOrdered<T>` | `mapField` で `status` を変える |
| `move-under` 別の親へ移すアクション | 新しい | `TreeOrdered<T>` | 親を変え、`treeOrder` で並べ直す |
| `count-below` 下の件数を数える | +3 −2 | `TreeOrdered<Item>` | `counts` |
| `branch-rows` 枝を行に並べる | +2 −1 | `TreeOrdered<Item>` | `rows` |
| `move-targets` 移せる先を選ぶ | 新しい | `TreeOrdered<Item>` | `targets` |
| `status-columns` 状態の列に分ける | +1 −1 | `readonly Item[]` | `columnsOf` |
| `MoveUnder` 移す先を選ぶ | 新しい | — | （UI） |
| `BranchList` 枝の一覧 | 同じ | — | （UI） |
| `Board` 列とカード | 同じ | — | （UI） |
| `TwoPanes` 左右に並べる | 同じ | — | （UI） |

### 状態とアクション

**`parts/saved-value.ts`** `JSON.parse` の結果は `any` なので、そのままでは、どの型にも代入できてしまう。`parse` を必須の引数にした

```ts
import { state } from '../library/value'

type Needs<T> = {
  key: string
  first: T
  storage: Pick<Storage, 'getItem' | 'setItem'>
  /** 保存データを T にする。確かめられなければ例外を投げる。 */
  parse: (saved: unknown) => T
}

export const savedValue = <T>({ key, first, storage, parse }: Needs<T>) => {
  const text = storage.getItem(key)
  const { value, set } = state<T>(text === null ? first : parse(JSON.parse(text)))
  value.subscribe((now) => storage.setItem(key, JSON.stringify(now)))
  return { value, set }
}
```

**`parts/move-branch.ts`**

```ts
import { mapField, type TreeOrdered } from '../library/tree'
import type { Value } from '../library/value'

type Item = { id: string; parentId: string | null; status: 'todo' | 'doing' | 'done' }
type Needs<T extends Item> = { items: Value<TreeOrdered<T>>; save: (next: TreeOrdered<T>) => void }

export const moveBranch = <T extends Item>({ items, save }: Needs<T>) => {
  const move = (id: string, to: T['status']) => {
    const all = items.getState()
    const parents = new Set(all.map((t) => t.parentId))
    const branch = new Set([id])
    for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
    const leaves = all.filter((t) => branch.has(t.id) && !parents.has(t.id))
    // 上位を「進行中」にしても、済んだ作業は戻さない
    const keepDone = to === 'doing' && leaves.some((t) => t.status !== 'done')
    const moving = new Set(leaves.filter((t) => !(keepDone && t.status === 'done')).map((t) => t.id))
    save(mapField(all, 'status', (t) => (moving.has(t.id) ? to : t.status)))
  }
  return { move }
}
```

**`parts/move-under.ts`**

```ts
import { treeOrder, type TreeOrdered } from '../library/tree'
import type { Value } from '../library/value'

type Item = { id: string; parentId: string | null }
type Needs<T extends Item> = { items: Value<TreeOrdered<T>>; save: (next: TreeOrdered<T>) => void }

/** タスクを、子孫ごと別の親の下へ移す。自分の子孫の下へ移そうとすると、treeOrder が例外を投げる。 */
export const moveUnder = <T extends Item>({ items, save }: Needs<T>) => {
  const moveTo = (id: string, parentId: string) =>
    save(treeOrder(items.getState().map((t) => (t.id === id && t.parentId !== parentId ? { ...t, parentId } : t))))
  return { moveTo }
}
```

`move-under` で `treeOrder` を呼び忘れると、`save` に `TreeOrdered` でない配列を渡すことになり、型エラーになります。010 で起きた不具合は、ここで止まります。

### 派生状態

**`parts/count-below.ts`** 直したのは型とコメントだけ

```ts
import type { TreeOrdered } from '../library/tree'
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; status: 'todo' | 'doing' | 'done' }
type Count = { todo: number; doing: number; done: number }

export const countBelow = ({ items }: { items: Value<TreeOrdered<Item>> }) => {
  const counts = derive([items], (all) => {
    const parents = new Set(all.map((t) => t.parentId))
    const byId = new Map<string, Count>(all.map((t) => [t.id, { todo: 0, doing: 0, done: 0 }]))
    // 後ろから足し上げる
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

**`parts/branch-rows.ts`** 直したのは型だけ

```ts
import type { TreeOrdered } from '../library/tree'
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }
type Needs = { items: Value<TreeOrdered<Item>>; counts: Value<Map<string, Count>> }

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

**`parts/status-columns.ts`** 順番を前提にしていないので、`readonly` だけを足した

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }
type Needs = { items: Value<readonly Item[]>; counts: Value<Map<string, Count>> }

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

**`parts/move-targets.ts`**

```ts
import type { TreeOrdered } from '../library/tree'
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Needs = { items: Value<TreeOrdered<Item>>; pickedId: Value<string> }

/** 選んだタスクを移せる先。自分とその子孫、いまの親、子のないタスクを除く。 */
export const moveTargets = ({ items, pickedId }: Needs) => {
  const targets = derive([items, pickedId], (all, id) => {
    const parents = new Set(all.map((t) => t.parentId))
    const branch = new Set([id])
    for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
    const now = all.find((t) => t.id === id)?.parentId
    return all
      .filter((t) => parents.has(t.id) && !branch.has(t.id) && t.id !== now)
      .map((t) => ({ id: t.id, title: t.title }))
  })
  return { targets }
}
```

### UI

**`parts/MoveUnder.tsx`**

```tsx
import type { ComponentType } from 'react'

type Props = {
  pickedId: string
  targets: { id: string; title: string }[]
  onMoveTo: (id: string, parentId: string) => void
  Body: ComponentType
}

export const MoveUnder = ({ pickedId, targets, onMoveTo, Body }: Props) => {
  return (
    <div>
      {targets.length > 0 && (
        <select
          aria-label="選んだ枝を別の親へ移す"
          value=""
          onChange={(e) => onMoveTo(pickedId, e.target.value)}
          style={{ marginBottom: 8 }}
        >
          <option value="">選んだ枝を別の親へ移す…</option>
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      )}
      <Body />
    </div>
  )
}
```

**`parts/BranchList.tsx`** 001 と同じ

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

**`parts/Board.tsx`** 001 と同じ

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

**`parts/TwoPanes.tsx`** 001 と同じ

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

`treeOrder` を呼ぶのは、例のデータと保存データの2か所だけです。その先のつなぎ方は 001 と同じで、型が合うかどうかで前提も確かめられます。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { treeOrder, type TreeOrdered } from './library/tree'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { moveTargets } from './parts/move-targets'
import { MoveUnder } from './parts/MoveUnder'
import { moveUnder } from './parts/move-under'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

export const assemble = (example: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>) => {
  const app = createApp()

  // 状態。外から来た配列は、ここで1回だけ並べ直して TreeOrdered にする
  const tasks = app.use('タスクの保存', savedValue<TreeOrdered<Task>>, {
    key: 'tasks',
    first: treeOrder(example),
    storage,
    parse: (saved) => treeOrder(saved as Task[]),
  })
  const picked = app.use('選んだ枝の保存', savedValue<string>, {
    key: 'picked',
    first: example[0]!.id,
    storage,
    parse: String,
  })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { moveTo } = app.use('別の親へ移す', moveUnder<Task>, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })
  const { targets } = app.use('移せる先', moveTargets, { items: tasks.value, pickedId: picked.value })

  // UI
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move })
  const Outside = app.show('外側のボード', Board<Status>, { columnsOf, onMove: move, rootId: picked.value, Inside })
  const Right = app.show('移す操作', MoveUnder, { pickedId: picked.value, targets, onMoveTo: moveTo, Body: Outside })
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right })

  return { Screen, tasks, counts, move, moveTo, diagram: app.diagram }
}
```

`diagram()` が、この組み立てから出した図です（手では書いていません）。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["選んだ枝の保存"]
  p3["枝を動かす"]
  p4["別の親へ移す"]
  p5["下の件数"]
  p6["枝の行"]
  p7["状態の列"]
  p8["移せる先"]
  p9["サマリー"]
  p10["内側のボード"]
  p11["外側のボード"]
  p12["移す操作"]
  p13["画面"]
  p1 -->|items| p3
  p1 -->|save| p3
  p1 -->|items| p4
  p1 -->|save| p4
  p1 -->|items| p5
  p1 -->|items| p6
  p5 -->|counts| p6
  p1 -->|items| p7
  p5 -->|counts| p7
  p1 -->|items| p8
  p2 -->|pickedId| p8
  p6 -->|rows| p9
  p2 -->|pickedId| p9
  p2 -->|onPick| p9
  p7 -->|columnsOf| p10
  p3 -->|onMove| p10
  p7 -->|columnsOf| p11
  p3 -->|onMove| p11
  p2 -->|rootId| p11
  p10 -->|Inside| p11
  p2 -->|pickedId| p12
  p8 -->|targets| p12
  p4 -->|onMoveTo| p12
  p11 -->|Body| p12
  p9 -->|Left| p13
  p12 -->|Right| p13
```

動かすための残りのファイルです。例のデータは 001 と同じです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`**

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

検証したのは、型に出ない前提を破るつなぎ方を、コンパイル時に見つけられるかです。結果は、**わざと作った14件のうち10件が型エラーになりました。001 の型では0件です**。残りの4件のうち2件は、この型でも防げない書き方、2件は、2つの値の間の前提でした。

`node scripts/try-approach.mjs approaches/029-branded-types /tmp/try` で、このファイルのコードを取り出し、型の確認・下の10のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 前提を破る14件を、4つの方法で比べる

同じ間違いを 001 の型とこの案の型の両方で書き、実際に動かして比べました。

- **001 の型**・**この案の型**：`tsc` が失敗するか。
- **実行時の検証**：配列を受け取るパーツの手前で、計算のたびに順番を確かめる。その間違いを実際に動かしたときに見つかるか。
- **使う側の契約**：026 で比べた形。例のデータと空の `localStorage` で組み立て、その操作をテストで1回動かして、同じ確認をする。

| 前提を破るつなぎ方 | 001 の型 | 実行時の検証 | 使う側の契約 | この案の型 |
| --- | --- | --- | --- | --- |
| 親を変えて、並べ直さない（010 の不具合） | — | 見つかる | 見つかる | 見つかる |
| 間に新しい親を作り、配列の末尾に足す | — | 見つかる | 見つかる | 見つかる |
| 親だけを消し、子を残す | — | 見つかる | 見つかる | 見つかる |
| 同じタスクを2回足す | — | 見つかる | 見つかる | 見つかる |
| 名前の順に並べたコピーを渡す | — | 見つかる | 見つかる | 見つかる |
| 同じ配列を `sort` で直接並べかえる | — | 見つかる | 見つかる | 見つかる |
| `filter` で絞り込んだ結果を渡す | — | 見つかる | 見つかる | 見つかる |
| 枝ごとの配列を、逆の順につなぐ | — | 見つかる | 見つかる | 見つかる |
| 順番の違う保存データを、そのまま使う | — | 見つかる | — | 見つかる |
| 変えないタスクも複製する（参照が変わる） | — | — | — | 見つかる |
| タスクの `parentId` を直接書きかえる | — | 見つかる | 見つかる | — |
| 並べ直さずに `as` で型を付ける | — | 見つかる | 見つかる | — |
| 違う一覧から数えた件数を渡す | — | — | — | — |
| 消したタスクが、選ばれたまま残る | — | — | — | — |
| 合計 | 0 | 11 | 10 | **10** |

- **数は同じくらいでも、見つかる時期が違う。** 型は、コードを書いた時点で見つける。実行時の検証は、その操作を利用者が行うまで分からない。使う側の契約は、テストがその操作を動かさなければ見つからない。
- **保存データの間違いは、契約では見つからなかった。** 契約のテストは空の `localStorage` で動かしたため。古い保存データを入れたテストを書けば見つかる見込み。
- **複製の間違いは、たまたま見つかった。** `map` の結果に型が付かないので止まっただけで、`treeOrder(all.map((t) => ({ ...t })))` と書けば通ってしまう。「変えないタスクは同じ参照のまま」は、前後2つの値の間の前提なので、型では表していない。`mapField` を使えば、必ずそうなる。
- **型と実行時の検証は、見つけるものが違う。** 型だけが見つけたのは1件、実行時の検証だけが見つけたのは2件。
- **この14件は、自分で選んだもの。** 知らない不具合をどれだけ見つけるかを表す数ではない。

### 型をどこに置くか

パーツが互いを知らないまま同じ型を使う置き場所を、3つ試しました。

| 置き場所 | パーツどうしがつながるか | `as` を使わずに作れてしまうか |
| --- | --- | --- |
| 共通ライブラリに、export しない symbol で書く（この案） | つながる | 作れない |
| 各パーツに、文字列のキー（`__treeOrdered`）で同じ型を書く | つながる。つづりを間違えると型エラー | `Object.assign` で作れる |
| 各パーツに、symbol を宣言して書く | つながらない（別の型になる） | — |

- **2番目の形なら、共通ライブラリに木の形を置かずに済む。** 001 の「自分が使うものだけを自分のファイルに書く」にも合う。ただし、並べ直す関数をどのパーツでも書けるので、正しく並べているかを型が保証しなくなる。

### `T[]` に付けると、破れる

- **`T[] & { … }` にすると、`sort` と `push` が型エラーにならなかった。** `sort` の戻り値にも型が残る。`readonly T[]` なら、メソッドがないので止まる。
- **その代わり、`T[]` を受け取るパーツには渡せなくなる。** `status-columns` は順番を前提にしていないのに、`readonly` を足す必要があった。

### 並べ直しと検証の時間

Chromium で、不規則な木を使って測りました。どれも51回の中央値で、件数の順番を変えて2回測った範囲です。

| | 1,102件 | 11,020件 | 33,060件 |
| --- | --- | --- | --- |
| 確かめるだけ（もう並んでいる） | 0.03〜0.05ミリ秒 | 0.5ミリ秒 | 1.8〜2.4ミリ秒 |
| 並べ直す（1つの枝を後ろの親へ移した後） | 0.1〜0.2ミリ秒 | 1.2〜1.3ミリ秒 | 4.2〜6.2ミリ秒 |
| `mapField` で1件を変える | 0.02ミリ秒 | 0.1〜0.2ミリ秒 | 0.6ミリ秒 |
| `count-below`（親が先に並んでいる前提） | 0.2〜0.3ミリ秒 | 2.1〜2.3ミリ秒 | 8.4〜10.1ミリ秒 |
| 順番の前提をなくした数え方（子を再帰でたどる） | 0.07ミリ秒 | 1.1ミリ秒 | 3.9〜4.3ミリ秒 |

- **カードを動かすだけなら、検証の時間はかからない。** `mapField` は確かめ直さない。
- **順番の前提をなくした数え方のほうが、半分以下の時間で済んだ。** 001 の `count-below` は、後ろから足し上げるので速いと思っていたが、違った。前提にするパーツが `count-below` だけなら、型を足すより、前提をなくすほうがよい。この例では、`branch-rows` の行の並びも `move-branch` と `move-targets` の枝の調べ方も順番に頼っているので、型にする意味がある。

### そのほか

- **不規則な100本の木で、合わせて2,000回移したり動かしたりしても、件数が正しい計算と一致した。** 変えないタスクは同じ参照のままで、移せない先を選んだときは何も変わらなかった（下のテスト）。`treeOrder` が並べ直さないように壊すと、10のテストのうち4つが失敗した。
- **1,102件の例を Chromium で開き、枝を18回移した。** サマリーの全部の行が、毎回、保存データから計算し直した件数と一致した。選んでから次の描画までの中央値は14ミリ秒だった。コンソールのエラーは出なかった。
- **型エラーの文は、`Property '[ordered]' is missing in type 'Task[]'`。** 何を呼べばよいかまでは出ない。`TreeOrdered` の定義へ移動し、同じファイルの `treeOrder` を見つける必要がある。

作りながら分かったこと：

- **`JSON.parse` の戻り値の `any` は、branded type にもそのまま代入できる。** 001 の `saved-value` のままだと、保存データが確かめられないまま `TreeOrdered` になる。型の決まりは、`any` が入る場所から破れる。
- **はじめの画面のテストは、並べ直しをやめても通った。** 移した先の件数だけを見ていて、狂うのは、さらに上のタスクの件数だった。いちばん上の件数も確かめるように直した。
- **`mapField` の値を `T['status']` にすると、001 より型が正しくなった。** 001 の `{ ...t, status: to }` は、`T` の `status` がもっと狭い型でも通ってしまう。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { mapField, treeOrder } from './library/tree'
import { state } from './library/value'
import { countBelow } from './parts/count-below'
import { MoveUnder } from './parts/MoveUnder'
import { moveBranch } from './parts/move-branch'

afterEach(cleanup)

const memory = (kept = new Map<string, string>()) => ({
  kept,
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
})
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const row = (id: string, parentId: string | null): Task => ({ id, parentId, title: id, status: 'todo' })

/** 配列の順番に頼らずに、[終わった, 全部] を数える。 */
const countFreely = (all: readonly Task[]) => {
  const children = Map.groupBy(all, (t) => t.parentId)
  const count = (t: Task): number[] => {
    const below = children.get(t.id)?.map(count)
    return below?.reduce((a, b) => [a[0]! + b[0]!, a[1]! + b[1]!]) ?? [t.status === 'done' ? 1 : 0, 1]
  }
  return new Map(all.map((t) => [t.id, count(t)]))
}

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(11)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|tree))$/.test(x))).toEqual([])
})

test('TreeOrdered を as で付けているのは、tree.ts だけ', () => {
  const files = import.meta.glob<string>(['./**/*.{ts,tsx}', '!./app.test.tsx'], {
    query: '?raw',
    import: 'default',
    eager: true,
  })
  const casting = Object.entries(files).filter(([, text]) => /\bas\s+TreeOrdered\b/.test(text))
  expect(casting.map(([file]) => file)).toEqual(['./library/tree.ts'])
})

test('前提を破るつなぎ方は、型エラーになる', () => {
  const app = createApp()
  const items = state(treeOrder(example))
  const all = items.value.getState()
  // @ts-expect-error ただの配列は、並んでいることを確かめていない
  void (() => app.use('件数', countBelow, { items: state(example).value }))
  // @ts-expect-error map の結果は、親が変わっているかもしれない
  void (() => items.set(all.map((t) => ({ ...t, parentId: null }))))
  // @ts-expect-error filter の結果は、親が消えているかもしれない
  void (() => items.set(all.filter((t) => t.status === 'todo')))
  // @ts-expect-error 同じ配列を直接並べかえるメソッドは呼べない
  void (() => all.sort())
  // @ts-expect-error mapField では、親を変えられない
  void (() => mapField(all, 'parentId', () => null))
  // @ts-expect-error 動かすパーツにも、ただの配列は渡せない
  void (() => app.use('動かす', moveBranch<Task>, { items: state(example).value, save: items.set }))
})

test('並べ直す：順番が正しければ同じ配列を返し、木でなければ例外を投げる', () => {
  const ordered = [row('a', null), row('b', 'a'), row('c', 'a')]
  expect(treeOrder(ordered)).toBe(ordered)
  expect(treeOrder([row('c', 'b'), row('b', 'a'), row('a', null)]).map((t) => t.id)).toEqual(['a', 'b', 'c'])
  expect(() => treeOrder([row('a', null), row('b', 'ない')])).toThrow('木として並べられない')
  expect(() => treeOrder([row('a', null), row('b', 'c'), row('c', 'b')])).toThrow('木として並べられない')
  expect(() => treeOrder([row('a', null), row('a', null)])).toThrow('木として並べられない')
})

test('不規則に移しても動かしても、件数は順番に頼らない計算と一致し、変えないタスクは同じ参照のまま', () => {
  let seed = 1
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  let moved = 0
  for (let tree = 0; tree < 100; tree++) {
    const first = Array.from({ length: 40 }, (_, i) => row(`t${i}`, i === 0 ? null : `t${random(i)}`))
    const app = assemble(first, memory())
    for (let step = 0; step < 20; step++) {
      const before = app.tasks.value.getState()
      const [id, to] = [`t${random(40)}`, `t${random(40)}`]
      if (step % 2 === 0) app.move(id, (['todo', 'doing', 'done'] as const)[random(3)]!)
      else {
        try {
          app.moveTo(id, to)
          moved++
        } catch {
          // 自分か子孫の下へは移せない。何も変わっていない
          expect(app.tasks.value.getState()).toBe(before)
        }
      }
      const after = app.tasks.value.getState()
      const expected = countFreely(after)
      const counts = app.counts.getState()
      for (const t of after) {
        const { todo, doing, done } = counts.get(t.id)!
        expect([done, todo + doing + done]).toEqual(expected.get(t.id))
      }
      const old = new Map(before.map((t) => [t.id, t]))
      const same = (t: Task, o: Task) => t.parentId === o.parentId && t.status === o.status
      expect(after.every((t) => (t === old.get(t.id)) === same(t, old.get(t.id)!))).toBe(true)
    }
  }
  expect(moved).toBeGreaterThan(500)
})

test('選んだ枝を別の親へ移すと、サマリーとボードの件数が合い、開き直しても残っている', () => {
  const storage = memory()
  const first = assemble(example, storage)
  render(<first.Screen />)
  fireEvent.click(branch(/^入力の確認/))
  // 移す先は配列の後ろにあるので、並べ直さないと件数が狂う
  const target = screen.getByRole<HTMLOptionElement>('option', { name: '古いデータの移行' })
  fireEvent.change(screen.getByRole('combobox'), { target: { value: target.value } })
  cleanup()
  const second = assemble(example, storage)
  render(<second.Screen />)
  expect(branch(/^受注の受付/).textContent).toBe('受注の受付 1 / 1')
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 5')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  fireEvent.click(branch(/^受注システムの入れ替え/))
  expect(columnOf('入力の確認')).toBe('進行中')
})

test('順番の違う保存データは並べ直して開き、木でない保存データは開かず、上書きもしない', () => {
  const saved = (rows: unknown[]) => memory(new Map([['tasks', JSON.stringify(rows)]]))
  const app = assemble(example, saved(example.toReversed()))
  expect(app.counts.getState().get('t1')).toEqual({ todo: 4, doing: 1, done: 2 })
  const broken = saved(example.slice(1))
  const before = new Map(broken.kept)
  expect(() => assemble(example, broken)).toThrow('木として並べられない')
  expect(broken.kept).toEqual(before)
})

test('上位のカードを動かすと、下の作業が動き、サマリーの件数も変わる', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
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

test('UI のパーツは、共通ライブラリなしで Props を渡すだけで確かめられる', () => {
  const onMoveTo = vi.fn()
  render(<MoveUnder pickedId="a" targets={[{ id: 'b', title: '移す先' }]} onMoveTo={onMoveTo} Body={() => null} />)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b' } })
  expect(onMoveTo).toHaveBeenCalledWith('a', 'b')
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [010 トランザクション](../010-transactions/README.md) | [017 読み込みの検証](../017-validated-loading/README.md) | [026 契約テスト](../026-contract-tests/README.md) | 029 この案 |
| --- | --- | --- | --- | --- | --- |
| 前提を守る場所 | コメントだけ | 更新を確定するとき | 開いたとき | テスト | 型。作るときに1回だけ確かめる |
| 見つかる時期 | 画面がおかしくなってから | 操作したとき | 開いたとき | テストを動かしたとき | コードを書いたとき |
| 確かめる回数 | 0回 | 更新のたび | 1回 | アプリの動作中は0回 | 並べ直すときだけ |
| 守れる前提 | — | 値の中身なら何でも | 保存データの形と親子関係 | 動作なら何でも | 1つの値だけで決まるもの |

一緒に使えます。010 の `valid-parent` で断る理由を画面に出し、確定した値を `treeOrder` に通せば、この案の例外を利用者向けの表示に替えられる見込みです。

**使うとよい場合**：同じ前提に頼るパーツが複数あり、値を作る場所も複数あるとき。前提に頼るパーツが1つだけなら、そのパーツから前提をなくすほうが簡単です。

## 弱い点とオーナーの指摘

弱い点：

- **`as`・`any`・直接の書きかえでは破れる。** `as TreeOrdered` はテストで止めているが、`as never` や、`any` を通した代入、`t.parentId = …` は止めていない。
- **2つの値の間の前提は表せない。** `count-below` の結果が、`branch-rows` に渡すタスクと同じ一覧から数えたものか、選んだ枝の ID がいまもあるかは、型では分からない。
- **共通ライブラリが、`id` と `parentId` を持つ木を知っている。** タスクのことは知らないが、木でないデータには使えない。前提の種類が増えると、共通ライブラリのファイルも増える。
- **`mapField` は、1回に1つのフィールドしか変えられない。** 2つ変えるには、2回呼ぶ。追加と削除は、`treeOrder` で全件を確かめ直す。
- **木として正しくない保存データは、例外で開けない。** データは消えないが、画面には何も出ない。017 のように、読めた分で続ける仕組みはない。
- **移せる先に、「最上位」と、子のないタスクは出ない。** 最上位へ移す操作は作っていない。
- **大きい `select` は選びにくい。** 1,102件の例では、移せる先が100件ほど並ぶ。
- Firefox と Safari では動かしていない。

オーナーの指摘：まだありません。
