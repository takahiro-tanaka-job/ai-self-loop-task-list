# 009 イベントだけを保存し、いまの状態をそこから計算する

## 狙い

タスクの一覧ではなく、起きたこと（イベント）を追加した順に保存し、いまの state をそこから計算する、イベントソーシングのアーキテクチャです。

- **構成**：イベントを追加・保存する event log、イベントから state を計算する reducer のパーツ、イベントを追加する操作のパーツ、Presentational コンポーネント
- **状態の持ち方**：正本は、追加だけができるイベントの並び。タスクの一覧も、件数や列と同じ派生状態で、保存しない。選んだ枝は取り消す対象ではないので、別に保存する
- **データフロー**：UI → コールバック → 操作のパーツがイベントを追加 → reducer がタスクを計算 → 派生状態 → Props → UI の単方向
- **依存の向き**：パーツどうしは import しない。各パーツは、使うイベントの型と、読み取り専用の store だけに依存する。`assemble.tsx` だけが全体を知る
- **トレードオフ**：取り消し・やり直し・記録を、前からあるパーツを直さずに足せ、リロードしても続けられる。一方、開く時間と保存データがイベントの件数に比例して増え、いちど保存したイベントの型は変えられない

## 全体の形

```mermaid
flowchart LR
  V["Board"] -->|onMove| M["move-branch"]
  M -->|"append（moved）"| L[("event log<br/>localStorage")]
  U["UndoButtons"] -->|"onUndo / onRedo"| R["undo-redo"]
  R -->|"append（undone / redone）"| L
  L -->|全部のイベント| R
  R -->|"active（取り消した分を除く）"| T["current-tasks<br/>（reducer）"]
  T -->|tasks| D["count-below / branch-rows<br/>status-columns"]
  D -->|Props| V
  T -->|tasks| M
  L -->|全部のイベント| H["move-lines"] -->|Props| G["MoveLog"]
```

保存するのは、次の3種類のイベントです。

| イベント | 中身 | 意味 |
| --- | --- | --- |
| `moved` | `id` `to` `leaves` | 上位または末端のタスク `id` を `to` へ動かし、作業 `leaves` の `status` が変わった |
| `undone` | なし | 取り消されていない `moved` のうち、最後のものを取り消した |
| `redone` | なし | 最後に取り消した `moved` を、やり直した |

決まりは4つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. タスクを変えるときは、イベントを追加する。state を直接は更新しない。
3. イベントは書き換えない・消さない。取り消しも、`undone` を追加して表す。
4. イベントには、頼まれたことではなく、結果を書く。どの作業が変わったか（`leaves`）は、動かしたときに決めて保存する。後で「上位を動かしたとき、どの作業を変えるか」の決まりを直しても、過去の結果は変わらない。

## 共通ライブラリ

2ファイル、合わせて97行です。

**`library/value.ts`** 読み取り専用の store と派生状態。001 と同じものに、`useValue` を足した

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

**`library/event-log.ts`** イベントの追加・保存と、イベントからの計算

```ts
import { derive, state, type Value } from './value'

/** 保存したイベント。at は、追加した時刻（エポックからのミリ秒）。 */
export type Logged<E> = E & { at: number }

type Needs = { key: string; storage: Pick<Storage, 'getItem' | 'setItem'>; now: () => number }

/** 追加だけができるイベントの並び。1件を1キーに保存するので、追加しても前のイベントは書き直さない。 */
export const createEventLog = <E extends { type: string }>({ key, storage, now }: Needs) => {
  const load = () => {
    const saved: Logged<E>[] = []
    for (;;) {
      const text = storage.getItem(`${key}/${saved.length}`)
      if (text === null) return saved
      saved.push(JSON.parse(text))
    }
  }
  const { value: events, set } = state(load())
  const append = (event: E) => {
    const all = events.getState()
    const logged = { ...event, at: now() }
    // 保存に失敗したら例外になり、state も変わらない
    storage.setItem(`${key}/${all.length}`, JSON.stringify(logged))
    set([...all, logged])
  }
  return { events, append }
}

/** 途中の state を、この件数ごとにメモリーに残す。取り消したときに、最初から計算し直さないため。 */
const CHECKPOINT_EVERY = 100

/** イベントを古い順に reducer へ渡し、いまの state を計算する。前回と同じ部分は計算し直さない。 */
export const replay = <E, S>(events: Value<E[]>, first: S, reducer: (state: S, event: E) => S): Value<S> => {
  let applied: E[] = []
  let latest = { count: 0, state: first }
  let checkpoints = [latest]
  return derive([events], (all) => {
    let same = 0
    while (same < applied.length && applied[same] === all[same]) same++
    checkpoints = checkpoints.filter(({ count }) => count <= same)
    let { count, state } = latest.count <= same ? latest : checkpoints.at(-1)!
    for (const event of all.slice(count)) {
      state = reducer(state, event)
      count++
      if (count % CHECKPOINT_EVERY === 0) checkpoints.push({ count, state })
    }
    applied = all
    latest = { count, state }
    return state
  })
}
```

- **追加しても、前のイベントは書き直さない。** 1件を1キーに保存する。1つの配列を1キーに保存すると、1件ごとに全部を書き直すことになる。
- **`replay` は、増えた分だけを計算する。** 前回の配列と先頭から比べ、同じ部分は飛ばす。取り消しで配列が短くなったときは、100件ごとに残した途中の state（チェックポイント）から計算する。チェックポイントはメモリーにだけ置き、保存しない。

`replay` に渡す reducer は、React の `useReducer` に渡すものと同じ形の純粋関数です。

## パーツ群

12個です。はじめの8個で 001 と同じ画面を作り、`undo-redo` から下の4個を後から足しました。**6個は 001 のコードを1文字も直していません。**

| パーツ | 種類 | 引数（UI は Props） | 戻り値 |
| --- | --- | --- | --- |
| `current-tasks` | 派生状態（reducer） | `events` `first` | `tasks` |
| `move-branch` | アクション | `tasks` `append` | `move` |
| `saved-value` | 状態（001 と同じ） | `key` `first` `storage` | `value` `set` |
| `count-below` | 派生状態（001 と同じ） | `items` | `counts` |
| `branch-rows` | 派生状態（001 と同じ） | `items` `counts` | `rows` |
| `status-columns` | 派生状態（001 と同じ） | `items` `counts` | `columnsOf` |
| `BranchList` | UI（001 と同じ） | `rows` `pickedId` `onPick` | |
| `Board` | UI（001 と同じ） | `rootId` `columnsOf` `onMove` `Inside` | |
| `undo-redo`（後から足した） | 派生状態とアクション | `events` `append` | `active` `canUndo` `canRedo` `undo` `redo` |
| `UndoButtons`（後から足した） | UI | `canUndo` `canRedo` `onUndo` `onRedo` | |
| `move-lines`（後から足した） | 派生状態 | `events` `tasks` `limit` | `lines` |
| `MoveLog`（後から足した） | UI | `lines` | |

### イベントを追加・計算するパーツ

**`parts/current-tasks.ts`**

```ts
import { replay } from '../library/event-log'
import type { Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Moved = { type: 'moved'; leaves: string[]; to: Status }
type Needs<T> = { events: Value<Moved[]>; first: T[] }

/** 最初のタスクに、動かしたイベントを古い順に当てはめて、いまのタスクを計算する。 */
export const currentTasks = <T extends { id: string; status: Status }>({ events, first }: Needs<T>) => {
  const tasks = replay(events, first, (all, { leaves, to }) => {
    const moving = new Set(leaves)
    return all.map((t) => (moving.has(t.id) ? { ...t, status: to } : t))
  })
  return { tasks }
}
```

**`parts/move-branch.ts`** 001 の `move-branch` と違い、タスクの一覧を更新せずに、イベントを1件追加する

```ts
import type { Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }
/** leaves は、実際に status が変わった末端のタスク */
type Moved = { type: 'moved'; id: string; to: Status; leaves: string[] }
type Needs = { tasks: Value<Item[]>; append: (event: Moved) => void }

/** 枝を動かす。どの作業が変わるかをここで決め、state は更新せずに、イベントを追加する。 */
export const moveBranch = ({ tasks, append }: Needs) => {
  const move = (id: string, to: Status) => {
    const all = tasks.getState()
    const parents = new Set(all.map((t) => t.parentId))
    const branch = new Set([id])
    // 親は子より前に並んでいる
    for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
    const below = all.filter((t) => branch.has(t.id) && !parents.has(t.id))
    // 上位を「進行中」にしても、済んだ作業は戻さない
    const keepDone = to === 'doing' && below.some((t) => t.status !== 'done')
    const leaves = below.filter((t) => t.status !== to && !(keepDone && t.status === 'done')).map((t) => t.id)
    if (leaves.length > 0) append({ type: 'moved', id, to, leaves })
  }
  return { move }
}
```

### 後から足したパーツ

**`parts/undo-redo.ts`**

```ts
import { derive, type Value } from '../library/value'

type Mark = { type: 'undone' } | { type: 'redone' }
type Needs<E> = { events: Value<(E | Mark)[]>; append: (event: Mark) => void }

const isMark = (event: { type: string }): event is Mark => event.type === 'undone' || event.type === 'redone'

/** 取り消しも、イベントとして追加する。active は、取り消されたイベントを除いた並び。 */
export const undoRedo = <E extends { type: string }>({ events, append }: Needs<E>) => {
  const stacks = derive([events], (all) => {
    const active: E[] = []
    let undone: E[] = []
    for (const event of all) {
      if (!isMark(event)) {
        active.push(event)
        // 取り消した後に新しく動かしたら、前の取り消しは、もうやり直せない
        undone = []
      } else if (event.type === 'undone') undone.push(active.pop()!)
      else active.push(undone.pop()!)
    }
    return { active, undone }
  })
  const canUndo = derive([stacks], ({ active }) => active.length > 0)
  const canRedo = derive([stacks], ({ undone }) => undone.length > 0)
  return {
    active: derive([stacks], ({ active }) => active),
    canUndo,
    canRedo,
    undo: () => canUndo.getState() && append({ type: 'undone' }),
    redo: () => canRedo.getState() && append({ type: 'redone' }),
  }
}
```

`current-tasks` は、取り消しを知りません。`undo-redo` が、取り消したイベントを除いた並び（`active`）を渡すだけです。

**`parts/UndoButtons.tsx`**

```tsx
type Props = { canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void }

export const UndoButtons = ({ canUndo, canRedo, onUndo, onRedo }: Props) => {
  return (
    <div style={{ marginBottom: 8 }}>
      <button disabled={!canUndo} onClick={onUndo}>
        取り消す
      </button>{' '}
      <button disabled={!canRedo} onClick={onRedo}>
        やり直す
      </button>
    </div>
  )
}
```

**`parts/move-lines.ts`**

```ts
import { derive, type Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Event = { at: number } & (
  | { type: 'moved'; id: string; to: Status; leaves: string[] }
  | { type: 'undone' }
  | { type: 'redone' }
)
type Needs = { events: Value<Event[]>; tasks: Value<{ id: string; title: string }[]>; limit: number }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

/** 新しい順に limit 件を、表示する文にする。取り消した操作も、記録には残る。 */
export const moveLines = ({ events, tasks, limit }: Needs) => {
  const lines = derive([events, tasks], (all, now) => {
    const titles = new Map(now.map((t) => [t.id, t.title]))
    const textOf = (event: Event) => {
      if (event.type === 'undone') return '取り消した'
      if (event.type === 'redone') return 'やり直した'
      return `${titles.get(event.id)}を${LABELS[event.to]}へ（作業${event.leaves.length}件）`
    }
    const start = Math.max(all.length - limit, 0)
    return all
      .slice(start)
      .map((event, i) => ({ id: start + i, at: event.at, text: textOf(event) }))
      .reverse()
  })
  return { lines }
}
```

**`parts/MoveLog.tsx`**

```tsx
type Line = { id: number; at: number; text: string }

const TIME = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' })

export const MoveLog = ({ lines }: { lines: Line[] }) => {
  return (
    <ol aria-label="動かした記録" style={{ listStyle: 'none', padding: 0, fontSize: 13 }}>
      {lines.map((line) => (
        <li key={line.id}>
          <time dateTime={new Date(line.at).toISOString()}>{TIME.format(line.at)}</time> <span>{line.text}</span>
        </li>
      ))}
    </ol>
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

001 と同じように、戻り値を次のパーツの引数に渡します。`current-tasks` には取り消した分を除いた `active` を、`move-lines` には全部の `events` を渡しています。

**`assemble.tsx`**

```tsx
import { createEventLog } from './library/event-log'
import { useValue } from './library/value'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { currentTasks } from './parts/current-tasks'
import { moveBranch } from './parts/move-branch'
import { moveLines } from './parts/move-lines'
import { MoveLog } from './parts/MoveLog'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { undoRedo } from './parts/undo-redo'
import { UndoButtons } from './parts/UndoButtons'

type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status }

/** 保存するイベント。過去のイベントも読み続けるので、いちど保存した形は変えられない。 */
type Moved = { type: 'moved'; id: string; to: Status; leaves: string[] }
type TaskEvent = Moved | { type: 'undone' } | { type: 'redone' }

export const assemble = (first: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>, now = Date.now) => {
  // 保存するもの：起きたことの並びと、選んだ枝
  const { events, append } = createEventLog<TaskEvent>({ key: 'events', storage, now })
  const picked = savedValue({ key: 'picked', first: first[0]!.id, storage })

  // イベントから計算するもの
  const { active, canUndo, canRedo, undo, redo } = undoRedo<Moved>({ events, append })
  const { tasks } = currentTasks({ events: active, first })
  const { counts } = countBelow({ items: tasks })
  const { rows } = branchRows({ items: tasks, counts })
  const { columnsOf } = statusColumns({ items: tasks, counts })
  const { lines } = moveLines({ events, tasks, limit: 5 })

  // 操作
  const { move } = moveBranch({ tasks, append })

  const Inside = ({ rootId }: { rootId: string }) => {
    return <Board rootId={rootId} columnsOf={useValue(columnsOf)} onMove={move} />
  }
  const Screen = () => {
    const pickedId = useValue(picked.value)
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <BranchList rows={useValue(rows)} pickedId={pickedId} onPick={picked.set} />
        <div>
          <UndoButtons canUndo={useValue(canUndo)} canRedo={useValue(canRedo)} onUndo={undo} onRedo={redo} />
          <Board rootId={pickedId} columnsOf={useValue(columnsOf)} onMove={move} Inside={Inside} />
          <MoveLog lines={useValue(lines)} />
        </div>
      </div>
    )
  }
  return { Screen }
}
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

検証したのは、イベントだけを保存すると、取り消し・やり直し・記録を、前からあるパーツを直さずに足せるかです。結果は、**足せました。直したのは `assemble.tsx` だけです**。

`node scripts/try-approach.mjs approaches/009-event-sourcing /tmp/try` で、このファイルのコードを取り出し、型の確認・下の11のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **取り消し・やり直しと記録は、`assemble.tsx` の +10 −2 で足せた。** 後から足した4個を除いたものも型の確認を通し、差分を数えた。`current-tasks` に渡す並びを `events` から `active` に変え、イベントの型に2種類を足し、残りは `import` と登録と表示。
- **下の作業が1件ずつ、元の状態に戻る。** 「終わった」が2件、「進行中」と「これから」が1件ずつある枝を、まとめて「これから」へ動かして取り消すと、4件とも元の状態に戻った。
- **リロードしても続けられる。** 保存データはイベントと選んだ枝だけで、開き直した後も、取り消しとやり直しができた。Chromium でも確かめた。
- **パーツは独立している。** 12個のパーツの import は、`library/` の2ファイルだけだった。
- **つなぎ間違いは型エラーになる。** 定義にないイベントの追加、取り消しを追加できない並びに `undo-redo` をつなぐこと、取り消しを除いていない並びを `current-tasks` に渡すことの3つを確かめた。
- **React Compiler が効く。** UI の4つと、`assemble.tsx` の2つのコンポーネントがコンパイルされた。

### イベントが増えたときの速さ

作った例（1,102件、サマリー224行、カード90枚）を Chromium で動かしました。イベントは、10回に1回は上位のタスクを、残りは末端のタスクを動かして作りました。「開く」は、読み込みから最初の表示のレイアウトまでの7回の中央値です。「動かす」と「取り消す」は、クリックからレイアウトまでの20回の中央値で、前の案の表（次の描画まで）とは測り方が違います。

| | 保存データ | 開く | 開く（CPU 4倍スロットリング） | 動かす | 取り消す |
| --- | --- | --- | --- | --- | --- |
| 001（最後のタスクの一覧） | 7万4千文字 | 17ミリ秒 | 70ミリ秒 | 4ミリ秒 | できない |
| 009 イベント0件 | 0 | 20ミリ秒 | 75ミリ秒 | 4ミリ秒 | 3ミリ秒 |
| 009 100件 | 9千文字 | 20ミリ秒 | 88ミリ秒 | 4ミリ秒 | 3ミリ秒 |
| 009 1,000件 | 9万4千文字 | 42ミリ秒 | 175ミリ秒 | 4ミリ秒 | 3〜5ミリ秒 |
| 009 10,000件 | 95万4千文字 | 224ミリ秒 | 916ミリ秒 | 4ミリ秒 | 3〜5ミリ秒 |

- 動かす時間と取り消す時間は、イベントが増えても、ほとんど変わらなかった。取り消す時間の幅は、直前のチェックポイントからの件数による。
- 開く時間は、イベントの件数に比例して延びた。10,000件では 001 の13倍になった。

作りながら分かったこと：

- 選んだ枝もイベントにすると、取り消したときに選択まで戻ってしまう。取り消したいものだけをイベントにした。
- 何も変わらない操作（済んだ作業だけの枝を「終わった」へ動かすなど）までイベントにすると、「取り消す」を押しても何も起きない回ができる。`move-branch` で、変わる作業がなければ追加しないようにした。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import { example } from './example'
import { createEventLog, replay } from './library/event-log'
import { state } from './library/value'
import { currentTasks } from './parts/current-tasks'
import { moveBranch } from './parts/move-branch'
import { undoRedo } from './parts/undo-redo'

afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    keys: () => [...kept.keys()],
  }
}
const open = (storage: Parameters<typeof assemble>[1]) => {
  cleanup()
  const { Screen } = assemble(example, storage, () => 0)
  render(<Screen />)
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const columnsOf = (...titles: string[]) => titles.map(columnOf)
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const isDisabled = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name }).disabled
const log = () =>
  within(screen.getByRole('list', { name: '動かした記録' }))
    .queryAllByRole('listitem')
    .map((li) => li.querySelector('span')?.textContent)

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(12)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|event-log))$/.test(x))).toEqual([])
})

test('上位のカードを動かすと、下の作業が動き、サマリーの件数も変わる', () => {
  open(memory())
  press('古いデータの移行を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
})

test('上位のタスクを取り消すと、下の作業が1件ずつ、動かす前の状態に戻る', () => {
  open(memory())
  fireEvent.click(branch(/^受注の受付/))
  const leaves = ['画面の設計', '必須の項目', '在庫との照合', '与信の照合']
  const before = ['終わった', '終わった', '進行中', 'これから']
  expect(columnsOf(...leaves)).toEqual(before)
  fireEvent.click(branch(/^受注システムの入れ替え/))
  press('受注の受付をこれからへ')
  fireEvent.click(branch(/^受注の受付/))
  expect(columnsOf(...leaves)).toEqual(['これから', 'これから', 'これから', 'これから'])
  press('取り消す')
  expect(columnsOf(...leaves)).toEqual(before)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  press('やり直す')
  expect(columnsOf(...leaves)).toEqual(['これから', 'これから', 'これから', 'これから'])
})

test('取り消した後に新しく動かすと、前の取り消しは、やり直せない', () => {
  open(memory())
  expect([isDisabled('取り消す'), isDisabled('やり直す')]).toEqual([true, true])
  press('利用者への案内を終わったへ')
  press('取り消す')
  expect([isDisabled('取り消す'), isDisabled('やり直す')]).toEqual([true, false])
  press('利用者への案内を進行中へ')
  expect([isDisabled('取り消す'), isDisabled('やり直す')]).toEqual([false, true])
})

test('タスクの一覧は保存せず、リロードしても、同じ状態から取り消しを続けられる', () => {
  const storage = memory()
  open(storage)
  press('古いデータの移行を終わったへ')
  press('利用者への案内を終わったへ')
  press('取り消す')
  fireEvent.click(branch(/^古いデータの移行/))
  expect(storage.keys()).toEqual(['events/0', 'events/1', 'events/2', 'picked'])
  open(storage)
  expect(branch(/^古いデータの移行/).getAttribute('aria-pressed')).toBe('true')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  press('取り消す')
  expect(columnsOf('取引先の移行', '受注の移行')).toEqual(['これから', 'これから'])
  press('やり直す')
  press('やり直す')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 5 / 7')
})

test('動かした記録には、取り消した操作も、新しい順に残る', () => {
  open(memory())
  press('古いデータの移行を終わったへ')
  press('取り消す')
  expect(log()).toEqual(['取り消した', '古いデータの移行を終わったへ（作業2件）'])
})

test('保存に失敗したら、state も変わらない', () => {
  const setItem = () => {
    throw new Error('容量不足')
  }
  const { events, append } = createEventLog({ key: 'events', storage: { getItem: () => null, setItem }, now: () => 0 })
  expect(() => append({ type: 'moved' })).toThrow('容量不足')
  expect(events.getState()).toEqual([])
})

test('操作のパーツは、変わる作業だけをイベントに書き、何も変わらなければ追加しない', () => {
  const append = vi.fn()
  const { move } = moveBranch({ tasks: state(example).value, append })
  move('t2', 'doing')
  move('t3', 'done')
  expect(append).toHaveBeenCalledExactlyOnceWith({ type: 'moved', id: 't2', to: 'doing', leaves: ['t7'] })
})

test('いまのタスクは、イベントの配列を渡すだけで確かめられる', () => {
  const first = [
    { id: 'a', status: 'todo' as const },
    { id: 'b', status: 'todo' as const },
  ]
  const events = state([
    { type: 'moved' as const, leaves: ['a', 'b'], to: 'done' as const },
    { type: 'moved' as const, leaves: ['b'], to: 'doing' as const },
  ])
  const { tasks } = currentTasks<{ id: string; status: 'todo' | 'doing' | 'done' }>({ events: events.value, first })
  expect(tasks.getState().map((t) => t.status)).toEqual(['done', 'doing'])
})

test('追加したときは1件だけ、取り消したときは直前のチェックポイントから計算する', () => {
  const reducer = vi.fn((sum: number, n: number) => sum + n)
  const all = Array.from({ length: 250 }, (_, i) => i)
  const { value, set } = state(all)
  const sum = replay(value, 0, reducer)
  const callsFor = (next: number[]) => {
    reducer.mockClear()
    set(next)
    expect(sum.getState()).toBe(next.reduce((a, b) => a + b, 0))
    return reducer.mock.calls.length
  }
  sum.getState()
  expect(reducer).toHaveBeenCalledTimes(250)
  expect(callsFor([...all, 1000])).toBe(1)
  expect(callsFor(all)).toBe(50)
  expect(callsFor(all.slice(0, 120))).toBe(20)
  expect(callsFor([...all.slice(0, 50), 7])).toBe(51)
})

test('間違いは、型エラーになる', () => {
  type Known = { type: 'moved'; id: string; to: 'todo' | 'doing' | 'done'; leaves: string[] }
  const needs = { key: 'events', storage: memory(), now: () => 0 }
  const onlyMoved = createEventLog<Known>(needs)
  const withMarks = createEventLog<Known | { type: 'undone' } | { type: 'redone' }>(needs)
  const tasks = state(example).value
  void (() => moveBranch({ tasks, append: onlyMoved.append }))
  // @ts-expect-error 定義にないイベントは追加できない
  void (() => onlyMoved.append({ type: 'renamed' }))
  // @ts-expect-error 取り消しのイベントを追加できない並びに、取り消しのパーツはつなげない
  void (() => undoRedo<Known>(onlyMoved))
  // @ts-expect-error 取り消しを除いていない並びからは、いまのタスクを計算できない
  void (() => currentTasks({ events: withMarks.events, first: example }))
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [006 コマンドとイベント](../006-commands-and-events/README.md) | 009 この案 |
| --- | --- | --- | --- |
| 保存するもの | 最後のタスクの一覧 | 最後のタスクの一覧 | イベントの並び |
| イベントの使い道 | なし | パーツへの通知。配信したら消える | state の正本。消えない |
| 動かす前の状態 | 残らない | 残らない | イベントから計算できる |
| 動かした記録 | 残らない | 画面を開いている間だけ | リロードしても残る |
| 開く時間 | タスクの件数で決まる | タスクの件数で決まる | イベントの件数でも延びる |

パーツのつなぎ方は 001 と同じです。違うのは、何を保存するかだけです。

取り消しだけが目的なら、001 のまま、動かす前のタスクの一覧を配列に残すほうが簡単です（作って比べてはいません）。ただし、リロードした後も取り消せるようにするには、一覧も保存することになります。この例の一覧は7万4千文字なので、13回分で、この案の10,000件分を超えます。

だれが・いつ・何を動かしたかをさかのぼる必要があるなら、この案が向いています。いまの状態だけが分かればよいなら、001 のほうが保存データも仕組みも小さくて済みます。

## 弱い点とオーナーの指摘

弱い点：

- **開く時間と保存データが、増え続ける。** イベントを消す仕組みがない。`localStorage` の上限を約500万文字とすると、この例では5万件あまりで保存できなくなる見込み。途中の state を保存し、そこから計算すれば開く時間は抑えられるが、作っていない。
- **いちど保存したイベントの型は、変えられない。** `leaves` の名前を変えると、保存済みのイベントを読めなくなる。古い形を新しい形に直す処理が要る。
- **最初のタスクの一覧を変えると、過去の結果も変わる。** イベントは、`first` からの変化だけを持つ。`first` から消したタスクのイベントは無視される。
- **2つのタブで動かすと、片方の操作が消える。** 同じ番号のキーに上書きする。→ A-012（#257）で試す。
- **取り消せるのは、最後の操作から順番に。** 途中の1回だけを取り消すことはできない。
- **何を取り消すのかが、押す前に分からない。** ボタンは「取り消す」だけで、対象は、下の記録から読み取る。取り消した後の記録も「取り消した」だけで、どの操作のことかは書かない。
- **だれが動かしたかを残していない。** 利用者の情報がないため。後から足しても、過去のイベントには付かない。
- **`undone` は、並びの順番に頼る。** 途中のイベントが1件でも欠けると、別の操作を取り消したことになる。
- 保存に失敗すると、例外になるだけで、画面には何も出ない。state は変わらないので、保存データとは食い違わない。
- 1件動かすと、全件を数え直す。001 と同じ。

オーナーの指摘：まだない。
