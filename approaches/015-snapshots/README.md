# 015 途中の state をスナップショットとして保存し、古いイベントを消す

## 狙い

古いイベントを、そこまでの state（スナップショット）に置きかえて消し、残したイベントだけからいまの state を計算する、スナップショット付きのイベントソーシングのアーキテクチャです。

- **構成**：スナップショットとイベントを保存する event log、どこまで消してよいかを決めるパーツ、イベントから state を計算する reducer のパーツ、イベントを追加する操作のパーツ、Presentational コンポーネント
- **状態の持ち方**：正本は、スナップショット1つと、その後のイベントの並び。タスクの一覧は、その2つから計算する派生状態。選んだ枝は別に保存する
- **データフロー**：開いたときに、古いイベントをスナップショットにまとめて消す。その後は 009 と同じで、UI → コールバック → 操作のパーツがイベントを追加 → reducer がタスクを計算 → 派生状態 → Props → UI の単方向
- **依存の向き**：パーツどうしは import しない。共通ライブラリは、イベントの種類も state の形も知らず、消してよい範囲と計算のしかたを `assemble.tsx` から関数で受け取る。`assemble.tsx` だけが全体を知る
- **トレードオフ**：操作を何万件ためても、開く時間と保存データが増え続けない。一方、消した分は取り消せず、記録にも残らず、reducer を直しても計算し直せない

## 全体の形

```mermaid
flowchart LR
  subgraph open["開いたとき（500件以上たまっていたら）"]
    direction LR
    E1["イベント 0〜9,999"] -->|"undoable-tail が<br/>切る位置を決める"| F["fold<br/>（undo-redo と current-tasks）"]
    F -->|1. 書く| S[("snapshot<br/>count と state")]
    S -->|"2. 古い順に消す"| E2[("残ったイベント<br/>9,900〜9,999")]
  end
  subgraph use["使っている間（009 と同じ）"]
    direction LR
    M["move-branch / undo-redo"] -->|append| L[("event log")]
    L -->|events| T["current-tasks<br/>（reducer）"]
    T -->|tasks| V["count-below など → UI"]
  end
  S -->|"first として渡す"| T
  E2 --> L
```

保存データは、次の形です。

| キー | 中身 |
| --- | --- |
| `events/snapshot` | `count`：まとめたイベントの件数。`state`：はじめの `count` 件を当てはめたタスクの一覧 |
| `events/番号` | 1件のイベント。番号は、消した分も含めた通し番号。009 と同じ |
| `picked` | 選んだ枝 |

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. タスクを変えるときは、イベントを追加する。残っているイベントは書き換えない。
3. **まとめるのは、開いたときだけ。** 使っている間は、イベントを追加するだけで、消さない。
4. **スナップショットを書いてから、消す。** 消すのは、番号の小さい順。
5. **残したイベントだけで続きを計算できるところで切る。** 消したイベントを指す取り消し・やり直しが、残らないようにする。

3 は、画面と保存データを食い違わせないためです。使っている間に保存データからだけ消すと、画面では消したイベントまで取り消せてしまい、`undone` だけが保存されて、開き直したときに対象が見つかりません。画面からも消すなら、`current-tasks` の `first` が途中で変わるので、パーツを直すことになります。

## 共通ライブラリ

2ファイル、合わせて139行です。`value.ts` は 009 と同じで、`event-log.ts` に、まとめる処理を足しました（+52 −10）。

`replay` から下は、009 と同じです。

**`library/event-log.ts`** スナップショットとイベントの読み込み・まとめ・追加と、イベントからの計算

```ts
import { derive, state, type Value } from './value'

/** 保存したイベント。at は、追加した時刻（エポックからのミリ秒）。 */
export type Logged<E> = E & { at: number }

/** はじめの count 件のイベントを当てはめた state。その count 件は、保存データから消してよい。 */
type Snapshot<S> = { count: number; state: S }

type Needs<E, S> = {
  key: string
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  now: () => number
  first: S
  /** 開いたときに、イベントがこの件数以上あれば、古いものをスナップショットにまとめる */
  compactAt: number
  /** 先頭から何件をまとめてよいか。残したイベントだけで、続きを計算できるところで切る */
  cutOf: (events: Logged<E>[]) => number
  /** state にイベントを順に当てはめる */
  fold: (state: S, events: Logged<E>[]) => S
}

/** 追加だけができるイベントの並び。base は、残っている最初のイベントの直前の state。 */
export const createEventLog = <E extends { type: string }, S>(needs: Needs<E, S>) => {
  const { key, storage, now, first, compactAt, cutOf, fold } = needs

  /** スナップショットに入ったイベントを消す。途中で閉じても残りが続き番号になるように、古い順に消す。 */
  const removeBefore = (count: number) => {
    let from = count
    while (storage.getItem(`${key}/${from - 1}`) !== null) from--
    for (let i = from; i < count; i++) storage.removeItem(`${key}/${i}`)
  }
  const load = (): { base: Snapshot<S>; saved: Logged<E>[] } => {
    const text = storage.getItem(`${key}/snapshot`)
    const base: Snapshot<S> = text === null ? { count: 0, state: first } : JSON.parse(text)
    // 前回、消している途中で閉じていたら、残りを消す
    removeBefore(base.count)
    const saved: Logged<E>[] = []
    for (;;) {
      const event = storage.getItem(`${key}/${base.count + saved.length}`)
      if (event === null) return { base, saved }
      saved.push(JSON.parse(event))
    }
  }
  const compact = ({ base, saved }: ReturnType<typeof load>) => {
    const cut = saved.length < compactAt ? 0 : cutOf(saved)
    if (cut === 0) return { base, saved }
    const next = { count: base.count + cut, state: fold(base.state, saved.slice(0, cut)) }
    try {
      storage.setItem(`${key}/snapshot`, JSON.stringify(next))
    } catch {
      // 容量不足。イベントは全部残っているので、まとめずに開く
      return { base, saved }
    }
    // 消すのは、スナップショットを書いた後
    removeBefore(next.count)
    return { base: next, saved: saved.slice(cut) }
  }

  const { base, saved } = compact(load())
  const { value: events, set } = state(saved)
  const append = (event: E) => {
    const all = events.getState()
    const logged = { ...event, at: now() }
    // 保存に失敗したら例外になり、state も変わらない
    storage.setItem(`${key}/${base.count + all.length}`, JSON.stringify(logged))
    set([...all, logged])
  }
  return { base: base.state, events, append }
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

- **`setItem` 1回で、古いスナップショットから新しいものに切り替わる。** 書く前に閉じれば前のまま、書いた後に閉じれば、`count` より前のイベントは読まれない。
- **消し残しは、次に開いたときに消す。** 古い順に消すので、残りは必ず `count` の直前まで続いている。`removeBefore` は、そこから戻って先頭を探す。通常の片付けと、閉じた後の片付けが、同じ関数で済む。
- **前のスナップショットに足していく。** `fold` に渡すのは、前のスナップショットより後のイベントだけ。最初から計算し直すことはない。

**`library/value.ts`** 009 と同じ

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

13個です。足したのは `undoable-tail` だけで、**12個は 009 のコードを1文字も直していません。**

| パーツ | 種類 | 引数（UI は Props） | 戻り値 |
| --- | --- | --- | --- |
| `undoable-tail`（足した） | 純粋関数 | `keep` | `cutOf` |
| `current-tasks` | 派生状態（reducer） | `events` `first` | `tasks` |
| `undo-redo` | 派生状態とアクション | `events` `append` | `active` `canUndo` `canRedo` `undo` `redo` |
| `move-branch` | アクション | `tasks` `append` | `move` |
| `move-lines` | 派生状態 | `events` `tasks` `limit` | `lines` |
| `saved-value` | 状態 | `key` `first` `storage` | `value` `set` |
| `count-below` | 派生状態 | `items` | `counts` |
| `branch-rows` | 派生状態 | `items` `counts` | `rows` |
| `status-columns` | 派生状態 | `items` `counts` | `columnsOf` |
| `BranchList` | UI | `rows` `pickedId` `onPick` | |
| `Board` | UI | `rootId` `columnsOf` `onMove` `Inside` | |
| `UndoButtons` | UI | `canUndo` `canRedo` `onUndo` `onRedo` | |
| `MoveLog` | UI | `lines` | |

### 足したパーツ

**`parts/undoable-tail.ts`**

```ts
type Event = { type: 'moved' | 'undone' | 'redone' }

/** 新しいほうから keep 回の移動を取り消せるように残し、それより前を消してよいとする。 */
export const undoableTail = ({ keep }: { keep: number }) => {
  const cutOf = (events: Event[]) => {
    // events[i] から後だけを残すとして、取り消せる移動の数と、i より前に必要な移動・取り消しの数
    let undoable = 0
    let movesBefore = 0
    let undosBefore = 0
    for (let i = events.length - 1; i >= 0; i--) {
      const { type } = events[i]!
      if (type === 'undone') {
        undoable--
        movesBefore++
        undosBefore = Math.max(undosBefore - 1, 0)
      } else {
        undoable++
        movesBefore = Math.max(movesBefore - 1, 0)
        if (type === 'redone') undosBefore++
      }
      if (undoable >= keep && movesBefore === 0 && undosBefore === 0) return i
    }
    return 0
  }
  return { cutOf }
}
```

新しいほうから1件ずつさかのぼり、`keep` 回取り消せて、しかも前のイベントを必要としない、最初の位置を返します。たとえば「動かす・動かす・動かす・取り消す・取り消す・やり直す・やり直す」では、2件目の移動も取り消しとやり直しの対象なので、`keep` が1でも2件目から残します。

`undo-redo` を import せずに、「`undone` は最後の移動を指す」という同じ決まりを別に書いています。

### 009 と同じパーツ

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

**`parts/move-branch.ts`**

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

## 組み立て

009 からの変更は、+26 −6 です。スナップショットの state も、画面と同じ `undo-redo` と `current-tasks` で計算するので（`fold`）、計算のしかたを2か所に書かずに済みます。`current-tasks` の `first` には、最初のタスクの代わりに `base` を渡します。

**`assemble.tsx`**

```tsx
import { createEventLog } from './library/event-log'
import { state, useValue } from './library/value'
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
import { undoableTail } from './parts/undoable-tail'
import { undoRedo } from './parts/undo-redo'
import { UndoButtons } from './parts/UndoButtons'

type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status }

/** 保存するイベント。過去のイベントも読み続けるので、いちど保存した形は変えられない。 */
type Moved = { type: 'moved'; id: string; to: Status; leaves: string[] }
type TaskEvent = Moved | { type: 'undone' } | { type: 'redone' }

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
/** compactAt 件以上たまっていたら、開いたときに、移動を keep 回取り消せる分だけを残してまとめる */
const LIMITS = { compactAt: 500, keep: 100 }

/** スナップショットに入れるタスク。画面と同じパーツで計算する。 */
const fold = (base: Task[], events: TaskEvent[]) => {
  const { active } = undoRedo<Moved>({ events: state(events).value, append: () => {} })
  return currentTasks({ events: active, first: base }).tasks.getState()
}

export const assemble = (first: Task[], storage: Store, now = Date.now, { compactAt, keep } = LIMITS) => {
  // 保存するもの：スナップショットと、その後に起きたことの並びと、選んだ枝
  const { cutOf } = undoableTail({ keep })
  const { base, events, append } = createEventLog<TaskEvent, Task[]>({
    key: 'events',
    storage,
    now,
    first,
    compactAt,
    cutOf,
    fold,
  })
  const picked = savedValue({ key: 'picked', first: first[0]!.id, storage })

  // スナップショットとイベントから計算するもの
  const { active, canUndo, canRedo, undo, redo } = undoRedo<Moved>({ events, append })
  const { tasks } = currentTasks({ events: active, first: base })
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

検証したのは、古いイベントを消す処理を、パーツを直さずに足せて、途中で閉じてもデータが壊れないかです。結果は、**どちらもできました。開く時間は、10,000件のイベントで210ミリ秒だったものが、一度まとめると17ミリ秒になりました**。

`node scripts/try-approach.mjs approaches/015-snapshots /tmp/try` で、このファイルのコードを取り出し、型の確認・下の12のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **不規則に操作しても、イベントを消さない場合と同じ画面になる。** 動かす・取り消す・やり直す・開き直すを混ぜて、500通りを比べた（下のテストは、そのうちの25通り）。サマリーの件数・カードの列・「やり直す」を押せるかが、すべて同じだった。
- **途中のどこで閉じても、同じ状態で開ける。** スナップショットの書き込みと8件の削除の、どの時点で書き込みが止まっても、次に開いた画面は同じで、消し残しも片付いた。片付けの途中でもう一度止めても同じだった。
- **Chromium のプロセスを強制終了しても、壊れなかった。** 3,000件をまとめて開いた直後から7秒後まで、15通りの時点で終了させた。4秒後までの13回は、まとめる前のまま、5.5秒後と7秒後は、まとめ終わった形で残っていた。どれも開き直すと同じ件数だった。途中まで消えた形は、一度も出なかった。
- **容量不足でスナップショットを書けないときは、イベントが全部残る。** 本物の `localStorage` をいっぱいにして確かめた。例外は出ず、空きを作って開き直すと、まとまった。
- **009 の保存データを、そのまま開ける。** スナップショットがなければ、番号0から読む。
- **reducer を直すと、消した分は前の結果、残した分は新しい結果になる。** 1件を1と数えていた reducer を、10と数えるように直した。5件のうち3件をまとめてあると、合計は23になった。消していなければ50になる。
- **つなぎ間違いは型エラーになる。** `undoable-tail` の知らない種類のイベントがある並びには、つなげない。009 の3つも確かめた。

### 開く時間と保存データ

作った例（1,102件、サマリー224行、カード65枚）を Chromium で動かしました。イベントは、10回に1回は上位のタスクを、残りは末端のタスクを動かして作りました。「開く」は、保存データを読み始めてから最初の表示のレイアウトまでの、7回の中央値です（50,000件をまとめる回だけは3回）。例のデータと、開く時間の測り始めが 009 の表と違うので、001 と 009 も測り直しました。

| | 保存データ | 開く | 開く（CPU 4倍スロットリング） |
| --- | --- | --- | --- |
| 001（最後のタスクの一覧） | 7万5千文字 | 16ミリ秒 | 76ミリ秒 |
| 009 499件 | 4万6千文字 | 28ミリ秒 | 122ミリ秒 |
| 009 10,000件 | 92万7千文字 | 210ミリ秒 | 919ミリ秒 |
| 009 50,000件 | 467万3千文字 | 838ミリ秒 | 3,507ミリ秒 |
| **015 まとめた後（残り100件）** | 8万4千文字 | 17ミリ秒 | 85ミリ秒 |
| 015 499件（まとめる直前） | 4万6千文字 | 27ミリ秒 | 128ミリ秒 |
| 015 500件をまとめる回 | 4万6千 → 8万4千文字 | 28ミリ秒 | 129ミリ秒 |
| 015 10,000件をまとめる回 | 92万7千 → 8万4千文字 | 254ミリ秒 | 1,144ミリ秒 |
| 015 50,000件をまとめる回 | 467万3千 → 8万4千文字 | 1,064ミリ秒 | 4,940ミリ秒 |

- **まとめた後は、それまでの件数によらず同じ。** 500件・10,000件・50,000件のどれも、17ミリ秒ほどで開いた。
- **こまめにまとめれば、まとめる回も遅くない。** 500件では1ミリ秒ほどの差だった。遅くなるのは、開いたまま何万件も動かした後か、009 の古いデータを初めて開くときだけ。
- 動かす時間は、どれも3〜4ミリ秒で変わらなかった。
- スナップショットは、タスクの件数で決まる大きさ（この例では約7万5千文字）。イベントが少ないうちは、まとめるほうが保存データは増える。

### 残る範囲

取り消せる回数は、開き直した時点で、まとめた直後なら100回です。まとめる直前なら、取り消し・やり直しをしていなければ499回です。画面の記録（`MoveLog`）も、残ったイベントの範囲までしかさかのぼれません。

### 何人かで使うとき

作っていません。012 とこの案を作って分かった条件だけを書きます。

- 全員が受け取ったイベントしか消せない。012 は、イベントを論理時計の順に並べ直す。消した範囲より前に入るイベントが後から届くと、正しい位置に当てはめられない。
- 012 の `seen` は、だれが何番まで受け取ったかを表すので、全員の最小の番号までを消してよい範囲の候補にできる見込み。ただし、長く開いていない人が1人いるだけで、そこから先を消せない。
- `keep` に当たるのは、競合を選び直せる範囲。消したイベントの競合は、もう見つけられない。

作りながら分かったこと：

- はじめは、イベントを追加するたびに件数を見て、使っている間に消すつもりだった。画面では消した分まで取り消せてしまい、保存データと食い違うと気づき、開いたときだけにした。その結果、009 のパーツを直さずに済んだ。
- 「新しいほうから100件を残す」では足りない。その中の `undone` が、消した移動を指すことがある。
- `move-branch` が、頼まれたことではなく結果（`leaves`）をイベントに書いているので、「上位を動かしたとき、どの作業を変えるか」の決まりを直しても、スナップショットには影響しない。計算し直せなくて困るのは、`current-tasks` の誤りを直すときだけ。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import { example } from './example'
import { createEventLog } from './library/event-log'
import { state } from './library/value'
import { currentTasks } from './parts/current-tasks'
import { moveBranch } from './parts/move-branch'
import { undoableTail } from './parts/undoable-tail'
import { undoRedo } from './parts/undo-redo'

afterEach(cleanup)

type Kept = Map<string, string>
/** writes 回だけ書き込み・削除ができ、その後はタブが閉じたように何も残さない保存先 */
const memory = (kept: Kept = new Map(), writes = Infinity) => {
  const alive = () => writes-- > 0
  return {
    kept,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void (alive() && kept.set(k, v)),
    removeItem: (k: string) => void (alive() && kept.delete(k)),
    keys: () => [...kept.keys()],
  }
}
const NEVER = { compactAt: Infinity, keep: 1 }
const open = (storage: Parameters<typeof assemble>[1], limits = NEVER) => {
  cleanup()
  const { Screen } = assemble(example, storage, () => 0, limits)
  render(<Screen />)
}
/** 記録を除いた画面の内容。サマリーの件数と、全部のカードがどの列にあるかが分かる。 */
const board = () => `${screen.getByRole('navigation').textContent}${screen.getByRole('list').previousSibling?.textContent}`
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
  expect(Object.keys(files)).toHaveLength(13)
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

test('操作のパーツは、変わる作業だけをイベントに書き、何も変わらなければ追加しない', () => {
  const append = vi.fn()
  const { move } = moveBranch({ tasks: state(example).value, append })
  move('t2', 'doing')
  move('t3', 'done')
  expect(append).toHaveBeenCalledExactlyOnceWith({ type: 'moved', id: 't2', to: 'doing', leaves: ['t7'] })
})

/** 「利用者への案内」と「古いデータの移行」を交互に、times 回動かす */
const moveMany = (times: number) => {
  for (let i = 0; i < times; i++) {
    const title = i % 2 ? '利用者への案内' : '古いデータの移行'
    press(`${title}を${columnOf(title) === '終わった' ? 'これから' : '終わった'}へ`)
  }
}
const undoAll = () => {
  let times = 0
  for (; !isDisabled('取り消す'); times++) press('取り消す')
  return times
}

test('開いたときに古いイベントをまとめて消しても、画面は変わらず、決めた回数は取り消せる', () => {
  const storage = memory()
  open(storage)
  moveMany(30)
  press('取り消す')
  const before = board()
  open(storage, { compactAt: 31, keep: 5 })
  expect(board()).toBe(before)
  // 移動30件のうち24件をまとめ、残りの6件と、取り消し1件が残る
  expect(storage.keys()).toEqual([24, 25, 26, 27, 28, 29, 30].map((i) => `events/${i}`).concat('events/snapshot'))
  expect(log()).toHaveLength(5)
  press('やり直す')
  expect(undoAll()).toBe(6)
  // まとめた後に動かした分も、続きの番号で保存する
  press('利用者への案内を進行中へ')
  const after = board()
  open(storage, { compactAt: 31, keep: 5 })
  expect(board()).toBe(after)
})

test('compactAt 件より少なければ、開いても何も書き込まない', () => {
  const storage = memory()
  open(storage)
  moveMany(9)
  open(memory(storage.kept, 0), { compactAt: 10, keep: 5 })
  expect(storage.kept.size).toBe(9)
  open(storage, { compactAt: 9, keep: 5 })
  expect(storage.kept.size).toBe(6)
})

test('まとめている途中のどこで閉じても、開き直すと同じ状態になり、消し残しも片付く', () => {
  const made = memory()
  open(made)
  moveMany(12)
  const before = board()
  const limits = { compactAt: 10, keep: 4 }
  // 書き込みは、スナップショット1回と、イベント8件の削除
  for (let writes = 0; writes <= 9; writes++) {
    for (let again = 0; again <= 9; again++) {
      const kept = new Map(made.kept)
      open(memory(kept, writes), limits)
      // 開き直した後の片付けの途中で、もう一度閉じる
      open(memory(kept, again), limits)
      open(memory(kept), limits)
      expect(board()).toBe(before)
      expect([...kept.keys()].sort()).toEqual(['events/10', 'events/11', 'events/8', 'events/9', 'events/snapshot'])
    }
  }
})

test('容量不足でスナップショットを書けなければ、イベントを消さずに開く', () => {
  const storage = memory()
  open(storage)
  moveMany(12)
  const before = board()
  const setItem = () => {
    throw new Error('容量不足')
  }
  open({ ...storage, setItem }, { compactAt: 10, keep: 4 })
  expect(board()).toBe(before)
  expect(storage.kept.size).toBe(12)
})

test('不規則に動かし、取り消し、開き直しても、イベントを消さない場合と同じ画面になる', () => {
  const buttons = () => [...document.querySelectorAll('button')]
  let compacted = 0
  const find = (name: string) => buttons().findIndex((b) => b.textContent === name)
  for (let seed = 1; seed <= 25; seed++) {
    let x = seed
    const random = (n: number) => (x = (x * 48271) % 2147483647) % n
    const [all, short] = [memory(), memory()]
    for (let round = 0; round < 8; round++) {
      // 消すほうで操作し、押したボタンを、消さないほうでも同じ順に押す
      open(short, { compactAt: 12, keep: 3 })
      const pressed = Array.from({ length: 1 + random(8) }, () => {
        const wanted = find(['取り消す', '取り消す', 'やり直す'][random(6)] ?? '')
        const any = random(buttons().length)
        // 消した分は取り消せないので、押せないボタンに当たったら、代わりに先頭の枝を選ぶ
        const index = [wanted, any].find((i) => buttons()[i]?.disabled === false) ?? 0
        fireEvent.click(buttons()[index]!)
        return index
      })
      const after = [board(), buttons()[find('やり直す')]!.disabled]
      open(all)
      for (const index of pressed) fireEvent.click(buttons()[index]!)
      expect([board(), buttons()[find('やり直す')]!.disabled]).toEqual(after)
    }
    if (short.kept.size < all.kept.size) compacted++
  }
  // ほとんどの回で、途中のイベントが消えている
  expect(compacted).toBeGreaterThan(20)
})

test('残す範囲は、取り消し・やり直しが、消したイベントを必要としないところで切る', () => {
  const cut = (marks: string, keep = 1) =>
    undoableTail({ keep }).cutOf([...marks].map((m) => ({ type: m === 'm' ? 'moved' : m === 'u' ? 'undone' : 'redone' })))
  expect(cut('mmmm')).toBe(3)
  expect(cut('mmmm', 5)).toBe(0)
  // 最後の移動は残っても、その前の移動まで取り消してやり直しているので、そこから残す
  expect(cut('mmmuurr')).toBe(1)
  // 取り消した移動も、やり直せるように残す
  expect(cut('mmmuu')).toBe(0)
  expect(cut('mmmuum')).toBe(5)
})

test('reducer を直しても、まとめたイベントの結果は前のまま残り、残したイベントだけが計算し直される', () => {
  const run = (storage: ReturnType<typeof memory>, step: number, compactAt = 4) =>
    createEventLog({
      key: 'n',
      storage,
      now: () => 0,
      first: 0,
      compactAt,
      cutOf: (events) => events.length - 2,
      fold: (sum: number, events) => sum + events.length * step,
    })
  const total = (made: ReturnType<typeof run>, step: number) => made.base + made.events.getState().length * step
  const [all, short] = [memory(), memory()]
  for (const [storage, at] of [[all, Infinity], [short, 4]] as const) {
    const { append } = run(storage, 1, at)
    for (let i = 0; i < 5; i++) append({ type: 'moved' })
    // ここで開き直すと、short だけ、はじめの3件がまとまる
    expect(total(run(storage, 1, at), 1)).toBe(5)
  }
  // 1件を10と数えるように直す
  expect(total(run(all, 10, Infinity), 10)).toBe(50)
  expect(total(run(short, 10), 10)).toBe(23)
})

test('間違いは、型エラーになる', () => {
  type Known = { type: 'moved'; id: string; to: 'todo' | 'doing' | 'done'; leaves: string[] }
  type Marked = Known | { type: 'undone' } | { type: 'redone' }
  const needs = { key: 'events', storage: memory(), now: () => 0, first: example, compactAt: 9, fold: () => example }
  const { cutOf } = undoableTail({ keep: 1 })
  const onlyMoved = createEventLog<Known, typeof example>({ ...needs, cutOf })
  const withMarks = createEventLog<Marked, typeof example>({ ...needs, cutOf })
  const tasks = state(example).value
  void (() => moveBranch({ tasks, append: onlyMoved.append }))
  // @ts-expect-error 定義にないイベントは追加できない
  void (() => onlyMoved.append({ type: 'renamed' }))
  // @ts-expect-error 取り消しのイベントを追加できない並びに、取り消しのパーツはつなげない
  void (() => undoRedo<Known>(onlyMoved))
  // @ts-expect-error 知らない種類のイベントがある並びでは、どこまで消してよいかを決められない
  void (() => createEventLog<Known | { type: 'renamed' }, typeof example>({ ...needs, cutOf }))
  // @ts-expect-error 取り消しを除いていない並びからは、いまのタスクを計算できない
  void (() => currentTasks({ events: withMarks.events, first: example }))
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [009 イベントソーシング](../009-event-sourcing/README.md) | 015 この案 |
| --- | --- | --- | --- |
| 正本 | タスクの一覧 | 全部のイベント | スナップショットと、その後のイベント |
| 保存データの大きさ | タスクの件数で決まる | イベントの件数に比例する | タスクの件数と、残すイベントの件数で決まる |
| 取り消せる範囲 | できない | 最初の操作まで | 新しい100回以上 |
| 動かした記録 | 残らない | 全部残る | 残したイベントの分だけ |
| reducer の誤りを直す | 保存した一覧は直らない | 過去の結果も直る | 残したイベントの結果だけが直る |

パーツのつなぎ方は 001・009 と同じです。違うのは、古いイベントを消すかどうかだけです。

取り消しと最近の記録が目的なら、この案が向いています。だれが・いつ・何を動かしたかを、プロジェクトの最初からさかのぼる必要があるなら、消してはいけません。その場合は、スナップショットだけを保存し、イベントは消さずに別の場所へ移す形が考えられます（作っていません）。

## 弱い点とオーナーの指摘

弱い点：

- **消した記録は戻らない。** まとめる前に確かめる画面も、書き出す機能もない。まとめたことも画面に出ない。
- **reducer の誤りを後から直せるのは、残したイベントの分だけ。** どこまでが前の結果かは、いつ開き直したかで変わる。消した分の誤りは、正しい状態へ動かし直すしかない。
- **まとめた後は、最初のタスクの一覧（`first`）を直しても反映されない。** タスクの名前もスナップショットに入るため。
- **スナップショットの形を変える手段がない。** タスクに項目を足すと、古いスナップショットのタスクにはそれがない。版を付けて変換する処理が要る。→ A-017（#267）で試す。
- **スナップショットが壊れると、復元できない。** 元のイベントは消えている。009 なら、壊れるのは1件のイベントで済む。
- **開いたまま使い続けると、まとまらない。** 閉じずに使うと、009 と同じように増える。
- **空きがなくなってからでは、まとめられない。** 先にスナップショットを書くので、その分の空き（この例では約7万5千文字）が要る。書けなかったことは、画面に出ない。
- **取り消しとやり直しを繰り返すだけだと、減らない。** 移動の数が増えないので、`keep` 回分を残すには、繰り返しの前まで残すことになる。
- **2つのタブで使うと、操作が消える。** 開いたままのタブが、ほかのタブがまとめた範囲の番号に書き込むと、開き直したときにその操作はなく、使われないキーが1件残った（Chromium で確かめた）。→ A-018（#269）で試す。
- `undoable-tail` と `undo-redo` は、`undone` の意味の決まりを別々に持つ。片方だけを直すと、型エラーにならずに食い違う。不規則に操作するテストで見つけるしかない。
- 1件動かすと、全件を数え直す。001 と同じ。

オーナーの指摘：まだない。
