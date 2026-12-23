# 010 更新をトランザクションにまとめ、制約を満たさなければ元に戻す

## 狙い

store の更新をすべてトランザクションの中で行い、確定する前に制約を検証して、1つでも満たさなければ全部を元に戻すアーキテクチャです。

- **構成**：トランザクションを提供する正規化した store、draft を更新する関数、更新した後の state を検証する制約の関数、派生状態、Presentational コンポーネント
- **状態の持ち方**：正本は、`id` から行を引く1つの immutable な `Map`。トランザクションの中では、そのコピー（draft）を更新する。件数や列は派生状態
- **データフロー**：UI → コールバック → draft を更新 → 制約を検証 → 満たせば保存して確定 → 派生状態 → Props → UI。満たさなければ、理由だけを UI に返す
- **依存の向き**：パーツどうしは import しない。更新する関数は制約を知らず、制約も、だれが更新したかを知らない。`assemble.tsx` だけが全体を知る
- **トレードオフ**：制約を、更新する関数を直さずに1つずつ足せ、不正な state は画面にも保存データにも出ない。一方、断られるかは操作した後にしか分からず、1件の更新でも `Map` のコピーと全件の再計算がかかる

## 全体の形

```mermaid
flowchart LR
  V["Board / BranchList<br/>TaskEditor"] -->|コールバック| A["transact（draft => …）"]
  subgraph T["トランザクション"]
    direction LR
    U["更新する関数<br/>move-branch / pick-one<br/>remove-branch"] --> C{"制約<br/>single-pick / valid-parent<br/>unique-title"}
  end
  A --> U
  C -->|満たす| S["saved-rows<br/>（localStorage）"] --> R[("確定した state<br/>Map")]
  C -->|"満たさない（draft を捨てる）"| E["Rejection<br/>理由を表示"]
  R --> D["tree-order → count-below<br/>branch-rows / status-columns"]
  D -->|Props| V
```

決まりは4つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. state を更新できるのは、`transact` に渡した関数の中だけ。更新する関数は、`draft` を引数で受け取る。
3. 更新する関数には、制約の検証を書かない。制約は、変更の一覧と更新した後の行を受け取り、満たさない理由を文字列の配列で返す純粋関数にする。
4. 1回の操作を、1つのトランザクションにする。途中で制約を満たさなくてもよく、検証するのは確定するときの1回だけ。

## 共通ライブラリ

2ファイル、合わせて133行です。

**`library/transaction.ts`** トランザクションと制約の検証

```ts
import { state } from './value'

type Row = { id: string }

/** トランザクションの中の state。読むと、確定する前の更新も入った値が返る。 */
export type Draft<R extends Row> = {
  get: (id: string) => R
  all: () => R[]
  insert: (row: R) => void
  update: (id: string, patch: Partial<Omit<R, 'id'>>) => void
  remove: (id: string) => void
}

/** 確定する前の変更。before がなければ追加、after がなければ削除。rows は、更新した後の全部の行。 */
export type Change<R extends Row> = {
  changes: { before?: R | undefined; after?: R | undefined }[]
  rows: ReadonlyMap<string, R>
}

/** 制約。満たさない理由を返す。空なら満たしている。 */
export type Constraint<R extends Row> = (change: Change<R>) => string[]

type Needs<R extends Row> = {
  first: R[]
  constraints: Constraint<R>[]
  /** 確定する直前に呼ぶ。例外を投げたら、確定しない。 */
  save: (rows: R[]) => void
}

export const createTransactions = <R extends Row>({ first, constraints, save }: Needs<R>) => {
  const { value: rows, set } = state<ReadonlyMap<string, R>>(new Map(first.map((row) => [row.id, row])))
  let active: Draft<R> | undefined

  /** work の更新をまとめて確定する。制約を満たさなければ、何も更新せずに、理由を返す。 */
  const transact = (work: (draft: Draft<R>) => void): string[] => {
    if (active) throw new Error('トランザクションの中で、別のトランザクションは始められない')
    const before = rows.getState()
    const after = new Map(before)
    const touched = new Set<string>()
    const touch = (id: string) => {
      if (active !== draft) throw new Error('終わったトランザクションでは、更新できない')
      touched.add(id)
    }
    const get = (id: string) => {
      const row = after.get(id)
      if (!row) throw new Error(`行がない：${id}`)
      return row
    }
    const draft: Draft<R> = {
      get,
      all: () => [...after.values()],
      insert: (row) => {
        touch(row.id)
        if (after.has(row.id)) throw new Error(`同じ id の行がある：${row.id}`)
        after.set(row.id, row)
      },
      update: (id, patch) => {
        touch(id)
        const row = get(id)
        const next = { ...row, ...patch }
        const names = Object.keys(patch) as (keyof R)[]
        if (names.some((name) => !Object.is(row[name], next[name]))) after.set(id, next)
      },
      remove: (id) => {
        touch(id)
        after.delete(id)
      },
    }
    active = draft
    try {
      work(draft)
    } finally {
      active = undefined
    }
    const changes = [...touched]
      .map((id) => ({ before: before.get(id), after: after.get(id) }))
      .filter((change) => change.before !== change.after)
    if (changes.length === 0) return []
    const reasons = [...new Set(constraints.flatMap((check) => check({ changes, rows: after })))]
    if (reasons.length === 0) {
      save([...after.values()])
      set(after)
    }
    return reasons
  }
  return { rows, transact }
}
```

- **元に戻す処理はない。** 更新するのはコピーなので、制約を満たさなければ、コピーを捨てるだけで済む。確定した `Map` は一度も変わらない。
- **保存してから確定する。** `save` が例外を投げたら、state も変わらない。
- **購読側は、確定した state だけを読む。** 途中の値は `draft` からしか読めない。
- **トランザクションは入れ子にできない。** 内側だけが確定し、外側が古いコピーで上書きするのを防ぐため、例外にする。組み合わせたいときは、更新する関数どうしを同じ `draft` で呼ぶ。

**`library/value.ts`** 読み取り専用の store と派生状態。[009](../009-event-sourcing/README.md) と同じもの

```ts
import { useStore } from 'zustand'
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

/** 値を購読し、変わったら再レンダリングする。 */
export const useValue = <T>(value: Value<T>): T => useStore(value)
```

## パーツ群

15個です。**派生状態の3つと、`BranchList`・`Board` は、001 のコードを1文字も直していません。**

| パーツ | 種類 | 引数（UI は Props） | 戻り値・すること |
| --- | --- | --- | --- |
| `move-branch` | 更新 | `draft` `id` `to` | 末端のタスクの `status` を更新する |
| `pick-one` | 更新 | `draft` `id` | 選択を切り替える |
| `remove-branch` | 更新 | `draft` `id` | 子孫ごと削除する |
| `single-pick` | 制約 | `changes` `rows` | 選択が2つ以上なら、理由を返す |
| `valid-parent` | 制約 | `changes` `rows` | 親がない、または循環するなら、理由を返す |
| `unique-title`（後から足した） | 制約 | `changes` `rows` | 兄弟と同じ名前なら、理由を返す |
| `saved-rows` | 永続化 | `key` `first` `storage` | `first` `save` |
| `tree-order` | 派生状態 | `rows` | `items`（親が子より前に来る配列） |
| `count-below` | 派生状態（001 と同じ） | `items` | `counts` |
| `branch-rows` | 派生状態（001 と同じ） | `items` `counts` | `rows` |
| `status-columns` | 派生状態（001 と同じ） | `items` `counts` | `columnsOf` |
| `BranchList` | UI（001 と同じ） | `rows` `pickedId` `onPick` | |
| `Board` | UI（001 と同じ） | `rootId` `columnsOf` `onMove` `Inside` | |
| `TaskEditor` | UI | `targets` `branches` `onAdd` `onReparent` `onRemove` | |
| `Rejection` | UI | `reasons` | |

### 更新する関数

使う操作だけを `Pick` で受け取ります。型を見れば、`move-branch` が追加も削除もしないことが分かります。

**`parts/move-branch.ts`**

```ts
import type { Draft } from '../library/transaction'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }

/** 枝を動かす。子を持つタスクなら、末端のタスクの status を全部更新する。 */
export const moveBranch = (draft: Pick<Draft<Item>, 'get' | 'all' | 'update'>, id: string, to: Status) => {
  const children = Map.groupBy(draft.all(), (t) => t.parentId)
  const leavesOf = (t: Item): Item[] => children.get(t.id)?.flatMap(leavesOf) ?? [t]
  const leaves = leavesOf(draft.get(id))
  // 上位を「進行中」にしても、済んだ作業は戻さない
  const keepDone = to === 'doing' && leaves.some((t) => t.status !== 'done')
  for (const t of leaves) if (!(keepDone && t.status === 'done')) draft.update(t.id, { status: to })
}
```

**`parts/pick-one.ts`**

```ts
import type { Draft } from '../library/transaction'

type Item = { id: string; picked: boolean }

/** 選択を id に切り替える。先に選ぶので、途中では2つ選ばれている。 */
export const pickOne = (draft: Pick<Draft<Item>, 'all' | 'update'>, id: string) => {
  draft.update(id, { picked: true })
  for (const t of draft.all()) if (t.picked && t.id !== id) draft.update(t.id, { picked: false })
}
```

**`parts/remove-branch.ts`**

```ts
import type { Draft } from '../library/transaction'

type Item = { id: string; parentId: string | null }

/** タスクを、子孫ごと削除する。 */
export const removeBranch = (draft: Pick<Draft<Item>, 'all' | 'remove'>, id: string) => {
  const children = Map.groupBy(draft.all(), (t) => t.parentId)
  const remove = (top: string) => {
    draft.remove(top)
    children.get(top)?.forEach((child) => remove(child.id))
  }
  remove(id)
}
```

### 制約

どれも、関係する変更がなければ、すぐに空の配列を返します。カードを動かすだけのトランザクションでは、全件を調べません。

**`parts/single-pick.ts`**

```ts
import type { Change } from '../library/transaction'

type Item = { id: string; picked: boolean }

/** 制約：選択できるタスクは1つだけ。 */
export const singlePick = ({ changes, rows }: Change<Item>) => {
  if (!changes.some(({ before, after }) => after?.picked && !before?.picked)) return []
  const count = [...rows.values()].filter((t) => t.picked).length
  return count > 1 ? [`選択できるタスクは1つだけです（${count}個が選ばれています）`] : []
}
```

**`parts/valid-parent.ts`**

```ts
import type { Change } from '../library/transaction'

type Item = { id: string; parentId: string | null; title: string }

/** 制約：親が存在し、親をたどると最上位に着く（循環しない）。 */
export const validParent = ({ changes, rows }: Change<Item>) => {
  const reasons = changes.flatMap(({ before, after }) => {
    if (!after || (before && before.parentId === after.parentId)) return []
    const seen = new Set([after.id])
    for (let id = after.parentId; id !== null; id = rows.get(id)!.parentId) {
      if (!rows.has(id)) return [`「${after.title}」の親がありません`]
      if (seen.has(id)) return [`「${after.title}」は、自分や自分の子孫の下へは移せません`]
      seen.add(id)
    }
    return []
  })
  const removed = new Set(changes.flatMap(({ before, after }) => (before && !after ? [before.id] : [])))
  if (removed.size === 0) return reasons
  const orphans = [...rows.values()].filter((t) => t.parentId !== null && removed.has(t.parentId))
  return [...reasons, ...orphans.map((t) => `「${t.title}」の親がありません`)]
}
```

**`parts/unique-title.ts`**

```ts
import type { Change } from '../library/transaction'

type Item = { id: string; parentId: string | null; title: string }

/** 制約：同じ親の下に、同じ名前のタスクを置かない。 */
export const uniqueTitle = ({ changes, rows }: Change<Item>) => {
  const placed = changes.flatMap(({ before, after }) =>
    after && (before?.parentId !== after.parentId || before.title !== after.title) ? [after] : [],
  )
  if (placed.length === 0) return []
  const siblings = Map.groupBy(rows.values(), (t) => t.parentId)
  const isDuplicated = (t: Item) => siblings.get(t.parentId)!.some((s) => s.id !== t.id && s.title === t.title)
  return placed.filter(isDuplicated).map((t) => `同じ親の下に「${t.title}」がもうあります`)
}
```

### 永続化と派生状態

**`parts/saved-rows.ts`**

```ts
type Needs<T> = { key: string; first: T[]; storage: Pick<Storage, 'getItem' | 'setItem'> }

/** 全部の行を1つのキーに保存する。1回の setItem で済むので、一部だけが保存されることはない。 */
export const savedRows = <T>({ key, first, storage }: Needs<T>) => {
  const text = storage.getItem(key)
  return {
    first: text === null ? first : (JSON.parse(text) as T[]),
    save: (rows: T[]) => storage.setItem(key, JSON.stringify(rows)),
  }
}
```

**`parts/tree-order.ts`** 001 の派生状態は、親が子より前に並んでいることを前提にしている。親を変えられるようにしたので、先に並べ直す

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null }

/** 行を、親が子より前に来る配列に並べる。親を変えても、この順番を保つ。 */
export const treeOrder = <T extends Item>({ rows }: { rows: Value<ReadonlyMap<string, T>> }) => {
  const items = derive([rows], (byId) => {
    const children = Map.groupBy(byId.values(), (t) => t.parentId)
    const ordered: T[] = []
    const visit = (parentId: string | null) => {
      for (const t of children.get(parentId) ?? []) {
        ordered.push(t)
        visit(t.id)
      }
    }
    visit(null)
    return ordered
  })
  return { items }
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

### UI

**`parts/TaskEditor.tsx`** 移す先の一覧から、自分の子孫を除いていない。選んで移そうとすると、`valid-parent` が断る

```tsx
import { useState } from 'react'

type Branch = { id: string; title: string; depth: number }
type Props = {
  /** 選択中のタスクと、その直接の子 */
  targets: { id: string; title: string }[]
  /** 移す先に選べる、上位のタスク */
  branches: Branch[]
  /** 追加と移動は、確定したら true を返す */
  onAdd: (parentId: string, title: string) => boolean
  onReparent: (id: string, parentId: string | null) => boolean
  onRemove: (id: string) => void
}
type MoveFormProps = { branches: Branch[]; onMove: (parentId: string | null) => boolean }

const MoveForm = ({ branches, onMove }: MoveFormProps) => {
  const [open, setOpen] = useState(false)
  const [to, setTo] = useState('')
  if (!open) return <button onClick={() => setOpen(true)}>別の親へ移す</button>
  const move = () => {
    if (onMove(to === 'top' ? null : to)) setOpen(false)
  }
  return (
    <>
      <select aria-label="移す先" value={to} onChange={(e) => setTo(e.target.value)}>
        <option value="">選んでください</option>
        <option value="top">最上位</option>
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {'　'.repeat(b.depth) + b.title}
          </option>
        ))}
      </select>
      <button disabled={to === ''} onClick={move}>
        ここへ移す
      </button>
      <button onClick={() => setOpen(false)}>やめる</button>
    </>
  )
}

export const TaskEditor = ({ targets, branches, onAdd, onReparent, onRemove }: Props) => {
  const [chosen, setChosen] = useState('')
  const [title, setTitle] = useState('')
  // 選んだタスクが、移動や削除でなくなったら、選択中のタスクに戻す
  const target = targets.find((t) => t.id === chosen) ?? targets[0]
  if (!target) return null
  const add = () => {
    if (title.trim() !== '' && onAdd(target.id, title.trim())) setTitle('')
  }
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
      <select aria-label="編集するタスク" value={target.id} onChange={(e) => setChosen(e.target.value)}>
        {targets.map((t) => (
          <option key={t.id} value={t.id}>
            {t.title}
          </option>
        ))}
      </select>
      <form action={add}>
        <input aria-label="追加するタスクの名前" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button>下に追加</button>
      </form>
      <MoveForm key={target.id} branches={branches} onMove={(parentId) => onReparent(target.id, parentId)} />
      <button onClick={() => onRemove(target.id)}>子孫ごと削除</button>
    </div>
  )
}
```

**`parts/Rejection.tsx`**

```tsx
/** 確定できなかった理由。なければ何も出さない。 */
export const Rejection = ({ reasons }: { reasons: string[] }) => {
  if (reasons.length === 0) return null
  return (
    <div role="alert" style={{ background: '#fdecea', color: '#8a1c12', padding: 8, marginBottom: 8 }}>
      変更しませんでした
      <ul style={{ margin: 0 }}>
        {reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </div>
  )
}
```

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

## 組み立て

`run` が、1回の操作を1つのトランザクションにし、断られた理由を `Rejection` に渡します。`remove` では、`remove-branch` と `pick-one` を同じ `draft` で呼び、削除と選択の切り替えを一緒に確定します。

**`assemble.tsx`**

```tsx
import { createTransactions, type Draft } from './library/transaction'
import { derive, state, useValue } from './library/value'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { pickOne } from './parts/pick-one'
import { Rejection } from './parts/Rejection'
import { removeBranch } from './parts/remove-branch'
import { savedRows } from './parts/saved-rows'
import { singlePick } from './parts/single-pick'
import { statusColumns } from './parts/status-columns'
import { TaskEditor } from './parts/TaskEditor'
import { treeOrder } from './parts/tree-order'
import { uniqueTitle } from './parts/unique-title'
import { validParent } from './parts/valid-parent'

type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status; picked: boolean }

export const assemble = (initial: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>) => {
  const { rows: table, transact } = createTransactions<Task>({
    ...savedRows({ key: 'tasks', first: initial, storage }),
    constraints: [singlePick, validParent, uniqueTitle],
  })

  // 派生状態
  const { items } = treeOrder({ rows: table })
  const { counts } = countBelow({ items })
  const { rows } = branchRows({ items, counts })
  const { columnsOf } = statusColumns({ items, counts })
  const picked = derive([items], (all) => all.find((t) => t.picked))
  const targets = derive([items, picked], (all, top) => (top ? [top, ...all.filter((t) => t.parentId === top.id)] : []))

  // 操作。1回の操作を、1つのトランザクションにする
  const reasons = state<string[]>([])
  const run = (work: (draft: Draft<Task>) => void) => {
    const result = transact(work)
    reasons.set(result)
    return result.length === 0
  }
  const pick = (id: string) => run((draft) => pickOne(draft, id))
  const move = (id: string, to: Status) => run((draft) => moveBranch(draft, id, to))
  const add = (parentId: string, title: string) =>
    run((draft) => draft.insert({ id: crypto.randomUUID(), parentId, title, status: 'todo', picked: false }))
  const reparent = (id: string, parentId: string | null) => run((draft) => draft.update(id, { parentId }))
  const remove = (id: string) =>
    run((draft) => {
      const { parentId } = draft.get(id)
      removeBranch(draft, id)
      if (parentId !== null) pickOne(draft, parentId)
    })

  const Reasons = () => <Rejection reasons={useValue(reasons.value)} />
  const Inside = ({ rootId }: { rootId: string }) => {
    return <Board rootId={rootId} columnsOf={useValue(columnsOf)} onMove={move} />
  }
  const Screen = () => {
    const pickedId = useValue(picked)?.id
    const branches = useValue(rows)
    const columns = useValue(columnsOf)
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <BranchList rows={branches} pickedId={pickedId ?? ''} onPick={pick} />
        <div>
          <Reasons />
          <TaskEditor
            targets={useValue(targets)}
            branches={branches}
            onAdd={add}
            onReparent={reparent}
            onRemove={remove}
          />
          {pickedId !== undefined && <Board rootId={pickedId} columnsOf={columns} onMove={move} Inside={Inside} />}
        </div>
      </div>
    )
  }
  return { Screen, table, transact }
}
```

動かすための残りのファイルです。例のデータは 007 と同じです（001 の例に `picked` を足したもの）。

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
  return { id, parentId: above[depth - 1] ?? null, title, status: status ?? 'todo', picked: i === 0 }
})
```

## 確かめたこと

検証したのは、制約を、更新する関数を直さずに、1つのパーツとして足せるかです。結果は、**足せました。直したのは `assemble.tsx` の2か所だけです**。

`node scripts/try-approach.mjs approaches/010-transactions /tmp/try` で、このファイルのコードを取り出し、型の確認・下の13のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **制約の追加は、`assemble.tsx` の +2 −1 で済んだ。** `unique-title` を除いたものも型の確認を通し、差分を数えた。`import` を1行足し、`constraints` の配列に入れただけ。1つの制約が、追加にも、別の親への移動にも効いた。
- **途中で制約を満たさなくてもよい。** `pick-one` は、先に新しいタスクを選び、後から前の選択を外す。途中では2つ選ばれているが、確定でき、購読側には途中の値が見えなかった。
- **断ると、何も起きない。** 末端のタスクを全部「終わった」にし、最後に選択を間違える更新を渡すと、全部が元のままだった。購読側への通知、`BranchList` と `Board` の再レンダリング、`localStorage` への保存は、どれも0回だった（ほかのコンポーネントの再レンダリングは数えていない）。
- **例外が出ても、state は変わらない。** 更新の途中の例外と、保存の例外（容量不足）の両方で確かめた。その後のトランザクションも動いた。
- **親子関係が壊れない。** 自分の子孫の下への移動、親だけの削除、ない親の下への追加を、どれも断った。007 の弱い点だった2つ（循環と、親だけの削除）は、更新する関数がどう書かれていても起きない。
- **パーツは独立している。** 15個のパーツの import は、`react` と `library/` の2ファイルだけだった。
- **つなぎ間違いは型エラーになる。** 行にないフィールドを見る制約、`picked` のない行への `pick-one`、`id` の更新、必須のフィールドが抜けた追加を確かめた。
- **Chromium でも動いた。** 自分の子孫の下への移動が断られて理由が出ること、別の親への移動・上位のカードの移動・削除の後の件数、リロードした後の復元を確かめた。

### 001・007 と、速さを比べる

枝ごとに深さと件数が違う例を、1,102件（カード66枚）と11,020件（カード487枚）で作り、ビルドしたものを Chromium で開きました。操作は、クリックからレイアウトまでの20回の中央値、初回は First Contentful Paint の5回の中央値です（ミリ秒）。案の順番を逆にして2回測り、2回の値を並べました。例のデータが違うので、前の案の表とは比べられません。

| 件数 | 操作 | 001 | 007 | 010 |
| --- | --- | --- | --- | --- |
| 1,102件 | 初回 | 92 / 92 | 120 / 120 | 92 / 88 |
| 1,102件 | 内側のカードを1枚動かす | 4.4 / 4.6 | 2.0 / 2.0 | 4.8 / 4.9 |
| 1,102件 | 上位のカードを動かす（作業413件） | 7.3 / 7.0 | 15.0 / 14.3 | 7.8 / 7.4 |
| 1,102件 | サマリーで選択を切り替える | 7.6 / 7.4 | 9.4 / 9.1 | 9.9 / 9.5 |
| 1,102件 | 循環する移動を断る | | | **0.5 / 0.6** |
| 11,020件 | 初回 | 208 / 236 | 436 / 428 | 260 / 252 |
| 11,020件 | 内側のカードを1枚動かす | 22.1 / 22.7 | 2.3 / 2.4 | 26.5 / 25.0 |
| 11,020件 | 上位のカードを動かす（作業3,915件） | 45.2 / 47.7 | 125.2 / 125.7 | 50.7 / 50.8 |
| 11,020件 | サマリーで選択を切り替える | 39.5 / 42.8 | 48.4 / 47.5 | 56.8 / 54.8 |
| 11,020件 | 循環する移動を断る | | | **1.8 / 2.1** |

- **カードを動かす時間は、1,102件では 001 とほとんど変わらなかった。** 11,020件では、001 より1割から2割ほど長かった。
- **まとめて動かすのは、007 の半分以下の時間で済んだ。** 確定・保存・通知が1回だけのためという見込みで、内訳は測っていない。
- **1件だけ動かすのは、11,020件では 007 の10倍ほどかかった。** 001 と同じく、全件の派生状態を計算し直し、全件を保存し直すため。
- **選択の切り替えは、001 より遅い。** 001 は選んだ枝を別の store に持つが、この案は制約で守るために行のフィールドにした。選ぶだけでも、件数を計算し直し、全件を保存する。

作りながら分かったこと：

- トランザクションが終わった後に `draft` を使うと、確定した `Map` を、通知なしで書き換えられてしまう。終わった `draft` の更新は例外にした。`transact` に `async` 関数を渡した間違いも、`await` の後の更新が例外になるので見つかる見込み。
- 移す先の一覧をいつも描画すると、11,020件では選択肢が3,000を超える。007 と同じく、開いたときだけ描画する形にした。それでも、開くのに50ミリ秒ほどかかった（007 は8ミリ秒ほど）。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { createTransactions, type Change, type Draft } from './library/transaction'
import * as board from './parts/Board'
import * as branchList from './parts/BranchList'
import { moveBranch } from './parts/move-branch'
import { pickOne } from './parts/pick-one'
import { singlePick } from './parts/single-pick'
import { uniqueTitle } from './parts/unique-title'

// 再レンダリングされた回数を数える
vi.mock('./parts/Board', { spy: true })
vi.mock('./parts/BranchList', { spy: true })
beforeEach(() => void vi.clearAllMocks())
afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: vi.fn((k: string, v: string) => void kept.set(k, v)) }
}
const open = (storage = memory()) => {
  cleanup()
  const app = assemble(example, storage)
  render(<app.Screen />)
  return { ...app, storage }
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const branches = () => within(screen.getByRole('navigation')).getAllByRole('button').map((b) => b.textContent)
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const reasons = () => screen.queryAllByRole('listitem').map((li) => li.textContent)
const idOf = (title: string) => example.find((t) => t.title === title)!.id
const choose = (label: string, option: string) => {
  const select = screen.getByLabelText<HTMLSelectElement>(label)
  fireEvent.change(select, { target: { value: [...select.options].find((o) => o.text.trim() === option)!.value } })
}
const type = (title: string) => {
  fireEvent.change(screen.getByLabelText('追加するタスクの名前'), { target: { value: title } })
  click('下に追加')
}
const moveTo = (title: string, to: string) => {
  choose('編集するタスク', title)
  click('別の親へ移す')
  choose('移す先', to)
  click('ここへ移す')
}

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(15)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|transaction))$/.test(x))).toEqual([])
})

test('子を持つカードを動かすと、末端のタスクの status が変わり、サマリーの件数も変わる', () => {
  open()
  click('古いデータの移行を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(columnOf('取引先の移行')).toBe('終わった')
})

test('途中で制約を満たさなくても、確定するときに満たしていれば受け入れる', () => {
  const { table, transact } = open()
  const countOf = (all: Iterable<Task>) => [...all].filter((t) => t.picked).length
  const during: number[] = []
  const result = transact((draft) => {
    draft.update('t2', { picked: true })
    during.push(countOf(draft.all()), countOf(table.getState().values()))
    draft.update('t1', { picked: false })
  })
  // draft の中では2つ選ばれているが、購読側が読む値には出てこない
  expect(during).toEqual([2, 1])
  expect(result).toEqual([])
  expect(table.getState().get('t2')?.picked).toBe(true)
})

test('制約を満たさなければ、全部の更新が元に戻り、通知・再レンダリング・保存が起きない', () => {
  const { table, transact, storage } = open()
  const before = table.getState()
  const notified = vi.fn()
  table.subscribe(notified)
  vi.clearAllMocks()
  const result = transact((draft) => {
    moveBranch(draft, 't1', 'done')
    // 前の選択を外し忘れた更新
    draft.update('t2', { picked: true })
  })
  expect(result).toEqual(['選択できるタスクは1つだけです（2個が選ばれています）'])
  expect(table.getState()).toBe(before)
  expect(notified).not.toHaveBeenCalled()
  expect(storage.setItem).not.toHaveBeenCalled()

  moveTo('受注の受付', '入力の確認')
  expect(reasons()).toEqual(['「受注の受付」は、自分や自分の子孫の下へは移せません'])
  expect(table.getState()).toBe(before)
  expect(storage.setItem).not.toHaveBeenCalled()
  expect(board.Board).not.toHaveBeenCalled()
  expect(branchList.BranchList).not.toHaveBeenCalled()
  click('利用者への案内を終わったへ')
  expect(board.Board).toHaveBeenCalled()
  expect(branchList.BranchList).toHaveBeenCalled()
  expect(reasons()).toEqual([])
})

test('更新の途中や保存で例外が出ても、state は変わらず、次のトランザクションは動く', () => {
  const { table, transact, storage } = open()
  const before = table.getState()
  const failing = (draft: Draft<Task>) => {
    draft.remove('t11')
    draft.update('ない', { picked: true })
  }
  expect(() => transact(failing)).toThrow('行がない：ない')
  storage.setItem.mockImplementationOnce(() => {
    throw new Error('容量不足')
  })
  expect(() => transact((draft) => draft.remove('t11'))).toThrow('容量不足')
  expect(table.getState()).toBe(before)
  expect(transact((draft) => draft.remove('t11'))).toEqual([])
  expect(table.getState().size).toBe(10)
})

test('親だけを削除する更新も、ない親の下への追加も、受け入れない', () => {
  const { table, transact } = open()
  expect(transact((draft) => draft.remove(idOf('古いデータの移行')))).toEqual([
    '「取引先の移行」の親がありません',
    '「受注の移行」の親がありません',
  ])
  const task: Task = { id: 'x', parentId: 'ない', title: '並行稼働', status: 'todo', picked: false }
  expect(transact((draft) => draft.insert(task))).toEqual(['「並行稼働」の親がありません'])
  expect(table.getState().size).toBe(11)
})

test('同じ名前の制約は、追加にも移動にも効く。断られたら、入力した名前は残る', async () => {
  open()
  type('利用者への案内')
  await waitFor(() => expect(reasons()).toEqual(['同じ親の下に「利用者への案内」がもうあります']))
  expect(screen.getByLabelText<HTMLInputElement>('追加するタスクの名前').value).toBe('利用者への案内')
  // 別の親の下なら追加できる。理由の表示も消える
  choose('編集するタスク', '古いデータの移行')
  click('下に追加')
  await waitFor(() => expect(reasons()).toEqual([]))
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 0 / 3')
  moveTo('利用者への案内', '古いデータの移行')
  expect(reasons()).toEqual(['同じ親の下に「利用者への案内」がもうあります'])
})

test('追加・移動・削除・選択をまとめて動かし、リロードしても復元される', async () => {
  const { storage } = open()
  fireEvent.click(branch(/^受注の受付/))
  moveTo('入力の確認', '古いデータの移行')
  type('項目の洗い出し')
  await waitFor(() => expect(columnOf('項目の洗い出し')).toBe('これから'))
  click('子孫ごと削除')
  const expected = ['受注システムの入れ替え 1 / 6', '古いデータの移行 1 / 5', '入力の確認 1 / 3']
  expect(branches()).toEqual(expected)
  expect(branch(/^受注システム/).getAttribute('aria-pressed')).toBe('true')
  open(storage)
  expect(branches()).toEqual(expected)
  expect(branch(/^受注システム/).getAttribute('aria-pressed')).toBe('true')
})

test('満たさない制約が2つあれば、両方の理由を返す', () => {
  const { transact } = open()
  const result = transact((draft) => {
    draft.update('t2', { picked: true })
    draft.update('t3', { title: '入力の確認' })
  })
  expect(result).toEqual(['選択できるタスクは1つだけです（2個が選ばれています）', '同じ親の下に「入力の確認」がもうあります'])
})

test('値が変わらない更新では、確定も保存もしない', () => {
  const { table, transact, storage } = open()
  const before = table.getState()
  transact((draft) => pickOne(draft, 't1'))
  expect(table.getState()).toBe(before)
  expect(storage.setItem).not.toHaveBeenCalled()
})

test('トランザクションの入れ子と、終わった後の更新は、例外になる', () => {
  const { table, transact } = open()
  expect(() => transact(() => void transact(() => {}))).toThrow('別のトランザクションは始められない')
  let late: Draft<Task> | undefined
  transact((draft) => void (late = draft))
  expect(() => late?.remove('t11')).toThrow('終わったトランザクションでは、更新できない')
  expect(table.getState().size).toBe(11)
})

test('制約は、変更と行を渡すだけで確かめられる', () => {
  const rows = [
    { id: 'a', parentId: null, title: '設計' },
    { id: 'b', parentId: null, title: '設計' },
  ]
  const byId = new Map(rows.map((row) => [row.id, row]))
  expect(uniqueTitle({ changes: [{ after: rows[1] }], rows: byId })).toEqual(['同じ親の下に「設計」がもうあります'])
  // 変わっていない行は検証しない
  expect(uniqueTitle({ changes: [], rows: byId })).toEqual([])
})

test('間違いは、型エラーになる', () => {
  const { transact } = createTransactions<Task>({ first: example, constraints: [singlePick], save: () => {} })
  // @ts-expect-error status の値が違う
  void (() => transact((draft) => draft.update('t1', { status: 'finished' })))
  // @ts-expect-error id は更新できない
  void (() => transact((draft) => draft.update('t1', { id: 't2' })))
  // @ts-expect-error picked が抜けている
  void (() => transact((draft) => draft.insert({ id: 'x', parentId: null, title: '追加', status: 'todo' })))
  const onTime = ({ changes }: Change<{ id: string; dueDate: string }>) => (changes.length > 9 ? ['多すぎます'] : [])
  // @ts-expect-error タスクに dueDate はない
  void (() => createTransactions<Task>({ first: example, constraints: [onTime], save: () => {} }))
  const other = createTransactions({ first: [{ id: 'a', title: 'x' }], constraints: [], save: () => {} })
  // @ts-expect-error picked のない行には使えない
  void (() => other.transact((draft) => pickOne(draft, 'a')))
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [006 コマンドとイベント](../006-commands-and-events/README.md) | [007 エンティティの増減](../007-entity-lifecycle/README.md) | 010 この案 |
| --- | --- | --- | --- | --- |
| 検証する場所 | なし | コマンドのミドルウェア | 更新する関数の中 | 制約のパーツ |
| 検証するもの | なし | 頼まれたこと（更新する前） | 移す先（更新する前） | 更新した後の state |
| 制約を満たさない更新 | そのまま入る | コマンドを通さなければ入る | `parentId` を直接更新すれば入る | 入らない |
| 複数の更新 | 1つの関数の中で、配列を作り直す | コマンドごとに反映する | フィールドごとに反映する | まとめて確定するか、全部やめる |
| 保存 | 全件 | 全件 | 変わった値だけ | 全件 |

データベースのトランザクションと、確定するときに検証する制約（deferred constraint）を、メモリーの中の store に持ち込んだ形です。

006 のミドルウェアは「本当に動かしますか」のように、更新する前に利用者へ聞く処理に向いています。この案は、だれがどう更新しても守りたい条件に向いています。両方を使うこともできる見込みです。

更新の種類が少なく、守る条件も1つか2つなら、001 のまま、更新する関数に検証を書くほうが簡単です。

## 弱い点とオーナーの指摘

弱い点：

- **断られるかは、操作した後にしか分からない。** 移す先の一覧には、選んでも断られる枝が出る。007 は、移せない先を一覧から除いていた。確定せずに検証だけを行う関数があれば除けるが、作っていない。
- **読み込んだデータは検証しない。** 制約を後から足すと、もう保存されている違反はそのまま残る。変更した行だけを調べる制約なので、触らないかぎり気づかない。
- **制約どうしの関係は、分からない。** 2つの制約が両立しないと、ある操作がいつも断られるが、理由の文からしか気づけない。制約が増えると、確定の時間も延びる見込み。
- **調べる変更を間違えると、見逃す。** 速さのために、制約は関係する変更だけを調べる。どの変更が関係するかは、型では確かめられない。
- **画面の外の制約には使えない。** `transact` は同期の処理だけ。サーバーに聞かないと分からない条件は検証できない。→ A-013（#259）で、後から断られる場合を試す。
- **1件の更新でも、全件をコピー・再計算・保存する。** 11,020件で25ミリ秒ほど。
- **2つのタブで動かすと、後から保存したほうで全部が上書きされる。** 制約は、1つのタブの中だけで効く。→ A-012（#257）で、マージする方式を試す。
- **例外は、画面に出ない。** 理由が出るのは、制約で断ったときだけ。容量不足では、state は変わらないが、何も表示されない。
- 理由の文は、制約のパーツに日本語で書いた。操作ごとに言い方を変えることはできない。
- 007 と同じく、子を全部なくした枝は、前の `status` に戻る。

オーナーの指摘：まだない。
