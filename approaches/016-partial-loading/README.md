# 016 枝を開いたときに、その枝のタスクだけを読み込む

## 狙い

上位のタスクと件数だけを先に読み込み、下の作業は枝を開いたときに読み込む、部分読み込み（lazy loading）のアーキテクチャです。

- **構成**：読み込みと更新を保存先に頼む store、一部だけの state にも当てはめられる純粋関数（reducer）、表示に必要な枝を決める派生状態、Presentational コンポーネント
- **状態の持ち方**：正本は保存先のタスク。手元には、上位のタスクの全部（`base`）と、読み込んだ枝の作業（`parts`）だけを持つ。上位のタスクは、すぐ下の作業の件数（`own`）を持つ
- **データフロー**：枝を選ぶ → 必要な枝（派生状態） → 足りない分を保存先に頼む → `parts` に追加 → 派生状態 → Props → UI。更新は 013 と同じく、先に画面へ反映してから送る
- **依存の向き**：パーツどうしは import しない。UI のパーツは、読み込みが途中かどうかを Props でしか知らない。通信を知るのは、`assemble.tsx` に渡す `send` だけ
- **トレードオフ**：タスクが増えても、受け取る量と動かす時間の増え方が小さい。一方、手元に全部のタスクがないので、件数の計算と更新のパーツは専用に作る必要があり、枝を開くたびに作業が出るまで待つ

## 全体の形

```mermaid
flowchart LR
  L["BranchList"] -->|onPick| K["picked"]
  K --> N["visible-branches<br/>（必要な枝）"]
  N -->|足りない枝| S["send"] <--> R[("保存先<br/>（偽のサーバー）")]
  V["Board"] -->|"onMove（mutate）"| P[("pending")]
  P -->|古い順に1件ずつ| S
  S -->|返事| C[("confirmed<br/>base・parts")]
  C --> M["moveBranch を順に当てはめる"]
  P --> M
  M -->|uppers| D["count-below<br/>branch-rows"] -->|Props| L
  M -->|"uppers・leaves"| E["status-columns"] -->|Props| V
  M -->|"uppers・leaves"| F["missing-leaves"] -->|Props| O["LoadNote"]
```

| 手元にあるもの | いつ受け取るか | 中身 |
| --- | --- | --- |
| 上位のタスク（`base`） | 開いたときに全部 | 名前、親の `id`、すぐ下の作業の件数（`own`） |
| 作業（`parts`） | その枝がボードに出るとき。親ごとにまとめて | 名前、`status` |

枝の件数は、`own` を下から足し上げた派生状態です。作業を1件も読み込まなくても計算できます。

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. 保存先に頼むのは、いつも1つずつ。前の返事が来てから次を頼む。返事の順番が入れ替わらないので、古い返事で新しい state を上書きしない。
3. 読み込みと更新を、同じ1つの依頼にまとめる。更新の返事にも、足りない枝の作業が入る。
4. 返事には、手元のバージョン（`since`）より後に変わった部分を全部入れる。`own` と、読み込んだ作業が食い違わない。
5. reducer は、`parts` に全部がそろっていても、一部だけでも、同じ関数を使う。保存先は全部に、画面は一部に当てはめる。

## 共通ライブラリ

2ファイル、合わせて148行です。タスクのことは知らず、`base` と `parts` の型も決めていません。

**`library/value.ts`** 013 と同じ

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

**`library/partial.ts`** 一部だけを読み込んだ state と、送信待ちの更新

```ts
import { derive, state, type Value } from './value'

/** 手元にある state。base は全体の概要、parts は、必要になったときに受け取る部分。 */
export type Snapshot<Base, Part> = { base: Base; parts: Readonly<Record<string, Part>> }

/** まだ保存できたと分かっていない更新。id は、送り直しても二重に反映しないための印（idempotency key）。 */
export type Pending<M> = { id: string; mutation: M }

export type Request<M> = {
  /** 手元にある state のバージョン */
  since: number
  /** いま必要な部分のキー */
  keys: string[]
  /** すでに受け取った部分のキー */
  have: string[]
  mutation?: Pending<M> | undefined
}

export type Reply<Base, Part> = {
  version: number
  /** since から変わっていなければ undefined */
  base?: Base | undefined
  /** keys のうちまだ渡していない部分と、have のうち since より後に変わった部分 */
  parts: Record<string, Part>
}

/** 保存先に頼む。例外は「保存できたかどうか分からない」ことを表す（通信の失敗など）。 */
export type Send<Base, Part, M> = (request: Request<M>) => Promise<Reply<Base, Part>>

type Phase = 'idle' | 'busy' | 'failed'
type Sync<Base, Part, M> = { version: number; confirmed: Snapshot<Base, Part>; pending: Pending<M>[]; phase: Phase }

type Needs<Base, Part, M> = {
  first: { version: number; base: Base }
  /** 一部しか読み込んでいない state にも当てはめられる純粋関数。何も変わらなければ、同じ state を返す。 */
  reducer: (now: Snapshot<Base, Part>, mutation: M) => Snapshot<Base, Part>
  /** その更新を当てはめるのに必要な部分のキー */
  keysOf: (mutation: M) => string[]
  send: Send<Base, Part, M>
  newId: () => string
}

export const createPartial = <Base, Part, M>({ first, reducer, keysOf, send, newId }: Needs<Base, Part, M>) => {
  const { value: sync, set } = state<Sync<Base, Part, M>>({
    version: first.version,
    confirmed: { base: first.base, parts: {} },
    pending: [],
    phase: 'idle',
  })
  const patch = (next: Partial<Sync<Base, Part, M>>) => set({ ...sync.getState(), ...next })

  const confirmed = derive([sync], (s) => s.confirmed)
  const pending = derive([sync], (s) => s.pending)
  const current: Value<Snapshot<Base, Part>> = derive([confirmed, pending], (from, rest) =>
    rest.reduce((now, { mutation }) => reducer(now, mutation), from),
  )
  let needed: () => string[] = () => []

  /** 送る更新か、足りない部分がある間、1回ずつ頼む。返事の順番が入れ替わらないので、古い返事で上書きしない。 */
  const flush = async () => {
    if (sync.getState().phase === 'busy') return
    for (;;) {
      const { version, confirmed, pending } = sync.getState()
      const mutation = pending[0]
      const keys = [...new Set([...needed(), ...pending.flatMap((p) => keysOf(p.mutation))])]
      if (!mutation && keys.every((key) => key in confirmed.parts)) return patch({ phase: 'idle' })
      patch({ phase: 'busy' })
      try {
        const reply = await send({ since: version, keys, have: Object.keys(confirmed.parts), mutation })
        const parts = { ...confirmed.parts, ...reply.parts }
        const lost = keys.find((key) => !(key in parts))
        if (lost !== undefined) throw new Error(`返事に ${lost} がない`)
        patch({
          version: reply.version,
          confirmed: { base: reply.base ?? confirmed.base, parts },
          pending: mutation ? sync.getState().pending.slice(1) : sync.getState().pending,
        })
      } catch {
        return patch({ phase: 'failed' })
      }
    }
  }

  return {
    current,
    pending,
    phase: derive([sync], (s) => s.phase),
    mutate: (mutation: M) => {
      const now = current.getState()
      if (Object.is(reducer(now, mutation), now)) return
      patch({ pending: [...pending.getState(), { id: newId(), mutation }] })
      void flush()
    },
    /** 必要な部分のキーを購読し、足りなければ読み込む。 */
    keepLoaded: (keys: Value<string[]>) => {
      needed = keys.getState
      keys.subscribe(() => void flush())
      void flush()
    },
    retry: () => void flush(),
  }
}
```

- **読み込みは、コンポーネントではなく、派生状態から始まる。** `keepLoaded` に渡した「必要なキー」が変わると、足りない分をまとめて1回で頼む。外側のボードと内側のボードが、別々に、または順番に読み込むこと（リクエストのウォーターフォール）が起きない。
- **`keysOf` は、送信待ちの更新を計算し直すのに必要な部分。** 作業を1件動かした更新は、その作業がどの列にあったかが分からないと、件数を直せない。
- **楽観的更新は 013 より小さくした。** 断られた更新の理由と、リロードした後の送り直しは入れていない。どちらも 013 で確かめてあり、この案の題ではないため。

## パーツ群

11個です。`Board`・`BranchList`・`saved-value` の3個は、001 のコードを1文字も直していません。

| パーツ | 種類 | 引数（UI は Props） | 戻り値 |
| --- | --- | --- | --- |
| `move-branch` | 純粋関数（reducer） | `{ base, parts }` と `{ id, to, leafOf }` | 新しい `{ base, parts }` |
| `count-below` | 派生状態 | `uppers` | `counts` |
| `branch-rows` | 派生状態 | `uppers` `counts` | `rows` |
| `status-columns` | 派生状態 | `uppers` `counts` `leaves` | `columnsOf` |
| `visible-branches` | 派生状態 | `uppers` `pickedId` | `ids` |
| `missing-leaves` | 派生状態 | `uppers` `leaves` | `missingOf` |
| `LoadNote` | UI | `missing` `failed` `onRetry` | |
| `SaveStatus` | UI | `count` `failed` `onRetry` | |
| `saved-value` | 状態（001 と同じ） | `key` `first` `storage` | `value` `set` |
| `BranchList` | UI（001 と同じ） | `rows` `pickedId` `onPick` | |
| `Board` | UI（001 と同じ） | `rootId` `columnsOf` `onMove` `Inside` | |

001 の `move-branch`・`count-below`・`branch-rows`・`status-columns` は使えませんでした。どれも「全部のタスクがある」ことを前提に、子がないものを作業とみなすので、作業を読み込んでいない上位のタスクを、作業と取り違えます。

### 更新するパーツ

**`parts/move-branch.ts`**

```ts
type Status = 'todo' | 'doing' | 'done'
type Upper = { id: string; parentId: string | null; own: Record<Status, number> }
type Leaf = { id: string; status: Status }
type Loaded<U, L> = { base: U[]; parts: Readonly<Record<string, L[]>> }
/** leafOf は、作業を動かすときだけ付ける、親の id。 */
type Move = { id: string; to: Status; leafOf?: string | undefined }

const STATUSES = ['todo', 'doing', 'done'] as const

/** 枝を動かす純粋関数。読み込んでいない作業は件数だけを、読み込んだ作業は status も変える。 */
export const moveBranch = <U extends Upper, L extends Leaf>(now: Loaded<U, L>, move: Move): Loaded<U, L> => {
  const { id, to, leafOf } = move
  if (leafOf !== undefined) {
    const from = now.parts[leafOf]?.find((leaf) => leaf.id === id)?.status
    if (from === undefined || from === to) return now
    return {
      base: now.base.map((u) =>
        u.id === leafOf ? { ...u, own: { ...u.own, [from]: u.own[from] - 1, [to]: u.own[to] + 1 } } : u,
      ),
      parts: { ...now.parts, [leafOf]: now.parts[leafOf]!.map((l) => (l.id === id ? { ...l, status: to } : l)) },
    }
  }
  const branch = new Set([id])
  // 親は子より前に並んでいる
  for (const u of now.base) if (u.parentId !== null && branch.has(u.parentId)) branch.add(u.id)
  const inside = now.base.filter((u) => branch.has(u.id))
  // 上位を「進行中」にしても、済んだ作業は戻さない
  const keepDone = to === 'doing' && inside.some((u) => u.own.todo + u.own.doing > 0)
  const from = STATUSES.filter((s) => s !== to && !(keepDone && s === 'done'))
  const moving = new Set(inside.filter((u) => from.some((s) => u.own[s] > 0)).map((u) => u.id))
  if (moving.size === 0) return now
  const parts = { ...now.parts }
  for (const key of Object.keys(parts)) {
    if (moving.has(key)) parts[key] = parts[key]!.map((l) => (from.includes(l.status) ? { ...l, status: to } : l))
  }
  return { base: now.base.map((u) => (moving.has(u.id) ? { ...u, own: moved(u.own, from, to) } : u)), parts }
}

const moved = (own: Record<Status, number>, from: Status[], to: Status) => {
  const next = { ...own }
  for (const s of from) {
    next[to] += next[s]
    next[s] = 0
  }
  return next
}
```

「済んだ作業は戻さない」の判断にも件数だけを使うので、読み込んでいない作業があっても、結果は変わりません。

### 派生状態のパーツ

**`parts/count-below.ts`**

```ts
import { derive, type Value } from '../library/value'

type Count = { todo: number; doing: number; done: number }
type Upper = { id: string; parentId: string | null; own: Count }

/** すぐ下の作業の件数（own）を足し上げて、枝の全部の件数にする。 */
export const countBelow = ({ uppers }: { uppers: Value<Upper[]> }) => {
  const counts = derive([uppers], (all) => {
    const byId = new Map<string, Count>(all.map((u) => [u.id, { ...u.own }]))
    // 親は子より前に並んでいるので、後ろから足し上げる
    for (const u of all.toReversed()) {
      const above = u.parentId === null ? undefined : byId.get(u.parentId)
      if (above) for (const s of ['todo', 'doing', 'done'] as const) above[s] += byId.get(u.id)![s]
    }
    return byId
  })
  return { counts }
}
```

**`parts/branch-rows.ts`**

```ts
import { derive, type Value } from '../library/value'

type Upper = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }
type Needs = { uppers: Value<Upper[]>; counts: Value<Map<string, Count>> }

export const branchRows = ({ uppers, counts }: Needs) => {
  const rows = derive([uppers, counts], (all, byId) => {
    const depth = new Map<string | null, number>([[null, -1]])
    return all.map((u) => {
      depth.set(u.id, (depth.get(u.parentId) ?? -1) + 1)
      const c = byId.get(u.id)!
      return { id: u.id, title: u.title, depth: depth.get(u.id)!, done: c.done, total: c.todo + c.doing + c.done }
    })
  })
  return { rows }
}
```

**`parts/status-columns.ts`**

```ts
import { derive, type Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Upper = { id: string; parentId: string | null; title: string }
type Leaf = { id: string; title: string; status: Status }
type Needs = {
  uppers: Value<Upper[]>
  counts: Value<Map<string, Record<Status, number>>>
  leaves: Value<Readonly<Record<string, Leaf[]>>>
}

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

/** 上位のカードと、読み込んだ作業のカードを列に分ける。読み込んでいない作業は入らない。 */
export const statusColumns = ({ uppers, counts, leaves }: Needs) => {
  const children = derive([uppers], (all) => Map.groupBy(all, (u) => u.parentId))
  const columnsOf = derive([children, counts, leaves], (below, byId, loaded) => (rootId: string) => {
    const upperCards = (below.get(rootId) ?? []).map((u) => {
      const c = byId.get(u.id)!
      const total = c.todo + c.doing + c.done
      const status = c.done === total ? 'done' : c.todo === total ? 'todo' : 'doing'
      return { id: u.id, title: u.title, note: `${c.done} / ${total}`, upper: true, status }
    })
    const leafCards = (loaded[rootId] ?? []).map((l) => ({ ...l, note: '', upper: false }))
    const cards = [...upperCards, ...leafCards]
    return (['todo', 'doing', 'done'] as const).map((id) => ({
      id,
      label: LABELS[id],
      cards: cards.filter((card) => card.status === id),
    }))
  })
  return { columnsOf }
}
```

**`parts/visible-branches.ts`**

```ts
import { derive, type Value } from '../library/value'

type Upper = { id: string; parentId: string | null; own: { todo: number; doing: number; done: number } }
type Needs = { uppers: Value<Upper[]>; pickedId: Value<string> }

/** ボードに作業のカードが出る枝。選んだ枝と、そのすぐ下の枝のうち、作業を直接持つもの。 */
export const visibleBranches = ({ uppers, pickedId }: Needs) => {
  const ids = derive([uppers, pickedId], (all, picked) =>
    all
      .filter((u) => (u.id === picked || u.parentId === picked) && u.own.todo + u.own.doing + u.own.done > 0)
      .map((u) => u.id),
  )
  return { ids }
}
```

**`parts/missing-leaves.ts`**

```ts
import { derive, type Value } from '../library/value'

type Count = { todo: number; doing: number; done: number }
type Needs = { uppers: Value<{ id: string; own: Count }[]>; leaves: Value<Readonly<Record<string, unknown>>> }

/** その枝のすぐ下にあって、まだ読み込んでいない作業の件数。全部あれば undefined。 */
export const missingLeaves = ({ uppers, leaves }: Needs) => {
  const missingOf = derive([uppers, leaves], (all, loaded) => {
    const own = new Map(all.map((u) => [u.id, u.own]))
    return (id: string): Count | undefined => {
      const c = own.get(id)
      return id in loaded || !c || c.todo + c.doing + c.done === 0 ? undefined : c
    }
  })
  return { missingOf }
}
```

### UI のパーツ

**`parts/LoadNote.tsx`**

```tsx
type Props = {
  /** まだ読み込んでいない作業の件数。なければ何も出さない。 */
  missing: { todo: number; doing: number; done: number } | undefined
  failed: boolean
  onRetry: () => void
}

export const LoadNote = ({ missing, failed, onRetry }: Props) => {
  if (!missing) return null
  const { todo, doing, done } = missing
  return (
    <p role="note" style={{ margin: '4px 0', fontSize: 12, color: failed ? '#a11' : '#456' }}>
      作業 {todo + doing + done}件（これから {todo}・進行中 {doing}・終わった {done}）
      {failed ? 'を読み込めなかった ' : 'を読み込み中'}
      {failed && <button onClick={onRetry}>再試行</button>}
    </p>
  )
}
```

**`parts/SaveStatus.tsx`**

```tsx
type Props = {
  /** まだ保存できていない更新の件数 */
  count: number
  failed: boolean
  onRetry: () => void
}

export const SaveStatus = ({ count, failed, onRetry }: Props) => {
  return (
    <div role="status" style={{ marginBottom: 8 }}>
      {count === 0 ? 'すべて保存した' : failed ? `通信に失敗した。未保存 ${count}件 ` : `保存中 ${count}件`}
      {count > 0 && failed && <button onClick={onRetry}>再試行</button>}
    </div>
  )
}
```

### 001 と同じパーツ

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

読み込み中の表示は、`Branch` が `LoadNote` を `Board` の上に並べるだけです。`Board` には、読み込みが終わっていない列がそのまま渡ります。

**`assemble.tsx`**

```tsx
import { createPartial, type Send } from './library/partial'
import { derive, useValue } from './library/value'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { LoadNote } from './parts/LoadNote'
import { missingLeaves } from './parts/missing-leaves'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'
import { SaveStatus } from './parts/SaveStatus'
import { statusColumns } from './parts/status-columns'
import { visibleBranches } from './parts/visible-branches'

type Status = 'todo' | 'doing' | 'done'
/** 上位のタスク。own は、すぐ下にある作業の件数。 */
export type Upper = { id: string; parentId: string | null; title: string; own: Record<Status, number> }
/** 作業。親の id ごとにまとめて読み込む。 */
export type Leaf = { id: string; title: string; status: Status }
export type Move = { id: string; to: Status; leafOf?: string | undefined }

type Needs = {
  first: { version: number; base: Upper[] }
  send: Send<Upper[], Leaf[], Move>
  storage: Pick<Storage, 'getItem' | 'setItem'>
  newId?: () => string
}

export const assemble = ({ first, send, storage, newId = () => crypto.randomUUID() }: Needs) => {
  const picked = savedValue({ key: 'picked', first: first.base[0]!.id, storage })
  const { current, pending, phase, mutate, keepLoaded, retry } = createPartial<Upper[], Leaf[], Move>({
    first,
    reducer: moveBranch,
    keysOf: ({ leafOf }) => (leafOf === undefined ? [] : [leafOf]),
    send,
    newId,
  })
  const uppers = derive([current], (now) => now.base)
  const leaves = derive([current], (now) => now.parts)

  keepLoaded(visibleBranches({ uppers, pickedId: picked.value }).ids)
  const { counts } = countBelow({ uppers })
  const { rows } = branchRows({ uppers, counts })
  const { columnsOf } = statusColumns({ uppers, counts, leaves })
  const { missingOf } = missingLeaves({ uppers, leaves })

  const Branch = ({ rootId, nested = false }: { rootId: string; nested?: boolean }) => {
    const move = (id: string, to: Status) => {
      const isLeaf = leaves.getState()[rootId]?.some((leaf) => leaf.id === id)
      mutate({ id, to, leafOf: isLeaf ? rootId : undefined })
    }
    return (
      <>
        <LoadNote missing={useValue(missingOf)(rootId)} failed={useValue(phase) === 'failed'} onRetry={retry} />
        <Board rootId={rootId} columnsOf={useValue(columnsOf)} onMove={move} {...(nested ? {} : { Inside })} />
      </>
    )
  }
  const Inside = ({ rootId }: { rootId: string }) => <Branch rootId={rootId} nested />

  const Screen = () => {
    const pickedId = useValue(picked.value)
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <BranchList rows={useValue(rows)} pickedId={pickedId} onPick={picked.set} />
        <div>
          <SaveStatus count={useValue(pending).length} failed={useValue(phase) === 'failed'} onRetry={retry} />
          <Branch rootId={pickedId} />
        </div>
      </div>
    )
  }
  return { Screen }
}
```

ここから下は、動かすための残りのファイルです。

**`fake-server.ts`** 遅れと失敗を起こせる、偽の保存先。本番では使わない

```ts
import type { Send, Snapshot } from './library/partial'

type Network = { delay: number; offline: boolean; loseReply: boolean }
type Needs<Base, Part, M> = {
  /** 全部の部分がそろった state */
  first: Snapshot<Base, Part>
  reducer: (now: Snapshot<Base, Part>, mutation: M) => Snapshot<Base, Part>
  storage: Pick<Storage, 'getItem' | 'setItem'>
  network?: Partial<Network>
}
/** changedAt は、部分ごとの、最後に変わったバージョン。applied は、反映済みの更新の id。 */
type Saved<Base, Part> = {
  version: number
  all: Snapshot<Base, Part>
  changedAt: Record<string, number>
  applied: string[]
}

/** 遅れと失敗を起こせる、偽の保存先。画面と同じ reducer を、全部の部分がそろった state に使う。 */
export const createFakeServer = <Base, Part, M>(needs: Needs<Base, Part, M>) => {
  const { first, reducer, storage } = needs
  let network: Network = { delay: 0, offline: false, loseReply: false, ...needs.network }
  const read = (): Saved<Base, Part> => {
    const text = storage.getItem('server')
    return text === null ? { version: 0, all: first, changedAt: {}, applied: [] } : JSON.parse(text)
  }
  const apply = (saved: Saved<Base, Part>, id: string, mutation: M): Saved<Base, Part> => {
    const version = saved.version + 1
    const all = reducer(saved.all, mutation)
    const changedAt = { ...saved.changedAt }
    for (const key of Object.keys(all.parts)) if (all.parts[key] !== saved.all.parts[key]) changedAt[key] = version
    return { version, all, changedAt, applied: [...saved.applied, id] }
  }
  const connect = async () => {
    await new Promise((resolve) => setTimeout(resolve, network.delay))
    if (network.offline) throw new Error('つながらない')
  }
  const send: Send<Base, Part, M> = async ({ since, keys, have, mutation }) => {
    await connect()
    let saved = read()
    if (mutation && !saved.applied.includes(mutation.id)) {
      saved = apply(saved, mutation.id, mutation.mutation)
      storage.setItem('server', JSON.stringify(saved))
    }
    if (network.loseReply) throw new Error('返事が届かない')
    const { version, all, changedAt } = saved
    const had = new Set(have)
    const wanted = [...new Set([...keys, ...have])].filter((key) => !had.has(key) || (changedAt[key] ?? 0) > since)
    return {
      version,
      base: version === since ? undefined : all.base,
      parts: Object.fromEntries(wanted.flatMap((key) => (key in all.parts ? [[key, all.parts[key]!]] : []))),
    }
  }
  return {
    /** 最初の読み込み。概要だけを返す。 */
    open: async () => {
      await connect()
      const { version, all } = read()
      return { version, base: all.base }
    },
    send,
    read,
    setNetwork: (next: Partial<Network>) => {
      network = { ...network, ...next }
    },
  }
}
```

**`split-tasks.ts`** 全部のタスクから、`base` と `parts` を作る。本番では、保存先が行う

```ts
import type { Leaf, Upper } from './assemble'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }

/** 全部のタスクを、上位のタスクと、親ごとの作業に分ける。 */
export const splitTasks = (tasks: Task[]): { base: Upper[]; parts: Record<string, Leaf[]> } => {
  const parents = new Set(tasks.map((t) => t.parentId))
  const base: Upper[] = []
  const byId = new Map<string, Upper>()
  const parts: Record<string, Leaf[]> = {}
  // 親は子より前に並んでいる
  for (const { id, parentId, title, status } of tasks) {
    if (parents.has(id) || parentId === null) {
      const upper = { id, parentId, title, own: { todo: 0, doing: 0, done: 0 } }
      base.push(upper)
      byId.set(id, upper)
    } else {
      byId.get(parentId)!.own[status]++
      ;(parts[parentId] ??= []).push({ id, title, status })
    }
  }
  return { base, parts }
}
```

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble, type Leaf, type Move, type Upper } from './assemble'
import { example } from './example'
import { createFakeServer } from './fake-server'
import { moveBranch } from './parts/move-branch'
import { splitTasks } from './split-tasks'

const server = createFakeServer<Upper[], Leaf[], Move>({
  first: splitTasks(example),
  reducer: moveBranch,
  storage: localStorage,
  network: { delay: 1000 },
})

const { Screen } = assemble({ first: await server.open(), send: server.send, storage: localStorage })

createRoot(document.getElementById('root')!).render(
  <>
    <fieldset style={{ marginBottom: 12 }}>
      <legend>偽の保存先（試すときだけ使う）</legend>
      <label>
        <input type="checkbox" onChange={(e) => server.setNetwork({ offline: e.target.checked })} />
        通信を切る
      </label>
    </fieldset>
    <Screen />
  </>,
)
```

例のデータは 001 と同じです。

**`example.ts`**

```ts
import type { Task } from './split-tasks'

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

検証したのは、作業を読み込んでいなくても、件数と、上位のタスクを動かした結果が正しいかです。結果は、**正しくなりました。最初に受け取るデータは、全部を読み込む形の6〜8分の1ほどに減りました**。

`node scripts/try-approach.mjs approaches/016-partial-loading /tmp/try` で、このファイルのコードを取り出し、型の確認・下の12のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **作業を1件も受け取らなくても、件数は合う。** 最初の返事に入っていたのは上位の4件だけで、サマリーの件数は、全部のタスクから数えたものと同じだった。
- **一部だけに当てはめても、結果は同じ。** 60件の不規則な木500通りで、一部だけを読み込んで10回動かした結果は、全部を動かしてからその一部を取り出したものと、毎回同じだった。
- **不規則に混ぜても食い違わない。** 読み込み・移動・切断・返事の紛失・ほかの人の更新を混ぜた40回の操作を、50通り試した。途中のどの時点でも、`own` と、読み込んだ作業の件数が同じだった。最後は、保存先とも同じになった。
- **変わった部分を返事に入れるのは必要だった。** 偽の保存先が、読み込み済みの作業を送り直さないように変えると、上のテストを含む2つが失敗した。
- **枝を開くときの依頼は1回。** 選んだ枝と、すぐ下の枝の作業が、1回の返事でそろった。開いたことのある枝では、何も頼まなかった。
- **読み込み中も失敗したときも、上位のタスクを動かせる。** 上位のカードは、枝を選んだ直後から出ている。通信を切って動かした後、再試行を1回押すと、作業がそろい、更新も保存された。
- **読み込んでいる途中に動かしても合う。** 動かす前の作業が届いても、送信待ちの更新を当てはめて表示した。
- **パーツは独立している。** 11個のパーツの import は、`react` と `library/value` だけだった。
- **Chromium でも動いた。** 読み込み中の移動・切断・再試行・リロードを、1秒の遅れを入れて確かめた。

### Suspense と `use` で作る形と比べる

題では、React の Suspense と `use` で読み込みを待つ形を考えていました。`Branch` を直して両方を作り、Chromium で比べました（1,102件、読み込み中に、上位のカードのボタンにフォーカスを置く）。

| | 読み込み中のカード | 作業が届いた後 |
| --- | --- | --- |
| Suspense。`fallback` は文だけ | 0枚 | ボードが表示される |
| Suspense。`fallback` にも `Board` を置く | 22枚（上位のタスク） | ボードの DOM が作り直され、フォーカスが外れる |
| **この案（件数を Props で渡す）** | 22枚（上位のタスク） | 同じ DOM にカードが増え、フォーカスも残る |

Suspense は、待っている間、囲んだところを `fallback` に置きかえます。この画面では、上位のタスクは最初から全部あり、足りないのは作業だけなので、置きかえずに足すほうが合っていました。上位のタスクもなく、何も表示できない画面なら、Suspense が合う見込みです。

### 受け取る量と速さ

作った木を Chromium で動かし、全部を読み込む 013 と比べました。保存先の遅れは300ミリ秒で、データの大きさによる転送の時間は入っていません。量は JSON の文字数です。時間はミリ秒で、案の順番を逆にして2回測り、2回の値を並べました。「動かす」は、内側のカードを動かすクリックからレイアウトまで、「返事の処理」は、返事が届いてからレイアウトまでの、それぞれ20回の中央値です。

| | 最初に受け取る量 | 動かすたびに受け取る量 | 動かす | 返事の処理 |
| --- | --- | --- | --- | --- |
| 1,102件 013 | 7.9万 | 7.9万 | 3.3 / 3.1 | 5.9 / 5.8 |
| 1,102件 016 | 0.9万＋作業 0.5万 | 1.0万 | 3.6 / 2.7 | 5.2 / 4.5 |
| 11,020件 013 | 82.7万 | 82.7万 | 9.2 / 9.7 | 11.7 / 10.1 |
| 11,020件 016 | 9.8万＋作業 0.3万 | 9.8万 | 4.6 / 5.3 | 6.6 / 6.4 |
| 33,060件 013 | 254.4万 | 254.4万 | 28.1 / 27.1 | 28.9 / 28.9 |
| 33,060件 016 | 29.6万＋作業 0.4万 | 29.6万 | 9.9 / 9.1 | 10.2 / 7.8 |

- 1,102件では、量は減るが、動かす速さはほとんど変わらない。差が出るのは1万件あたりから。
- 残った量のほとんどは、上位のタスク。上位のタスクは全体の1割ほど（100件・1,038件・3,092件）で、その割合が高い木では、差は小さくなる。
- 最初の画面を作る時間（データの JSON を読むところからレイアウトまで）は、33,060件で 013 が135.1と129.9、016 が101.2と100.3。サマリーの3,092行の描画は減らない。
- 作業が出るまでの往復は、開いたときに、013 の1回に対して2回になる。

作りながら分かったこと：

- はじめは、バージョンが変わるたびに、返事にない枝の作業を捨てる形を考えた。動かした直後に、前に開いた枝へ切り替えると、出ていた作業が消えてから出直すことになるので、変わった部分だけを送り直してもらう形にした。
- 読み込みと更新を同時に頼むと、返事の順番しだいで、古い作業が新しい件数と並ぶ。1つずつ頼む形にすると、順番を確かめる処理が要らなくなった。その分、待つ時間は延びる（下の「弱い点」）。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Leaf, type Move, type Upper } from './assemble'
import { example } from './example'
import { createFakeServer } from './fake-server'
import { createPartial, type Request } from './library/partial'
import { state } from './library/value'
import { moveBranch } from './parts/move-branch'
import { splitTasks } from './split-tasks'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
let ids = 0
const newId = () => `m${ids++}`
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const settle = async <T,>(promise: Promise<T>) => {
  await vi.advanceTimersByTimeAsync(100)
  return promise
}
const createServer = (tasks = example) => {
  const server = createFakeServer<Upper[], Leaf[], Move>({
    first: splitTasks(tasks),
    reducer: moveBranch,
    storage: memory(),
    network: { delay: 100 },
  })
  const requests: Request<Move>[] = []
  const send: typeof server.send = (request) => {
    requests.push(request)
    return server.send(request)
  }
  return { ...server, send, requests }
}
const open = async (server = createServer()) => {
  const first = await settle(server.open())
  const { Screen } = assemble({ first, send: server.send, storage: memory(), newId })
  render(<Screen />)
  return server
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.queryByRole('article', { name: title })?.closest('section')?.ariaLabel
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const notes = () => screen.queryAllByRole('note').map((p) => p.textContent)
const statusOf = (server: ReturnType<typeof createServer>, title: string) =>
  Object.values(server.read().all.parts).flat().find((leaf) => leaf.title === title)?.status

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(11)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('最初に作業を1件も受け取らなくても、サマリーの件数は、全部のタスクから数えたものと同じ', async () => {
  const server = createServer()
  const first = await settle(server.open())
  expect(first.base.map((u) => u.title)).toEqual(['受注システムの入れ替え', '受注の受付', '入力の確認', '古いデータの移行'])
  expect(JSON.stringify(first)).not.toContain('与信の照合')
  await open(server)
  const rows = within(screen.getByRole('navigation')).getAllByRole('button')
  expect(rows.map((b) => b.textContent)).toEqual([
    '受注システムの入れ替え 2 / 7',
    '受注の受付 2 / 4',
    '入力の確認 1 / 3',
    '古いデータの移行 0 / 2',
  ])
})

test('枝を開くと、上位のカードはすぐに、作業のカードは1回の読み込みでそろう', async () => {
  const server = await open()
  expect(columnOf('受注の受付')).toBe('進行中')
  expect(columnOf('利用者への案内')).toBeUndefined()
  expect(notes()).toEqual([
    '作業 1件（これから 1・進行中 0・終わった 0）を読み込み中',
    '作業 2件（これから 2・進行中 0・終わった 0）を読み込み中',
    '作業 1件（これから 0・進行中 0・終わった 1）を読み込み中',
  ])
  await wait(100)
  expect(notes()).toEqual([])
  expect(['利用者への案内', '画面の設計', '受注の移行'].map(columnOf)).toEqual(['これから', '終わった', 'これから'])
  // まだ開いていない「入力の確認」の下は、読み込んでいない
  expect(server.requests.map((r) => r.keys)).toEqual([['t1', 't2', 't8']])
  // すでに読み込んだ枝を開いても、何も頼まない
  fireEvent.click(branch(/^古いデータの移行/))
  expect(columnOf('受注の移行')).toBe('これから')
  await wait(100)
  expect(server.requests).toHaveLength(1)
})

test('読み込んでいない作業を含む枝を動かしても、すぐに正しい件数になり、開くと動いている', async () => {
  const server = await open()
  await wait(100)
  press('受注の受付を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(branch(/^入力の確認/).textContent).toBe('入力の確認 3 / 3')
  expect(screen.getByRole('status').textContent).toBe('保存中 1件')
  await wait(100)
  expect(screen.getByRole('status').textContent).toBe('すべて保存した')
  expect(statusOf(server, '与信の照合')).toBe('done')
  fireEvent.click(branch(/^入力の確認/))
  await wait(100)
  expect(columnOf('与信の照合')).toBe('終わった')
  // 作業を1件だけ戻すと、親の件数も変わる
  press('与信の照合をこれからへ')
  expect(branch(/^入力の確認/).textContent).toBe('入力の確認 2 / 3')
})

test('読み込んでいる途中に動かしても、届いた作業に反映される', async () => {
  const server = await open()
  press('古いデータの移行を終わったへ')
  await wait(100)
  // 届いた作業は動かす前のものだが、送信待ちの更新を当てはめて表示する
  expect(statusOf(server, '受注の移行')).toBe('todo')
  expect(columnOf('受注の移行')).toBe('終わった')
  await wait(100)
  expect(statusOf(server, '受注の移行')).toBe('done')
  expect(columnOf('受注の移行')).toBe('終わった')
})

test('読み込みに失敗しても上位のタスクは動かせて、再試行すると、作業がそろい、更新も届く', async () => {
  const server = createServer()
  const first = await settle(server.open())
  server.setNetwork({ offline: true })
  const { Screen } = assemble({ first, send: server.send, storage: memory(), newId })
  render(<Screen />)
  await wait(100)
  expect(notes()[0]).toBe('作業 1件（これから 1・進行中 0・終わった 0）を読み込めなかった 再試行')
  press('古いデータの移行を進行中へ')
  await wait(100)
  expect(columnOf('古いデータの移行')).toBe('進行中')
  expect(screen.getByRole('status').textContent).toBe('通信に失敗した。未保存 1件 再試行')
  server.setNetwork({ offline: false })
  fireEvent.click(screen.getAllByRole('button', { name: '再試行' })[0]!)
  await wait(100)
  expect(notes()).toEqual([])
  expect(columnOf('受注の移行')).toBe('進行中')
  expect(statusOf(server, '受注の移行')).toBe('doing')
})

test('返事だけが届かなかった更新を送り直しても、二重に反映しない', async () => {
  const server = await open()
  await wait(100)
  server.setNetwork({ loseReply: true })
  press('利用者への案内を終わったへ')
  await wait(100)
  server.setNetwork({ loseReply: false })
  // その間に、ほかの人が戻した
  await settle(server.send({ since: 0, keys: [], have: [], mutation: { id: 'other', mutation: { id: 't11', to: 'todo', leafOf: 't1' } } }))
  press('再試行')
  await wait(100)
  expect(statusOf(server, '利用者への案内')).toBe('todo')
  expect(columnOf('利用者への案内')).toBe('これから')
})

test('更新の返事を待っている間に枝を開くと、作業が出るまでに最大で2往復かかる', async () => {
  await open()
  await wait(100)
  press('利用者への案内を進行中へ')
  fireEvent.click(branch(/^入力の確認/))
  await wait(100)
  expect(notes()).toHaveLength(1)
  await wait(100)
  expect(columnOf('与信の照合')).toBe('これから')
})

let seed = 1
const random = (n: number) => {
  seed = (seed * 48271) % 2147483647
  return seed % n
}
const STATUSES = ['todo', 'doing', 'done'] as const
/** 深さと件数がばらばらの、60件のタスク */
const randomTasks = () =>
  Array.from({ length: 60 }, (_, i) => ({
    id: `t${i}`,
    parentId: i === 0 ? null : `t${random(Math.min(i, 20))}`,
    title: `t${i}`,
    status: STATUSES[random(3)]!,
  }))
const randomMove = ({ base, parts }: { base: Upper[]; parts: Readonly<Record<string, Leaf[]>> }): Move => {
  const to = STATUSES[random(3)]!
  const keys = Object.keys(parts)
  if (keys.length === 0 || random(2) === 0) return { id: base[random(base.length)]!.id, to }
  const leafOf = keys[random(keys.length)]!
  return { id: parts[leafOf]![random(parts[leafOf]!.length)]!.id, to, leafOf }
}

test('一部だけを読み込んで動かしても、全部を読み込んで動かしてから同じ一部を取り出しても、同じになる', () => {
  for (let round = 0; round < 500; round++) {
    let all: ReturnType<typeof splitTasks> = splitTasks(randomTasks())
    const loaded = Object.keys(all.parts).filter(() => random(2) === 0)
    const pick = ({ base, parts }: typeof all) => ({ base, parts: Object.fromEntries(loaded.map((k) => [k, parts[k]!])) })
    let some = pick(all)
    for (let step = 0; step < 10; step++) {
      const move = randomMove(some)
      all = moveBranch(all, move)
      some = moveBranch(some, move)
      expect(some).toEqual(pick(all))
    }
  }
})

test('読み込み・移動・切断・ほかの人の更新を不規則に混ぜても、件数と作業が食い違わず、最後は保存先と同じになる', async () => {
  const total = { failed: 0, moved: 0, others: 0 }
  for (let round = 0; round < 50; round++) {
    const server = createServer(randomTasks())
    const app = createPartial<Upper[], Leaf[], Move>({
      first: await settle(server.open()),
      reducer: moveBranch,
      keysOf: ({ leafOf }) => (leafOf === undefined ? [] : [leafOf]),
      send: server.send,
      newId,
    })
    const check = () => {
      const { base, parts } = app.current.getState()
      for (const [key, leaves] of Object.entries(parts)) {
        const count = { todo: 0, doing: 0, done: 0 }
        for (const leaf of leaves) count[leaf.status]++
        expect(base.find((u) => u.id === key)!.own).toEqual(count)
      }
    }
    app.current.subscribe(check)
    const all = Object.keys(server.read().all.parts)
    const needed = state<string[]>([])
    app.keepLoaded(needed.value)
    for (let step = 0; step < 40; step++) {
      const action = random(10)
      if (action < 3) {
        app.mutate(randomMove(app.current.getState()))
        total.moved++
      } else if (action < 5) needed.set([all[random(all.length)]!, all[random(all.length)]!])
      else if (action === 5) server.setNetwork({ offline: random(2) === 0, loseReply: random(2) === 0 })
      else if (action === 6) app.retry()
      else if (action === 7) {
        const mutation = { id: newId(), mutation: randomMove(server.read().all) }
        void server.send({ since: 0, keys: [], have: [], mutation }).catch(() => undefined)
        total.others++
      } else await vi.advanceTimersByTimeAsync(random(300))
      if (app.phase.getState() === 'failed') total.failed++
    }
    server.setNetwork({ offline: false, loseReply: false })
    await vi.advanceTimersByTimeAsync(10000)
    app.retry()
    await vi.advanceTimersByTimeAsync(10000)
    // ほかの人の更新は、次に何かを頼んだときに届く
    needed.set(all)
    app.mutate({ id: 't0', to: 'done' })
    await vi.advanceTimersByTimeAsync(10000)
    expect(app.pending.getState()).toEqual([])
    expect(app.current.getState()).toEqual(server.read().all)
  }
  expect(Math.min(total.failed, total.moved, total.others)).toBeGreaterThan(100)
})

test('返事に頼んだ部分が入っていなければ、失敗として扱い、頼み続けない', async () => {
  const send = vi.fn(async () => ({ version: 0, parts: {} }))
  const app = createPartial<Upper[], Leaf[], Move>({
    first: { version: 0, base: [] },
    reducer: moveBranch,
    keysOf: () => [],
    send,
    newId,
  })
  app.keepLoaded(state(['t1']).value)
  await vi.advanceTimersByTimeAsync(1000)
  expect(app.phase.getState()).toBe('failed')
  expect(send).toHaveBeenCalledOnce()
})

test('間違いは、型エラーになる', () => {
  const needs = { first: { version: 0, base: [] as Upper[] }, keysOf: () => [], send: createServer().send, newId }
  const { mutate, keepLoaded } = createPartial<Upper[], Leaf[], Move>({ ...needs, reducer: moveBranch })
  // @ts-expect-error 列にない status へは動かせない
  void (() => mutate({ id: 't1', to: 'archived' }))
  // @ts-expect-error 必要な部分は、変わったら読み込めるように、値ではなく Value で渡す
  void (() => keepLoaded(['t1']))
  // @ts-expect-error 部分の型が、保存先と reducer で違う
  void (() => createPartial<Upper[], { title: string }[], Move>({ ...needs, reducer: moveBranch }))
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [013 楽観的更新](../013-optimistic-updates/README.md) | [015 スナップショット](../015-snapshots/README.md) | 016 この案 |
| --- | --- | --- | --- | --- |
| 手元にあるタスク | 全部 | 全部 | 全部 | 上位の全部と、開いた枝の作業 |
| 件数 | 手元で全部を数える | 手元で全部を数える | 手元で全部を数える | 保存先が数えた件数を足し上げる |
| 最初に減らすもの | なし | なし | 保存したイベント | 読み込むタスク |
| 動かしたときの返事 | なし | 全部のタスク | なし | 上位の全部と、変わった作業 |
| 保存先に要るもの | なし | reducer | なし | reducer、作業の件数、部分ごとのバージョン |

TanStack Query や SWR でも、枝ごとの読み込み・キャッシュ・再試行はできます。この案が共通ライブラリに書いたのは、上位の件数と、開いた枝の作業を、いつも同じバージョンにそろえるためです。枝ごとに別々のキャッシュにすると、片方だけが新しい時間ができます。

## 弱い点とオーナーの指摘

弱い点：

- **上位のタスクは、全部を読み込み、全部を描画する。** 33,060件の例では、1件動かすたびに上位の3,092件（29.6万文字）を受け取り直し、サマリーも3,092行を描画する。→ A-019（#271）で、見えている行だけを描画する方式を試す。
- **更新の返事を待っている間に枝を開くと、作業が出るまでに最大で2往復かかる。** 1つずつ頼むため。テストで確かめた。
- **読み込み中は、列の見出しの件数が少なく出る。** `Board` が、渡されたカードの数を出すため。正しい件数は `LoadNote` に出る。作業が届くと、カードの位置もずれる。
- **派生状態のパーツを、001 と使い回せない。** 「全部のタスクがある」前提で書いたパーツは、後から部分読み込みにすると作り直しになる。UI のパーツは使い回せた。
- **まだ読み込んでいない作業は、探せない。** 名前での検索や、全部の作業の一覧を作るには、保存先に頼む必要がある。
- **上位のカードが、いつも作業より先に並ぶ。** 上位と作業を分けて受け取るので、元の並び順が残らない。
- **読み込んだ作業は、手元から消さない。** 開いた枝が増えるほど、メモリーと、依頼に付けるキーが増える。
- **保存先の仕事が増える。** 件数と、部分ごとの最後に変わったバージョンを持ち、同じ reducer を動かす必要がある。タスクの追加・削除・別の親への移動は作っていない。
- **ほかの人の更新は、次に何かを頼むまで届かない。** 013 と同じ。
- **リロードすると、送っていない更新は消える。** 断られた更新の扱いもない。013 の仕組みと合わせられる見込みだが、作っていない。
- **最初の読み込みに失敗すると、何も表示されない。**

オーナーの指摘：まだない。
