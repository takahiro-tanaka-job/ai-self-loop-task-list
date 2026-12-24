# 035 返事を待つ操作を、保存先が決めた結果で必ず終わらせる

## 狙い

返事を待つ操作に ID を付け、実行・やり直し・取りやめを同じ ID で保存先に頼み、保存先が決めた結果を受け取るまで操作を終わらせないアーキテクチャです。

- **構成**：001 の依存性注入に、非UI のパーツ `remote-action` を足す。UI には、操作の状態を出す `OperationBar` と、待つ間ボードを押せなくする `LockWhile` を足す。保存先は、操作の ID ごとに結果を1つだけ記録する
- **状態の持ち方**：タスクの正本は保存先。手元の store は、返事で受け取ったタスクに置きかえるだけで、先に更新しない。操作の状態（待っている・結果が分からない・決まった）は `remote-action` の store に持ち、頼んだ内容は `sessionStorage` にも残す
- **データフロー**：UI → コールバック → `remote-action` → 保存先 → 返事 → タスクの store と操作の状態 → 派生状態 → Props → UI。取りやめも同じ道を通る
- **依存の向き**：パーツどうしは import しない。`remote-action` は、送る関数と保存する関数を引数で受け取り、タスクも画面も知らない。ボードは、返事を待っていることを知らない
- **トレードオフ**：取りやめ・時間切れ・遅れて届く返事・読み込み直しがあっても、画面と保存先が食い違わず、二重に反映されない。一方、保存先にも ID ごとの記録が要り、結果が決まるまで次の操作を始められない

## 全体の形

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> waiting: start（新しい ID）
  waiting --> settled: 結果が届いた
  waiting --> unknown: 時間切れ・通信の失敗
  waiting --> waiting: cancel（同じ ID）
  unknown --> waiting: retry・cancel（同じ ID）
  unknown --> settled: 遅れて結果が届いた
  settled --> waiting: start（新しい ID）
  settled --> idle: close
  [*] --> unknown: 待つ間に読み込み直した
```

```mermaid
flowchart LR
  B["Board<br/>（001 のまま）"] -->|onMove| A["remote-action<br/>操作の状態の store"]
  A -->|"send(ID, 頼む内容, run か cancel)"| R[("保存先<br/>ID ごとの結果を記録")]
  R -->|"タスクと結果"| A
  A -->|save| T[("受け取ったタスク")]
  T --> D["count-below・branch-rows<br/>status-columns（001 のまま）"]
  D -->|Props| B
  A -->|operation| O["OperationBar"]
  O -->|"onRetry・onCancel・onClose"| A
  A -->|busy| L["LockWhile"] -->|"fieldset disabled"| B
```

結果は3種類です。どれも、保存先が決めます。

| 結果 | いつ | 保存先のタスク |
| --- | --- | --- |
| `done` | 実行が、取りやめより先に届いた | 変わる |
| `cancelled` | 取りやめが、実行より先に届いた。後から実行が届いても反映しない | 変わらない |
| `refused` | 保存先の条件を満たさない | 変わらない |

決まりは6つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. 「やめる」を押しただけでは、取りやめたと表示しない。保存先に取りやめを頼み、その結果を表示する。
3. 時間切れと通信の失敗は、失敗ではなく「分からない」として扱う。保存されていて、返事だけが届かなかったかもしれないため。
4. やり直しも取りやめも、最初と同じ ID で頼む。保存先は、1つの ID の結果をいちど決めたら変えない。
5. 結果が決まるまで、次の操作を始めない。だから、決まった後に届く同じ ID の返事や、前の ID の返事は、捨ててよい。
6. `AbortSignal` は、結果が決まった後に、残った返事を待つのをやめるためだけに使う。取りやめには使わない。

## 共通ライブラリ

2ファイル、115行です。**001 のままで、足したものはありません。**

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

12個です。4個を足し、001 の8個は1文字も直していません。

| 足したパーツ | 行数 | 受け取るもの | 戻り値・すること |
| --- | --- | --- | --- |
| `remote-action` 返事を待つ操作 | 75 | `send`、`save`、`timeout`、`key`、`storage` | `operation`、`busy`、`start`、`retry`、`cancel`、`close` |
| `move-label` 頼んだ移動の文 | 14 | `items` | `labelOf` |
| `OperationBar` 操作の状態と結果 | 56 | `operation`、`labelOf`、`onRetry`、`onCancel`、`onClose`、`Body` | （UI） |
| `LockWhile` 待つ間は押せなくする | 10 | `busy`、`Body` | （UI） |

### 足したパーツ

**`parts/remote-action.ts`**

```ts
import { derive, state } from '../library/value'

type Outcome<Why> = { type: 'done' } | { type: 'cancelled' } | { type: 'refused'; why: Why }
/** 保存先に頼むこと。取りやめるときも、同じ id で頼む。 */
type Order<Request> = { id: string; request: Request; asked: 'run' | 'cancel' }
type Operation<Request, Why> =
  | { step: 'idle' }
  | ({ step: 'waiting' } & Order<Request>)
  /** 時間切れか、通信の失敗。保存されたかどうかは、まだ分からない。 */
  | ({ step: 'unknown' } & Order<Request>)
  | ({ step: 'settled'; outcome: Outcome<Why> } & Order<Request>)

type Needs<Request, State, Why> = {
  /** 結果が分からなければ、例外を投げる。 */
  send: (order: Order<Request>, signal: AbortSignal) => Promise<{ state: State; outcome: Outcome<Why> }>
  save: (next: State) => void
  /** 返事を待つミリ秒。 */
  timeout: number
  key: string
  storage: Pick<Storage, 'getItem' | 'setItem'>
}

/** 返事を待つ操作を、1度に1つだけ実行する。結果が決まるまで、次の操作は始めない。 */
export const remoteAction = <Request, State, Why>({ send, save, timeout, key, storage }: Needs<Request, State, Why>) => {
  // 返事を待つ間に読み込み直していたら、結果が分からない操作として続ける
  const kept: Order<Request> | null = JSON.parse(storage.getItem(key) ?? 'null')
  const { value: operation, set } = state<Operation<Request, Why>>(kept ? { ...kept, step: 'unknown' } : { step: 'idle' })
  const busy = derive([operation], (now) => now.step === 'waiting' || now.step === 'unknown')
  let requests = new AbortController()

  const ask = async (order: Order<Request>) => {
    storage.setItem(key, JSON.stringify(order))
    const waiting = { ...order, step: 'waiting' as const }
    set(waiting)
    const giveUp = () => {
      // 待っている間に、別の頼みを送っていたら何もしない
      if (operation.getState() === waiting) set({ ...order, step: 'unknown' })
    }
    const timer = setTimeout(giveUp, timeout)
    const reply = await send(order, requests.signal).catch(() => null)
    clearTimeout(timer)
    if (!reply) return giveUp()
    // 時間切れの後でも、取りやめを頼んだ後でも、いまの操作の返事なら受け取る
    const now = operation.getState()
    if ((now.step !== 'waiting' && now.step !== 'unknown') || now.id !== order.id) return
    save(reply.state)
    set({ ...now, step: 'settled', outcome: reply.outcome })
    storage.setItem(key, 'null')
    requests.abort()
  }

  return {
    operation,
    busy,
    start: (request: Request) => {
      if (busy.getState()) return
      requests = new AbortController()
      void ask({ id: crypto.randomUUID(), request, asked: 'run' })
    },
    /** 同じ id でもう一度頼む。もう保存されていれば、その結果が返る。 */
    retry: () => {
      const now = operation.getState()
      if (now.step === 'unknown') void ask({ id: now.id, request: now.request, asked: 'run' })
    },
    cancel: () => {
      const now = operation.getState()
      if (now.step === 'unknown' || (now.step === 'waiting' && now.asked === 'run')) {
        void ask({ id: now.id, request: now.request, asked: 'cancel' })
      }
    },
    close: () => {
      if (operation.getState().step === 'settled') set({ step: 'idle' })
    },
  }
}
```

- **操作の状態は、UI の外の store にあります。** 別の枝を選んでカードが画面から消えても、返事は受け取れます。
- **`asked` は、最後に頼んだことです。** 取りやめを頼んだ後に `done` が届いたら、「取りやめる前に保存されていました」と表示できます。
- **`waiting` は、オブジェクトの参照で見分けます。** やり直した後に、前の通信の時間切れや失敗が来ても、いまの状態は変わりません。

**`parts/move-label.ts`**

```ts
import { derive, type Value } from '../library/value'

type Move = { id: string; to: 'todo' | 'doing' | 'done' }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

/** 頼んだ移動を、画面に出す文にする。 */
export const moveLabel = ({ items }: { items: Value<{ id: string; title: string }[]> }) => {
  const labelOf = derive([items], (all) => {
    const titles = new Map(all.map((t) => [t.id, t.title]))
    return ({ id, to }: Move) => `「${titles.get(id) ?? ''}」を「${LABELS[to]}」へ移す操作`
  })
  return { labelOf }
}
```

**`parts/OperationBar.tsx`**

```tsx
import type { ComponentType } from 'react'

type Order<Request> = { request: Request; asked: 'run' | 'cancel' }
type Outcome = { type: 'done' } | { type: 'cancelled' } | { type: 'refused'; why: string }
type Operation<Request> =
  | { step: 'idle' }
  | ({ step: 'waiting' | 'unknown' } & Order<Request>)
  | ({ step: 'settled'; outcome: Outcome } & Order<Request>)
type Props<Request> = {
  operation: Operation<Request>
  labelOf: (request: Request) => string
  onRetry: () => void
  onCancel: () => void
  onClose: () => void
  Body: ComponentType
}

const resultOf = (outcome: Outcome, asked: 'run' | 'cancel') => {
  switch (outcome.type) {
    case 'done':
      return asked === 'cancel' ? 'は、取りやめる前に保存されていました。' : 'を保存しました。'
    case 'cancelled':
      return 'を取りやめました。何も変わっていません。'
    case 'refused':
      return `は、断られました。${outcome.why}`
  }
}
const textOf = <Request,>(now: Operation<Request>, labelOf: (request: Request) => string) => {
  switch (now.step) {
    case 'idle':
      return ''
    case 'waiting':
      return `${labelOf(now.request)}を${now.asked === 'run' ? '保存' : '取りやめ'}しています…`
    case 'unknown':
      return `${labelOf(now.request)}の結果を確かめられていません。保存されたかもしれません。`
    case 'settled':
      return labelOf(now.request) + resultOf(now.outcome, now.asked)
  }
}

/** 待っている操作と、その結果を出す。 */
export const OperationBar = <Request,>({ operation: now, labelOf, onRetry, onCancel, onClose, Body }: Props<Request>) => {
  return (
    <div>
      <div style={{ minHeight: 28, padding: 6, marginBottom: 8, background: now.step === 'idle' ? '#fff' : '#fff8e1' }}>
        <span role="status">{textOf(now, labelOf)}</span>{' '}
        {now.step === 'unknown' && <button onClick={onRetry}>もう一度送る</button>}{' '}
        {(now.step === 'unknown' || (now.step === 'waiting' && now.asked === 'run')) && (
          <button onClick={onCancel}>やめる</button>
        )}
        {now.step === 'settled' && <button onClick={onClose}>閉じる</button>}
      </div>
      <Body />
    </div>
  )
}
```

**`parts/LockWhile.tsx`**

```tsx
import type { ComponentType } from 'react'

/** busy の間、中のボタンや入力欄を全部押せなくする。 */
export const LockWhile = ({ busy, Body }: { busy: boolean; Body: ComponentType }) => {
  return (
    <fieldset disabled={busy} style={{ border: 0, margin: 0, padding: 0, minWidth: 0, opacity: busy ? 0.6 : 1 }}>
      <Body />
    </fieldset>
  )
}
```

`<fieldset disabled>` は、中のボタンを全部まとめて無効にする HTML の機能です。`Board` に `disabled` の Props を足さずに済みます。

### 001 のままのパーツ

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

**`parts/move-branch.ts`** 偽の保存先が使う。画面の側では使わない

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

001 では `move-branch` の `move` を `Board` の `onMove` に渡していました。この案では、`remote-action` の `start` を渡します。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { state } from './library/value'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { LockWhile } from './parts/LockWhile'
import { moveLabel } from './parts/move-label'
import { OperationBar } from './parts/OperationBar'
import { remoteAction } from './parts/remote-action'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
export type Move = { id: string; to: Task['status'] }
type Send = Parameters<typeof remoteAction<Move, Task[], string>>[0]['send']
type Store = Pick<Storage, 'getItem' | 'setItem'>
type Outside = {
  /** 保存先から読み込んだタスク。 */
  first: Task[]
  send: Send
  timeout: number
  storage: Store
  /** タブごとの保存場所。返事を待っている操作を入れる。 */
  session: Store
}

export const assemble = ({ first, send, timeout, storage, session }: Outside) => {
  const app = createApp()

  // 状態。タスクは手元では更新せず、保存先の返事で置きかえる
  const tasks = app.use('受け取ったタスク', (needs: { first: Task[] }) => state(needs.first), { first })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })

  // 返事を待つ操作
  const moving = app.use('返事を待つ操作', remoteAction<Move, Task[], string>, {
    send, save: tasks.set, timeout, key: 'moving', storage: session,
  })
  const onMove = (id: string, to: Task['status']) => moving.start({ id, to })

  // 計算
  const { labelOf } = app.use('操作の文', moveLabel, { items: tasks.value })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // UI
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const Inside = app.show('内側のボード', Board<Task['status']>, { columnsOf, onMove })
  const Outside = app.show('外側のボード', Board<Task['status']>, { columnsOf, onMove, rootId: picked.value, Inside })
  const Locked = app.show('待つ間は押せなくする', LockWhile, { busy: moving.busy, Body: Outside })
  const Main = app.show('操作の状態', OperationBar<Move>, {
    operation: moving.operation, labelOf, onRetry: moving.retry, onCancel: moving.cancel, onClose: moving.close, Body: Locked,
  })
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right: Main })

  return { Screen, diagram: app.diagram }
}
```

**`fake-server.ts`** 遅れと失敗を起こせる、偽の保存先。本番では使わない

```ts
import type { Move, Task } from './assemble'
import { state } from './library/value'
import { moveBranch } from './parts/move-branch'

type Outcome = { type: 'done' } | { type: 'cancelled' } | { type: 'refused'; why: string }
type Order = { id: string; request: Move; asked: 'run' | 'cancel' }
type Needs = {
  first: Task[]
  /** 保存先だけが知っている条件。満たさなければ、理由を返す。 */
  check: (next: Task[]) => string | undefined
  storage: Pick<Storage, 'getItem' | 'setItem'>
  /** 通信の行きと帰り。遅らせることも、例外で失敗させることもできる。 */
  hop: (way: 'there' | 'back') => Promise<void>
}

export const createFakeServer = ({ first, check, storage, hop }: Needs) => {
  const read = (): { tasks: Task[]; decided: Record<string, Outcome> } =>
    JSON.parse(storage.getItem('server') ?? 'null') ?? { tasks: first, decided: {} }

  /** 1つの id の結果は、最初に届いた頼みで決め、後から変えない。 */
  const decide = ({ id, request, asked }: Order): { state: Task[]; outcome: Outcome } => {
    const { tasks, decided } = read()
    const before = decided[id]
    if (before) return { state: tasks, outcome: before }
    const { value: next, set } = state(tasks)
    if (asked === 'run') moveBranch({ items: next, save: set }).move(request.id, request.to)
    const why = check(next.getState())
    const outcome: Outcome =
      asked === 'cancel' ? { type: 'cancelled' } : why === undefined ? { type: 'done' } : { type: 'refused', why }
    const after = outcome.type === 'done' ? next.getState() : tasks
    storage.setItem('server', JSON.stringify({ tasks: after, decided: { ...decided, [id]: outcome } }))
    return { state: after, outcome }
  }

  return {
    load: () => read().tasks,
    send: async (order: Order, signal: AbortSignal) => {
      await hop('there')
      const reply = decide(order)
      await hop('back')
      signal.throwIfAborted()
      return reply
    },
  }
}
```

`send` は、中断されても `decide` を実行します。本物のサーバーも、下で確かめたとおり、中断を知らずに保存するためです。

**`main.tsx`** 「与信の照合」を「終わった」にすると断る。通信にかかる時間と、返事が届かない状態を選べる

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'
import { createFakeServer } from './fake-server'

const network = { delay: 2000, lost: false }
const server = createFakeServer({
  first: example,
  check: (next) => (next.find((t) => t.id === 't7')?.status === 'done' ? '与信の審査が済んでいません。' : undefined),
  storage: localStorage,
  hop: async (way) => {
    await new Promise((resolve) => setTimeout(resolve, network.delay / 2))
    // 返事が届かないときは、例外も起きない
    if (network.lost && way === 'back') await new Promise(() => {})
  },
})
const { Screen } = assemble({
  first: server.load(), send: server.send, timeout: 5000, storage: localStorage, session: sessionStorage,
})

createRoot(document.getElementById('root')!).render(
  <>
    <Screen />
    <hr />
    <label>
      通信にかかる時間{' '}
      <select defaultValue={network.delay} onChange={(e) => void (network.delay = Number(e.target.value))}>
        <option value={200}>0.2秒</option>
        <option value={2000}>2秒</option>
        <option value={8000}>8秒</option>
      </select>
    </label>{' '}
    <label>
      <input type="checkbox" onChange={(e) => void (network.lost = e.target.checked)} />
      返事を届けない
    </label>
  </>,
)
```

**`example.ts`** 001 と同じ例のデータ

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

検証したのは、返事を待つ操作を、待っている間に何が起きても画面と保存先が食い違わないパーツにできるかです。結果は、**できました。ただし、保存先にも ID ごとに結果を記録する仕組みが要ります**。画面の側だけでは防げません。

`node scripts/try-approach.mjs approaches/035-cancellable-requests /tmp/try` で、このファイルのコードを取り出し、型の確認・下の12のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 取りやめる形を、4つで比べる

同じ偽の保存先に、4つの形をつなぎました。通信の行きと帰りを、それぞれ0〜4秒の不規則な時間だけ遅らせ、10回に1回失敗させます。移す・2回続けて押す・やめる・やり直すを不規則に行う操作を、1,000通りずつ動かしました。

| | `AbortSignal` で取りやめて忘れる | 結果は受け取るが、保存先に取りやめを頼まない | 実行の番号で、古い結果を捨てる | この案 |
| --- | --- | --- | --- | --- |
| 最後まで、画面と保存先が食い違ったまま | 183通り | 0通り | 247通り | **0通り** |
| 「取りやめた」と表示した操作 | 2,378回 | 表示しない | 2,639回 | 555回 |
| そのうち、保存されていたもの | 2,267回 | — | 2,513回 | **0回** |
| 1回の操作が、二重に反映された | 1,202回 | 879回 | 981回 | **0回** |
| 保存先に要るもの | なし | なし | なし | ID ごとの結果の記録 |

- **待つのをやめることと、取りやめることは別。** 忘れる形と捨てる形では、「取りやめた」と表示した操作の95%が、保存されていた。
- **食い違いは、次の操作の返事で隠れる。** 返事がタスクの全件を持つので、その前の食い違いも直ってしまう。1,000通りのうち183通りに残ったのは、その後に返事を1つも受け取らなかったもの。
- **二重の反映を防ぐのは、ID の使い回しだけ。** 比べた3つの形は、やり直すたびに新しい ID で送っている。同じ ID で送れば防げる見込みだが、それにも保存先の記録が要る。

本物の HTTP でも確かめました。Chromium の `fetch` を中断し、受け取ってから0.2秒後に保存する Node.js のサーバーが、何回保存したかを数えました。サーバーは、接続が切れたかを調べていません。

| 送ってから中断するまで | 20回のうち、保存された回数 |
| --- | --- |
| すぐ | 7回 |
| 10ミリ秒 | 20回 |
| 100ミリ秒 | 20回 |
| 300ミリ秒（保存の後） | 20回 |

### 画面で動かす

Chromium（1,280×800、ヘッドレス）で7つの場面を動かしました。どの場面でも、結果が決まった後の表示と保存先が合い、コンソールにエラーは出ませんでした。

- 待って保存する。待つ間に別の枝を選ぶ。押してすぐやめる。保存された後にやめる。
- 返事が届かず、5秒で「結果を確かめられていません」になり、「もう一度送る」で保存済みだと分かる。
- 8秒かかる通信で、5秒で時間切れになった後、遅れて届いた返事で「保存しました」に変わる。
- 待つ間に読み込み直し、「もう一度送る」で結果が分かる。もう一度読み込み直すと、何も出ない。

作りながら分かったこと：

- **通信の時間がいつも同じなら、「やめる」はほとんど間に合わない。** 行きに1秒かかる例では、0.3秒後にやめても、実行のほうが先に届いた。間に合うのは、実行が途中で遅れているとき。上の比較でも、やめた 2,342回のうち、取りやめになったのは555回だった。
- **断った結果も記録しないと食い違う。** 最初の頼みが遅れ、やり直しが先に届いて断られた後、条件が変わってから最初の頼みが届くと、断ったはずの操作が保存された。不規則なテストで見つかる。
- **状態を置きかえる操作では、二重の反映がタスクの比較に出ない。** 「終わったにする」は、2回反映しても同じになる。保存先が成功を忘れるように壊すと、不規則なテストは通ってしまい、やり直しの場面を1つずつ書いたテストだけが失敗した。
- **押したボタンは、すぐに無効になるので、フォーカスが `body` に移る。**

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Move, type Task } from './assemble'
import { example } from './example'
import { createFakeServer } from './fake-server'
import { createApp } from './library/app'
import { state } from './library/value'
import { OperationBar } from './parts/OperationBar'
import { remoteAction } from './parts/remote-action'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const check = (next: Task[]) => (next.find((t) => t.id === 't7')?.status === 'done' ? '審査が済んでいません。' : undefined)
type Hop = Parameters<typeof createFakeServer>[0]['hop']
const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms))

/** 時間切れは5秒。通信は、書かなければ行きも帰りも1秒。 */
const open = (hop: Hop = () => sleep(1000)) => {
  const network = { hop }
  const storage = memory()
  const session = memory()
  const server = createFakeServer({ first: example, check, storage, hop: (way) => network.hop(way) })
  const send = vi.fn(server.send)
  const show = () => {
    const { Screen } = assemble({ first: server.load(), send, timeout: 5000, storage, session })
    render(<Screen />)
  }
  show()
  const reload = () => {
    cleanup()
    show()
  }
  const saved = (id: string) => server.load().find((t) => t.id === id)!.status
  return { network, send, reload, saved }
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const press = (name: string) => fireEvent.click(button(name))
const says = () => screen.getByRole('status').textContent
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel

const MOVE = '古いデータの移行を終わったへ'
const LABEL = '「古いデータの移行」を「終わった」へ移す操作'

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(12)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('上位のカードを動かすと、返事を待ってから、ボードとサマリーが変わる', async () => {
  open()
  press(MOVE)
  expect(says()).toBe(`${LABEL}を保存しています…`)
  expect(columnOf('古いデータの移行')).toBe('これから')
  await pass(2000)
  expect(says()).toBe(`${LABEL}を保存しました。`)
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  press('閉じる')
  expect(says()).toBe('')
})

test('待つ間、ボードは押せない。サマリーで別の枝を選んでも、返事は届く', async () => {
  const { saved } = open()
  press(MOVE)
  expect(button('利用者への案内を終わったへ').matches(':disabled')).toBe(true)
  fireEvent.click(branch(/^入力の確認/))
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
  await pass(2000)
  expect(says()).toBe(`${LABEL}を保存しました。`)
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 2 / 2')
  expect(saved('t9')).toBe('done')
  expect(button('在庫との照合を終わったへ').matches(':disabled')).toBe(false)
})

test('頼みが届く前に取りやめれば、保存されない', async () => {
  // 1つ目の頼みだけ、届くまでに3秒かかる
  let first = true
  const { saved, send } = open(async (way) => {
    const slow = way === 'there' && first
    first = false
    await sleep(slow ? 3000 : 500)
  })
  press(MOVE)
  press('やめる')
  expect(says()).toBe(`${LABEL}を取りやめしています…`)
  expect(screen.queryByRole('button', { name: 'やめる' })).toBeNull()
  await pass(1000)
  expect(says()).toBe(`${LABEL}を取りやめました。何も変わっていません。`)
  // 結果が決まったので、残った通信は待たない
  expect(send.mock.calls[0]![1].aborted).toBe(true)
  await pass(9000)
  expect(saved('t9')).toBe('todo')
  expect(columnOf('古いデータの移行')).toBe('これから')
})

test('取りやめが間に合わなければ、保存された結果を画面に反映する', async () => {
  const { saved } = open()
  press(MOVE)
  await pass(1500)
  press('やめる')
  await pass(500)
  expect(says()).toBe(`${LABEL}は、取りやめる前に保存されていました。`)
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(saved('t9')).toBe('done')
})

test('時間切れの後に遅れて届いた返事も、受け取る', async () => {
  open(() => sleep(3000))
  press(MOVE)
  await pass(5000)
  expect(says()).toBe(`${LABEL}の結果を確かめられていません。保存されたかもしれません。`)
  await pass(1000)
  expect(says()).toBe(`${LABEL}を保存しました。`)
  expect(columnOf('古いデータの移行')).toBe('終わった')
})

test('返事が届かなくても、同じ id でやり直すので、保存されるのは1回だけ', async () => {
  const { network, send, saved } = open(async (way) => {
    if (way === 'back') throw new Error('つながらない')
  })
  press(MOVE)
  await pass(0)
  expect(says()).toContain('確かめられていません')
  expect(saved('t9')).toBe('done')
  press('もう一度送る')
  await pass(0)
  expect(says()).toContain('確かめられていません')
  network.hop = async () => {}
  press('やめる')
  await pass(0)
  expect(says()).toBe(`${LABEL}は、取りやめる前に保存されていました。`)
  expect(new Set(send.mock.calls.map(([order]) => order.id)).size).toBe(1)
})

test('待つ間に読み込み直しても、続きから結果を確かめられる', async () => {
  const { reload, saved } = open()
  press(MOVE)
  reload()
  expect(says()).toContain('確かめられていません')
  expect(button(MOVE).matches(':disabled')).toBe(true)
  press('もう一度送る')
  await pass(2000)
  expect(says()).toBe(`${LABEL}を保存しました。`)
  expect(saved('t9')).toBe('done')
  reload()
  expect(says()).toBe('')
  expect(columnOf('古いデータの移行')).toBe('終わった')
})

test('断られたら、理由を出して、画面は変えない', async () => {
  open()
  press('受注の受付を終わったへ')
  await pass(2000)
  expect(says()).toBe('「受注の受付」を「終わった」へ移す操作は、断られました。審査が済んでいません。')
  expect(columnOf('受注の受付')).toBe('進行中')
})

const makeRandom = (seed: number) => (n: number) => (seed = (seed * 48271) % 2147483647) % n

test('遅れ・順番の入れかわり・失敗・読み込み直しを不規則に起こしても、画面と保存先が合う', async () => {
  const seen = { done: 0, cancelled: 0, refused: 0, unknown: 0, tooLate: 0, reloaded: 0 }
  for (let seed = 1; seed <= 300; seed++) {
    const random = makeRandom(seed * 7919)
    const session = memory()
    const server = createFakeServer({
      first: example,
      check: (next) => (random(5) ? undefined : check(next) ?? '混み合っています。'),
      storage: memory(),
      hop: async () => {
        await sleep(random(9000))
        if (!random(6)) throw new Error('つながらない')
      },
    })
    const start = () => {
      const tasks = state(server.load())
      const send = server.send
      return { tasks, ...remoteAction<Move, Task[], string>({ send, save: tasks.set, timeout: 5000, key: 'moving', storage: session }) }
    }
    let app = start()
    const agrees = () => {
      const now = app.operation.getState()
      if (now.step === 'unknown') seen.unknown++
      if (now.step !== 'settled') return
      seen[now.outcome.type]++
      if (now.outcome.type === 'done' && now.asked === 'cancel') seen.tooLate++
      expect(app.tasks.value.getState()).toEqual(server.load())
    }
    for (let step = 0; step < 40; step++) {
      const { id } = example[random(example.length)]!
      const to = (['todo', 'doing', 'done'] as const)[random(3)]!
      const kind = random(12)
      if (kind < 6) app.start({ id, to })
      else if (kind < 8) app.cancel()
      else if (kind < 10) app.retry()
      else if (kind < 11) app.close()
      else if (app.busy.getState()) {
        app = start()
        seen.reloaded++
      }
      await vi.advanceTimersByTimeAsync(random(4000))
      agrees()
    }
    // 遅れた通信が全部届いた後に、保存先が変わっていない
    while (app.busy.getState()) {
      app.retry()
      await vi.advanceTimersByTimeAsync(5000)
    }
    await vi.advanceTimersByTimeAsync(20000)
    agrees()
  }
  // どの出来事も、十分に起きている
  expect(Math.min(...Object.values(seen))).toBeGreaterThan(100)
})

test('前の操作の返事は、次の操作の状態を変えない。続けて2回押しても、1回しか送らない', async () => {
  type Reply = { state: string; outcome: { type: 'done' } }
  const replies: ((reply: Reply) => void)[] = []
  const send = vi.fn(() => new Promise<Reply>((resolve) => void replies.push(resolve)))
  const saved: string[] = []
  const save = (next: string) => void saved.push(next)
  const app = remoteAction<string, string, never>({ send, save, timeout: 5000, key: 'k', storage: memory() })
  app.start('A')
  app.start('A')
  expect(send).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(5000)
  app.retry()
  replies[1]!({ state: 'Aの後', outcome: { type: 'done' } })
  await vi.advanceTimersByTimeAsync(0)
  // 決まった後に、同じ操作の1つ目の返事が届く
  replies[0]!({ state: '古い state', outcome: { type: 'done' } })
  await vi.advanceTimersByTimeAsync(0)
  expect(saved).toEqual(['Aの後'])
  // Bを1度時間切れにしてやり直し、Bの後でCを始めてから、Bの1つ目の返事が届く
  app.start('B')
  await vi.advanceTimersByTimeAsync(5000)
  app.retry()
  replies[3]!({ state: 'Bの後', outcome: { type: 'done' } })
  await vi.advanceTimersByTimeAsync(0)
  app.start('C')
  replies[2]!({ state: '古い state', outcome: { type: 'done' } })
  await vi.advanceTimersByTimeAsync(0)
  expect(app.operation.getState()).toMatchObject({ step: 'waiting', request: 'C' })
  expect(saved).toEqual(['Aの後', 'Bの後'])
})

test('つなぎ間違いは、型エラーになる', () => {
  const app = createApp()
  const needs = { timeout: 1, key: 'k', storage: memory() }
  const send = createFakeServer({ first: example, check, storage: memory(), hop: async () => {} }).send
  const rest = { onRetry: () => {}, onCancel: () => {}, onClose: () => {}, Body: () => null }
  // @ts-expect-error 受け取ったタスクを、文字の store には入れられない
  void (() => remoteAction<Move, Task[], string>({ ...needs, send, save: state('').set }))
  // @ts-expect-error 取りやめの結果を返さない send は渡せない
  void (() => remoteAction<Move, Task[], string>({ ...needs, send: async () => example, save: () => {} }))
  // @ts-expect-error 結果が決まったのに、結果がない
  void (() => <OperationBar operation={{ step: 'settled', request: 1, asked: 'run' }} labelOf={String} {...rest} />)
  // @ts-expect-error 文を作る関数の引数が、頼んだ内容と違う
  void (() => app.show('状態', OperationBar<Move>, { labelOf: (request: string) => request }))
})
```

守りを1つずつ外すと、テストが失敗することも確かめました。ID を見ない・決まった後の返事も受け取る・前の通信の失敗で「分からない」にする・読み込み直しで続けない・終わった操作を消さない・待つ間も始める・やり直しで新しい ID にする・取りやめで新しい ID にする・時間切れにしない・時間切れの後の返事を捨てる・取りやめを頼んだ後の返事を捨てる・決まっても中断しない・`AbortController` を作り直さない・返事のタスクを入れない・取りやめを頼んだことを文に出さない・保存先が断りを忘れる・取りやめを忘れる・成功を忘れる・待つ間もボードを押せる、の19通りです。

## ほかの方式との違い

| | [013 楽観的更新](../013-optimistic-updates/README.md) | [016 部分読み込み](../016-partial-loading/README.md) | [032 状態機械](../032-operation-state-machine/README.md) | 035 この案 |
| --- | --- | --- | --- | --- |
| 待つもの | 更新の保存 | 枝の読み込み | 待たない | 更新の保存 |
| 画面が変わるとき | 押してすぐ | 読み込んだ後 | 確認してすぐ | 結果が決まった後 |
| 待つ間の次の操作 | できる（キューに入る） | できる | — | できない |
| 取りやめ | 扱わない | 扱わない | 実行する前だけ | 送った後でも頼める |
| 向くもの | 1枚を動かすような、軽くて数の多い操作 | 大きいデータ | 段階の多い操作 | まとめて移す・取り込むような、重くて数の少ない操作 |

例のアプリは、案どうしを比べるために、1枚を動かすだけでも返事を待ちます。本番でこの案が向くのは重い操作だけで、カードの移動には 013 のほうが向きます。

## 弱い点とオーナーの指摘

弱い点：

- **保存先が協力しないと成り立たない。** ID を受け取り、結果を記録し、取りやめを受け付ける API が要る。変えられない API には使えない。
- **保存先の記録が増え続ける。** いつ消してよいかは、この案では決めていない。早く消すと、遅れて届いた頼みがもう一度反映される。
- **待つ間は、ボードの全部が押せない。** 関係のない枝の作業も止まる。つながらない間は、いつまでも次へ進めない。
- **同時に2つの操作は待てない。** `remote-action` を2つ置くと、遅れて届いた返事が、もう片方の新しいタスクを古いタスクで上書きする見込み。返事に版の番号が要る。
- **ほかの人の更新は、次に操作するまで画面に出ない。** 食い違わないと確かめたのは、自分の操作の結果だけ。
- **処理を途中で止めることはできない。** 届いた実行は最後まで進む。長い処理を途中でやめるには、保存先の側で止めて元に戻す仕組みが要る。
- **フォーカスが失われる。** 022 の行き先の state を組み合わせる必要がある。
- **タブを閉じると、`sessionStorage` が消える。** 結果を確かめるボタンも出ない。次に開くと、保存先にあるタスクが出るだけになる。

オーナーの指摘：まだありません。
