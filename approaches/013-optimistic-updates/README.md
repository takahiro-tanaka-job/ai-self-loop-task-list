# 013 更新を先に画面へ反映し、保存に失敗したらその更新だけを取り消す

## 狙い

更新を画面へすぐ反映し、保存先への送信は後から1件ずつ行う、楽観的更新（optimistic update）と送信待ちキュー（outbox）のアーキテクチャです。

- **構成**：送信待ちの更新を管理する store、更新を当てはめる純粋関数（reducer）、保存先へ送る関数、保存の状態を表示するパーツ、Presentational コンポーネント
- **状態の持ち方**：正本は保存先のタスク。手元には、最後に受け取ったタスク（`confirmed`）と、送信待ちの更新（`pending`）を持つ。画面に出すタスクは、`confirmed` に `pending` を順に当てはめた派生状態
- **データフロー**：UI → コールバック → `pending` に追加 → 派生状態 → Props → UI。並行して、古い順に送信 → 返事で `confirmed` を置き換え、その更新を `pending` から除く
- **依存の向き**：パーツどうしは import しない。更新するパーツは、送信も失敗も知らない純粋関数。通信を知るのは、`assemble.tsx` に渡す `send` だけ
- **トレードオフ**：保存を待たずに操作でき、断られた更新だけを取り消せる。一方、いちど見せた結果が後から戻ることがあり、保存先にも同じ reducer と、二重の反映を防ぐ仕組みが要る

## 全体の形

```mermaid
flowchart LR
  V["Board"] -->|"onMove（mutate）"| P[("pending<br/>sessionStorage")]
  P -->|古い順に1件ずつ| S["send"] <--> R[("保存先<br/>（偽のサーバー）")]
  S -->|"返事の state"| C[("confirmed")]
  S -->|断られた理由| J["rejected"]
  C --> M["moveBranch を順に当てはめる"]
  P --> M
  M -->|current| D["count-below / branch-rows<br/>status-columns"]
  D --> K["mark-unsaved"] -->|Props| V
  P --> K
  J --> L["save-lines"] -->|Props| N["SaveStatus"]
```

送った結果は3通りあり、扱いを分けます。

| 結果 | `send` の返し方 | `pending` | 画面 |
| --- | --- | --- | --- |
| 保存できた | `{ state }` | 除く | 変わらない（ほかの人の更新があれば、ここで届く） |
| 断られた | `{ state, reason }` | 除く | その更新だけが取り消され、理由が出る |
| 分からない（通信の失敗） | 例外 | 残す | 変わらない。再試行できる |

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. 更新には、結果ではなく、頼まれたこと（`id` と `to`）を書く。どの作業が変わるかは、当てはめるたびに決まる。009 とは逆。
3. 取り消すときに、逆の更新を作らない。`pending` から除いて、`confirmed` から計算し直す。
4. 通信に失敗しただけでは取り消さない。保存できていて、返事だけが届かなかったかもしれないため。
5. 更新には `id` を付け、保存先は、反映済みの `id` をもう一度受け取っても反映しない。

## 共通ライブラリ

2ファイル、合わせて134行です。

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

**`library/optimistic.ts`** 送信待ちの更新と、画面に出す state

```ts
import { derive, state, type Value } from './value'

/** まだ保存できたと分かっていない更新。id は、送り直しても二重に反映しないための印（idempotency key）。 */
export type Pending<M> = { id: string; mutation: M }

/** 保存先の返事。reason があれば、その更新は断られた。どちらの場合も、保存先の最新の state を返す。 */
export type Reply<S> = { state: S; reason?: string | undefined }

/** 更新を1件送る。例外は「保存できたかどうか分からない」ことを表す（通信の失敗など）。 */
export type Send<S, M> = (pending: Pending<M>) => Promise<Reply<S>>

type Phase = 'idle' | 'sending' | 'failed'
type Sync<S, M> = { confirmed: S; pending: Pending<M>[]; rejected: (Pending<M> & { reason: string })[]; phase: Phase }

type Needs<S, M> = {
  first: S
  /** state に更新を当てはめる純粋関数。何も変わらなければ、同じ state を返す。 */
  reducer: (state: S, mutation: M) => S
  send: Send<S, M>
  key: string
  storage: Pick<Storage, 'getItem' | 'setItem'>
  newId: () => string
}

export const createOptimistic = <S, M>({ first, reducer, send, key, storage, newId }: Needs<S, M>) => {
  const saved = storage.getItem(key)
  const { value: sync, set } = state<Sync<S, M>>({
    confirmed: first,
    pending: saved === null ? [] : JSON.parse(saved),
    rejected: [],
    phase: 'idle',
  })
  const patch = (next: Partial<Sync<S, M>>) => {
    if (next.pending) storage.setItem(key, JSON.stringify(next.pending))
    set({ ...sync.getState(), ...next })
  }

  const confirmed = derive([sync], (s) => s.confirmed)
  const pending = derive([sync], (s) => s.pending)
  // 画面に出す state。断られた更新を pending から除くだけで、残りの更新が計算し直される
  const current: Value<S> = derive([confirmed, pending], (base, rest) =>
    rest.reduce((now, { mutation }) => reducer(now, mutation), base),
  )

  /** 古い順に1件ずつ送る。 */
  const flush = async () => {
    if (sync.getState().phase === 'sending') return
    for (;;) {
      const head = sync.getState().pending[0]
      if (!head) return patch({ phase: 'idle' })
      patch({ phase: 'sending' })
      let reply: Reply<S>
      try {
        reply = await send(head)
      } catch {
        // 保存できたかもしれないので、取り消さずに残す
        return patch({ phase: 'failed' })
      }
      const { pending: now, rejected } = sync.getState()
      const { state: confirmed, reason } = reply
      patch({
        confirmed,
        pending: now.slice(1),
        rejected: reason === undefined ? rejected : [...rejected, { ...head, reason }],
      })
    }
  }

  const mutate = (mutation: M) => {
    const now = current.getState()
    if (Object.is(reducer(now, mutation), now)) return
    patch({ pending: [...pending.getState(), { id: newId(), mutation }] })
    void flush()
  }

  // リロードする前に送れなかった更新があれば、続きから送る
  void flush()

  return {
    current,
    pending,
    rejected: derive([sync], (s) => s.rejected),
    phase: derive([sync], (s) => s.phase),
    mutate,
    retry: () => void flush(),
    dismiss: (id: string) => patch({ rejected: sync.getState().rejected.filter((r) => r.id !== id) }),
  }
}
```

- **断られた更新だけを取り消す処理は、`pending` から除く1行だけ。** `current` は派生状態なので、残りの更新は自動で計算し直される。
- **1件ずつ、古い順に送る。** 後の更新は、前の更新が反映された state を前提にしているため。1件が失敗すると、残りは送らずに待つ。次に操作したときか、再試行を押したときに、続きから送る。
- **返事には、更新が断られたときも、保存先の最新の state を入れる。** 断られるのは、手元の `confirmed` が古いときが多いため。

## パーツ群

10個です。はじめの7個で 001 と同じ画面を作り、`mark-unsaved` から下の3個を後から足しました。**6個は 001 のコードを1文字も直していません。**

| パーツ | 種類 | 引数（UI は Props） | 戻り値 |
| --- | --- | --- | --- |
| `move-branch` | 純粋関数（reducer） | タスクの一覧と `{ id, to }` | 新しい一覧 |
| `saved-value` | 状態（001 と同じ） | `key` `first` `storage` | `value` `set` |
| `count-below` | 派生状態（001 と同じ） | `items` | `counts` |
| `branch-rows` | 派生状態（001 と同じ） | `items` `counts` | `rows` |
| `status-columns` | 派生状態（001 と同じ） | `items` `counts` | `columnsOf` |
| `BranchList` | UI（001 と同じ） | `rows` `pickedId` `onPick` | |
| `Board` | UI（001 と同じ） | `rootId` `columnsOf` `onMove` `Inside` | |
| `mark-unsaved`（後から足した） | 派生状態 | `columnsOf` `pending` | `columnsOf` |
| `save-lines`（後から足した） | 派生状態 | `tasks` `rejected` | `lines` |
| `SaveStatus`（後から足した） | UI | `phase` `count` `rejected` `onRetry` `onDismiss` | |

### 更新するパーツ

**`parts/move-branch.ts`** 001 の `move-branch` から、読み取りと保存を除いた。画面と保存先の両方が使う

```ts
type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }

/** 枝を動かす純粋関数。頼まれたことだけを受け取り、どの作業が変わるかは、渡された state から毎回決める。 */
export const moveBranch = <T extends Item>(all: T[], { id, to }: { id: string; to: Status }): T[] => {
  const parents = new Set(all.map((t) => t.parentId))
  const branch = new Set([id])
  // 親は子より前に並んでいる
  for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
  const leaves = all.filter((t) => branch.has(t.id) && !parents.has(t.id))
  // 上位を「進行中」にしても、済んだ作業は戻さない
  const keepDone = to === 'doing' && leaves.some((t) => t.status !== 'done')
  const moving = new Set(leaves.filter((t) => t.status !== to && !(keepDone && t.status === 'done')))
  return moving.size === 0 ? all : all.map((t) => (moving.has(t) ? { ...t, status: to } : t))
}
```

### 後から足したパーツ

**`parts/mark-unsaved.ts`**

```ts
import { derive, type Value } from '../library/value'

type Card = { id: string; note: string }
type Needs<Column extends { cards: Card[] }> = {
  columnsOf: Value<(rootId: string) => Column[]>
  pending: Value<{ mutation: { id: string } }[]>
}

/** まだ保存できていないカードの note に、印を付ける。 */
export const markUnsaved = <Column extends { cards: Card[] }>({ columnsOf, pending }: Needs<Column>) => {
  const marked = derive([columnsOf, pending], (of, all) => {
    const unsaved = new Set(all.map((p) => p.mutation.id))
    return (rootId: string) =>
      of(rootId).map((column) => ({
        ...column,
        cards: column.cards.map((c) => (unsaved.has(c.id) ? { ...c, note: `${c.note}（未保存）` } : c)),
      }))
  })
  return { columnsOf: marked }
}
```

`status-columns` と同じ形の `columnsOf` を返すので、`Board` はどちらを渡されたかを知りません。

**`parts/save-lines.ts`**

```ts
import { derive, type Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Move = { id: string; to: Status }
type Needs = {
  tasks: Value<{ id: string; title: string }[]>
  rejected: Value<{ id: string; mutation: Move; reason: string }[]>
}

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

/** 断られた更新を、表示する文にする。 */
export const saveLines = ({ tasks, rejected }: Needs) => {
  const lines = derive([rejected, tasks], (all, now) =>
    all.map(({ id, mutation, reason }) => {
      const title = now.find((t) => t.id === mutation.id)?.title
      return { id, text: `${title}を${LABELS[mutation.to]}へ動かせなかった：${reason}` }
    }),
  )
  return { lines }
}
```

**`parts/SaveStatus.tsx`**

```tsx
type Props = {
  phase: 'idle' | 'sending' | 'failed'
  /** まだ保存できていない更新の件数 */
  count: number
  rejected: { id: string; text: string }[]
  onRetry: () => void
  onDismiss: (id: string) => void
}

export const SaveStatus = ({ phase, count, rejected, onRetry, onDismiss }: Props) => {
  return (
    <div style={{ marginBottom: 8 }}>
      <span role="status">
        {phase === 'idle' && 'すべて保存した'}
        {phase === 'sending' && `保存中 ${count}件`}
        {phase === 'failed' && `通信に失敗した。未保存 ${count}件`}
      </span>{' '}
      {phase === 'failed' && <button onClick={onRetry}>再試行</button>}
      <ul role="alert" style={{ margin: 0, paddingLeft: 20, color: '#a11' }}>
        {rejected.map(({ id, text }) => (
          <li key={id}>
            {text} <button onClick={() => onDismiss(id)}>閉じる</button>
          </li>
        ))}
      </ul>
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

`current` を、001 の `tasks` と同じように派生状態のパーツへ渡します。保存先は `send` として外から受け取るので、本物のサーバーに替えるときに直すのは `main.tsx` だけになる見込みです。

**`assemble.tsx`**

```tsx
import { createOptimistic, type Send } from './library/optimistic'
import { useValue } from './library/value'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { markUnsaved } from './parts/mark-unsaved'
import { moveBranch } from './parts/move-branch'
import { saveLines } from './parts/save-lines'
import { SaveStatus } from './parts/SaveStatus'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'

type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status }
/** 保存先に送る更新。動かした結果ではなく、頼まれたことを書く。 */
export type Move = { id: string; to: Status }

type KeyValue = Pick<Storage, 'getItem' | 'setItem'>
type Needs = {
  /** 保存先から読み込んだタスク */
  first: Task[]
  send: Send<Task[], Move>
  /** 選んだ枝を残すところ */
  local: KeyValue
  /** 送っていない更新を残すところ。タブごとに分かれている必要がある */
  session: KeyValue
  newId?: () => string
}

export const assemble = ({ first, send, local, session, newId = () => crypto.randomUUID() }: Needs) => {
  const picked = savedValue({ key: 'picked', first: first[0]!.id, storage: local })
  const { current, pending, rejected, phase, mutate, retry, dismiss } = createOptimistic<Task[], Move>({
    first,
    reducer: moveBranch,
    send,
    key: 'outbox',
    storage: session,
    newId,
  })

  const { counts } = countBelow({ items: current })
  const { rows } = branchRows({ items: current, counts })
  const { columnsOf } = markUnsaved({ ...statusColumns({ items: current, counts }), pending })
  const { lines } = saveLines({ tasks: current, rejected })

  const move = (id: string, to: Status) => mutate({ id, to })

  const Inside = ({ rootId }: { rootId: string }) => {
    return <Board rootId={rootId} columnsOf={useValue(columnsOf)} onMove={move} />
  }
  const Status = () => {
    return (
      <SaveStatus
        phase={useValue(phase)}
        count={useValue(pending).length}
        rejected={useValue(lines)}
        onRetry={retry}
        onDismiss={dismiss}
      />
    )
  }
  const Screen = () => {
    const pickedId = useValue(picked.value)
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <BranchList rows={useValue(rows)} pickedId={pickedId} onPick={picked.set} />
        <div>
          <Status />
          <Board rootId={pickedId} columnsOf={useValue(columnsOf)} onMove={move} Inside={Inside} />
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
import type { Send } from './library/optimistic'

type Network = { delay: number; offline: boolean; loseReply: boolean }
type Needs<S, M> = {
  first: S
  reducer: (state: S, mutation: M) => S
  /** 保存先だけが知っている条件。満たさなければ、理由を返す。 */
  check: (next: S) => string | undefined
  storage: Pick<Storage, 'getItem' | 'setItem'>
  network?: Partial<Network>
}

/** 遅れと失敗を起こせる、偽の保存先。中身は localStorage なので、別のタブを別の利用者に見立てられる。 */
export const createFakeServer = <S, M>({ first, reducer, check, storage, network: initial }: Needs<S, M>) => {
  let network: Network = { delay: 0, offline: false, loseReply: false, ...initial }
  const read = (): { state: S; applied: string[] } => {
    const text = storage.getItem('server')
    return text === null ? { state: first, applied: [] } : JSON.parse(text)
  }
  const send: Send<S, M> = async ({ id, mutation }) => {
    await new Promise((resolve) => setTimeout(resolve, network.delay))
    if (network.offline) throw new Error('つながらない')
    const { state: before, applied } = read()
    let state = before
    if (!applied.includes(id)) {
      state = reducer(before, mutation)
      const reason = check(state)
      if (reason !== undefined) return { state: before, reason }
      storage.setItem('server', JSON.stringify({ state, applied: [...applied, id] }))
    }
    if (network.loseReply) throw new Error('返事が届かない')
    return { state }
  }
  return {
    load: async () => read().state,
    send,
    setNetwork: (next: Partial<Network>) => {
      network = { ...network, ...next }
    },
  }
}
```

**`main.tsx`** 「与信の照合」を「終わった」にすると断る。この条件を、画面の側は知らない

```tsx
import { createRoot } from 'react-dom/client'
import { assemble, type Move, type Task } from './assemble'
import { example } from './example'
import { createFakeServer } from './fake-server'
import { moveBranch } from './parts/move-branch'

const server = createFakeServer<Task[], Move>({
  first: example,
  reducer: moveBranch,
  check: (tasks) =>
    tasks.some((t) => t.title === '与信の照合' && t.status === 'done')
      ? '「与信の照合」は、承認が済むまで終わったにできない'
      : undefined,
  storage: localStorage,
  network: { delay: 1000 },
})

const { Screen } = assemble({ first: await server.load(), send: server.send, local: localStorage, session: sessionStorage })

createRoot(document.getElementById('root')!).render(
  <>
    <fieldset style={{ marginBottom: 12 }}>
      <legend>偽の保存先（試すときだけ使う）</legend>
      <label>
        <input type="checkbox" onChange={(e) => server.setNetwork({ offline: e.target.checked })} />
        通信を切る
      </label>{' '}
      <label>
        <input type="checkbox" onChange={(e) => server.setNetwork({ loseReply: e.target.checked })} />
        保存はできるが、返事が届かない
      </label>
    </fieldset>
    <Screen />
  </>,
)
```

例のデータは 001 と同じです。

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

検証したのは、保存を待たずに反映した更新のうち、断られたものだけを取り消し、ほかを残せるかです。結果は、**できました。更新するパーツには、送信も取り消しも出てきません**。

`node scripts/try-approach.mjs approaches/013-optimistic-updates /tmp/try` で、このファイルのコードを取り出し、型の確認・下の10のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **断られた更新だけが取り消される。** 続けて動かした3件のうち2件目が断られると、2件目だけが元に戻り、1件目と3件目は残った。
- **重ねた更新は、計算し直される。** 「受注の受付」を「終わった」へ、続けて「進行中」へ動かすと、下の4件とも「進行中」になる。「終わった」が断られると、もともと済んでいた2件は「終わった」に戻り、残りの2件だけが「進行中」になった。
- **不規則に動かしても、保存先と同じになる。** 移動・遅れ・切断・返事の紛失・断り・ほかの人の更新を混ぜた40回の操作を、50通り試した。全部を送り終え、最後の返事を受け取った後は、どれも画面のタスクと保存先のタスクが同じだった。
- **二重に反映しない。** 返事だけが届かなかった更新の後に、ほかの人が同じ作業を戻した。その後で再試行しても、ほかの人の更新は上書きされなかった。
- **リロードしても続けられる。** 送れなかった更新は、開き直した後も画面に出ていて、自動で送られた。
- **保存中・失敗・再試行・断られた理由・カードの印は、`assemble.tsx` の +18 −2 で足せた。** 足した3個を除いたものも型の確認を通し、差分を数えた。前からあるパーツは直していない。
- **パーツは独立している。** 10個のパーツの import は、`react` と `library/value` だけだった。`library/optimistic` を import したパーツもない。
- **つなぎ間違いは型エラーになる。** ない `status` への更新、保存先と reducer で更新の型が違うこと、Promise を返さない `send` の3つを確かめた。
- **Chromium でも動いた。** 断り・切断・リロード・返事の紛失・再試行を、1秒の遅れを入れて確かめた。

### React の `useOptimistic` と比べる

React 19 の `useOptimistic` で、2件の更新を続けて始め、1件目が先に失敗し、2件目が後から成功する場合を動かしました。1件目の表示は、失敗した時点では消えず、2件目が終わるまで残りました。重なった非同期の Transition は、全部が終わるまでまとめて待つためです。

更新が1件ずつなら `useOptimistic` で足ります。この案は、続けて動かす場合と、リロードした後も送り直す場合のために、キューをコンポーネントの外に持ちます。

### 速さ

作った例（1,102件、サマリー137行、カード80枚）を Chromium で動かしました。保存先の遅れは300ミリ秒です。「画面が変わるまで」は、内側のカードを動かすクリックからレイアウトまで、「返事の処理」は、返事が届いてからレイアウトまでの、それぞれ20回の中央値です（ミリ秒）。案の順番を逆にして2回測り、2回の値を並べました。

| | 画面が変わるまで | 返事の処理 |
| --- | --- | --- |
| 001（localStorage に同期で保存） | 5.3 / 4.3 | なし |
| 保存を待ってから表示する形 | 307.3 / 306.8 | 11.3 / 8.7 |
| 013 この案 | 5.4 / 4.7 | 6.6 / 5.4 |
| 013 送信待ちが10〜30件 | 7.1 / 6.2 | 通信に失敗したまま |
| 013 送信待ちが100〜120件 | 11.3 / 10.7 | 通信に失敗したまま |
| 013 送信待ちが1,000〜1,020件 | 50.7 / 55.5 | 通信に失敗したまま |

「保存を待ってから表示する形」は、`current` が `pending` を当てはめないように、この案を1行変えたものです。

- 画面が変わるまでの時間は、001 とほとんど同じだった。遅れの300ミリ秒は表に出ない。
- 1回動かすごとに、画面の更新が2回になる。返事のタスクは新しいオブジェクトなので、内容が同じでも全件を計算し直す。
- 送信待ちがたまると、動かすたびに全部を当てはめ直すので、件数に応じて延びる。

作りながら分かったこと：

- 009 のように「どの作業が変わったか」を更新に書くと、前の更新が取り消されたときに、後の更新の中身が古くなる。頼まれたことだけを書き、当てはめるたびに決める形にした。
- 断りと通信の失敗を、どちらも例外にすると、取り消してよいかを見分けられない。断りは戻り値、結果が分からないときだけ例外にした。
- 送信待ちを `localStorage` に置くと、2つのタブが同じキューを上書きし合う。タブごとに分かれる `sessionStorage` にした。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Move, type Task } from './assemble'
import { example } from './example'
import { createFakeServer } from './fake-server'
import { createOptimistic } from './library/optimistic'
import { moveBranch } from './parts/move-branch'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const REASON = '承認が済んでいない'
const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const createServer = () =>
  createFakeServer<Task[], Move>({
    first: example,
    reducer: moveBranch,
    check: (tasks) => (tasks.some((t) => t.title === '与信の照合' && t.status === 'done') ? REASON : undefined),
    storage: memory(),
    network: { delay: 100 },
  })
let ids = 0
const newId = () => `m${ids++}`
const open = async (server = createServer(), session = memory()) => {
  cleanup()
  const { Screen } = assemble({ first: await server.load(), send: server.send, local: memory(), session, newId })
  render(<Screen />)
  return { server, session }
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const status = () => screen.getByRole('status').textContent
const reasons = () => screen.queryAllByRole('listitem').map((li) => li.firstChild?.textContent)
const statusOf = (tasks: Task[], title: string) => tasks.find((t) => t.title === title)?.status

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(10)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('上位のカードを動かすと、保存を待たずに、下の作業とサマリーの件数が変わる', async () => {
  const { server } = await open()
  press('古いデータの移行を終わったへ')
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(status()).toBe('保存中 1件')
  expect(screen.getByRole('article', { name: '古いデータの移行' }).textContent).toContain('（未保存）')
  expect(statusOf(await server.load(), '受注の移行')).toBe('todo')
  await wait(100)
  expect(status()).toBe('すべて保存した')
  expect(screen.getByRole('article', { name: '古いデータの移行' }).textContent).not.toContain('（未保存）')
  expect(statusOf(await server.load(), '受注の移行')).toBe('done')
})

test('断られた更新だけが取り消され、前後の更新は残る', async () => {
  const { server } = await open()
  press('古いデータの移行を終わったへ')
  press('受注の受付を終わったへ')
  press('利用者への案内を進行中へ')
  expect(status()).toBe('保存中 3件')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 6 / 7')
  await wait(300)
  expect(['古いデータの移行', '受注の受付', '利用者への案内'].map(columnOf)).toEqual(['終わった', '進行中', '進行中'])
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(reasons()).toEqual([`受注の受付を終わったへ動かせなかった：${REASON}`])
  expect(statusOf(await server.load(), '利用者への案内')).toBe('doing')
  press('閉じる')
  expect(reasons()).toEqual([])
})

test('取り消した更新の上に重ねた更新は、取り消した後の state から計算し直される', async () => {
  await open()
  fireEvent.click(branch(/^受注の受付/))
  const leaves = ['画面の設計', '必須の項目', '在庫との照合', '与信の照合']
  fireEvent.click(branch(/^受注システムの入れ替え/))
  press('受注の受付を終わったへ')
  press('受注の受付を進行中へ')
  fireEvent.click(branch(/^受注の受付/))
  // 全部を「終わった」にした後なので、全部が「進行中」に変わる
  expect(leaves.map(columnOf)).toEqual(['進行中', '進行中', '進行中', '進行中'])
  await wait(100)
  // 「終わった」が断られると、もともと済んでいた2件は「終わった」のまま残る
  expect(leaves.map(columnOf)).toEqual(['終わった', '終わった', '進行中', '進行中'])
})

test('通信に失敗しても取り消さず、再試行すると、古い順に全部を送る', async () => {
  const { server } = await open()
  server.setNetwork({ offline: true })
  press('利用者への案内を進行中へ')
  press('利用者への案内を終わったへ')
  await wait(100)
  expect(status()).toBe('通信に失敗した。未保存 2件')
  expect(columnOf('利用者への案内')).toBe('終わった')
  server.setNetwork({ offline: false })
  press('再試行')
  expect(status()).toBe('保存中 2件')
  await wait(200)
  expect(status()).toBe('すべて保存した')
  expect(statusOf(await server.load(), '利用者への案内')).toBe('done')
})

test('返事だけが届かなかった更新を送り直しても、二重に反映しない', async () => {
  const { server } = await open()
  server.setNetwork({ loseReply: true })
  press('利用者への案内を終わったへ')
  await wait(100)
  expect(status()).toBe('通信に失敗した。未保存 1件')
  server.setNetwork({ loseReply: false })
  // その間に、ほかの人が戻した
  void server.send({ id: 'other', mutation: { id: 't11', to: 'todo' } })
  await wait(100)
  press('再試行')
  await wait(100)
  expect(statusOf(await server.load(), '利用者への案内')).toBe('todo')
  expect(columnOf('利用者への案内')).toBe('これから')
})

test('リロードしても、送っていない更新が残り、続きから送る', async () => {
  const { server, session } = await open()
  server.setNetwork({ offline: true })
  press('古いデータの移行を終わったへ')
  await wait(100)
  server.setNetwork({ offline: false })
  await open(server, session)
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(status()).toBe('保存中 1件')
  await wait(100)
  expect(statusOf(await server.load(), '受注の移行')).toBe('done')
  await open(server, session)
  expect(status()).toBe('すべて保存した')
})

test('何も変わらない更新は、送らない', () => {
  const send = vi.fn(createServer().send)
  const app = createOptimistic({ first: example, reducer: moveBranch<Task>, send, key: 'outbox', storage: memory(), newId })
  app.mutate({ id: 't3', to: 'done' })
  expect(send).not.toHaveBeenCalled()
  app.mutate({ id: 't3', to: 'todo' })
  expect(send).toHaveBeenCalledOnce()
})

test('遅れ・切断・断り・ほかの人の更新を不規則に混ぜても、送り終えると、画面と保存先が同じになる', async () => {
  let seed = 1
  const random = (n: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % n
  }
  const total = { refused: 0, failed: 0 }
  for (let round = 0; round < 50; round++) {
    const server = createServer()
    const session = memory()
    const start = async () =>
      createOptimistic({ first: await server.load(), reducer: moveBranch<Task>, send: server.send, key: 'outbox', storage: session, newId })
    let app = await start()
    const randomMove = (): Move => ({ id: `t${1 + random(11)}`, to: (['todo', 'doing', 'done'] as const)[random(3)]! })
    for (let step = 0; step < 40; step++) {
      const action = random(10)
      if (action < 5) app.mutate(randomMove())
      else if (action === 5) server.setNetwork({ offline: random(2) === 0, loseReply: random(2) === 0 })
      else if (action === 6) app.retry()
      else if (action === 7) void server.send({ id: newId(), mutation: randomMove() }).catch(() => undefined)
      else await vi.advanceTimersByTimeAsync(random(300))
      if (app.phase.getState() === 'failed') total.failed++
    }
    server.setNetwork({ offline: false, loseReply: false })
    await vi.advanceTimersByTimeAsync(10000)
    app.retry()
    await vi.advanceTimersByTimeAsync(10000)
    // ほかの人の更新は、次の返事で届く
    app.mutate({ id: 't11', to: statusOf(app.current.getState(), '利用者への案内') === 'todo' ? 'doing' : 'todo' })
    await vi.advanceTimersByTimeAsync(10000)
    expect(app.pending.getState()).toEqual([])
    expect(app.current.getState()).toEqual(await server.load())
    total.refused += app.rejected.getState().length
  }
  expect(total.refused).toBeGreaterThan(50)
  expect(total.failed).toBeGreaterThan(50)
})

test('間違いは、型エラーになる', () => {
  const needs = { first: example, send: createServer().send, key: 'outbox', storage: memory(), newId }
  const { mutate } = createOptimistic<Task[], Move>({ ...needs, reducer: moveBranch })
  // @ts-expect-error 列にない status へは動かせない
  void (() => mutate({ id: 't1', to: 'archived' }))
  // @ts-expect-error 保存先が受け取る更新と、reducer が受け取る更新が違う
  void (() => createOptimistic({ ...needs, reducer: (all: Task[], _: { title: string }) => all }))
  // @ts-expect-error 保存を待たない send は渡せない
  void (() => createOptimistic<Task[], Move>({ ...needs, reducer: moveBranch, send: () => ({ state: example }) }))
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [010 トランザクション](../010-transactions/README.md) | [012 イベントのマージ](../012-merged-events/README.md) | 013 この案 |
| --- | --- | --- | --- | --- |
| 正本 | 手元のタスク | 手元のタスク | 全員のイベントの集まり | 保存先のタスク |
| 保存 | 同期 | 同期 | 手元に同期、ほかのタブへ非同期 | 非同期 |
| 断る場所 | なし | 確定する前に、手元で | なし | 画面に反映した後に、保存先で |
| 取り消し方 | なし | コピーを捨てる | 選び直しのイベントを足す | キューから除いて計算し直す |
| 通信が切れている間 | 関係しない | 関係しない | 動かせる | 動かせる。断られるかは、つながるまで分からない |

010 と組み合わせることもできる見込みです。手元で分かる条件は 010 の制約で先に断り、保存先にしか分からない条件だけを、この案で後から断ります。

サーバーが操作の順番を1つに決められるなら、012 の論理時計や競合の解決は要らず、この案のほうが手元の仕組みは小さくて済みます。保存先が `localStorage` だけで、いつもすぐに結果が分かるなら、001 で足ります。

## 弱い点とオーナーの指摘

弱い点：

- **見せた結果が、後から戻る。** 断られるまでの間、サマリーの件数にも、まだ保存されていない更新が入っている。カードには「未保存」と出るが、サマリーには出ない。枝を切り替えていると、戻ったことに気づくのは上の1行だけ。
- **ほかの人の更新は、自分が何かを動かすまで届かない。** 返事と一緒にしか受け取らない。保存先から知らせる仕組みは作っていない。
- **画面と保存先が、同じ reducer を使う前提。** サーバーが TypeScript でないと、同じ決まりを2回書くことになる。食い違っても、返事で保存先の結果に置き換わるが、画面がいちど変わって見える。
- **1件ずつ送るので、続けて動かすと保存が遅れる。** 300ミリ秒の遅れで10件なら、全部を送り終えるのに3秒かかる計算。まとめて送る形は作っていない。
- **返事のたびに、全部のタスクを受け取る。** この例では1回におよそ7万文字。変わった分だけを受け取る形にすると、ほかの人の更新を取りこぼさない工夫が要る。→ A-016（#265）で、枝ごとに読み込む方式を試す。
- **保存先は、反映済みの `id` を持ち続ける。** 偽の保存先は消さない。本番では、いつまで残すかを決める必要がある。
- **タブを閉じると、送っていない更新は消える。** 閉じる前の警告もない。リロードでは残る。断られた理由は、リロードでも消える。
- **再試行は、自動では行わない。** 通信が戻っても、ボタンを押すか、次に動かすまで送らない。送っていない更新を、利用者がやめることもできない。
- **返事がいつまでも来ないと、止まったままになる。** 時間切れは、`send` を作る側が例外にする必要がある。
- **最初の読み込みに失敗すると、何も表示されない。** 偽の保存先の読み込みは失敗しない。
- 1件動かすと、全件を数え直す。001 と同じ。

オーナーの指摘：まだない。
