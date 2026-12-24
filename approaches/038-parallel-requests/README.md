# 038 返事を待つ操作を並べ、重ならない枝を同時に進める

## 狙い

返事を待つ操作のパーツを同時に待つ数だけ並べ、対象の枝が重なる操作だけを始める前に止め、返事に付いた版の番号で古いタスクを捨てるアーキテクチャです。

- **構成**：035 の `remote-action` を1文字も直さずに3つ並べる。空いているものに割り当てる `parallel-actions`、重なる枝を止める `locked-branches`、新しい版だけを残す `newest-value`、カードのボタンを囲む `LockedButtons` の4個を足す
- **状態の持ち方**：タスクの正本は保存先。手元の store は、受け取った中でいちばん新しい版のタスクの全件を持つ。操作の状態は、`remote-action` が1つずつ別の store に持つ。止める枝は、待っている操作から計算する派生状態
- **データフロー**：UI → `locked-branches` → `parallel-actions` → 空いている `remote-action` → 保存先 → 版の付いた返事 → `newest-value` → 派生状態 → Props → UI
- **依存の向き**：パーツどうしは import しない。`remote-action` は、ほかにも操作があることを知らない。同時に待てる数は `assemble.ts` だけが知っている
- **トレードオフ**：待つ間も、重ならない枝を動かせる。返事の順番が入れかわっても、画面は古い版に戻らない。一方、保存先にタスク全体の版の番号が要り、返事のたびに全件を受け取る。下の作業の返事を待つ間は、その上位のタスクを動かせない

## 全体の形

```mermaid
flowchart LR
  B["Board"] -->|onMove| L["locked-branches<br/>重なる頼みを止める"]
  L -->|start| P["parallel-actions<br/>空いているものに割り当てる"]
  P -->|start| R1["remote-action 1"]
  P -->|start| R2["remote-action 2"]
  P -->|start| R3["remote-action 3"]
  R1 & R2 & R3 <-->|"send ⇄ 版の付いた返事"| S[("保存先")]
  R1 & R2 & R3 -->|save| N["newest-value<br/>新しい版だけを残す"]
  N -->|tasks| D["件数・サマリー・列の計算"] -->|Props| B
  P -->|waiting| L
  L -->|locked| K["LockedButtons"] -->|"fieldset disabled"| B
```

後に頼んだ操作の返事が、先に届いたときの流れです。

```mermaid
sequenceDiagram
  participant A as remote-action 1
  participant B as remote-action 2
  participant S as 保存先
  participant N as newest-value
  A->>S: 移行を「終わった」へ
  Note over S: 版 2
  B->>S: 照合を「終わった」へ
  Note over S: 版 3（移行の結果も入っている）
  S-->>B: 版 3 のタスク、done
  B->>N: save（版 3）→ 画面に出す
  S-->>A: 版 2 のタスク、done
  A->>N: save（版 2）→ 捨てる
  Note over A: 結果の done は受け取る
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. 重なるのは、対象そのもの・その先祖・その子孫。どれかの返事を待つ間は、始めない。結果が分からない間も同じ。
3. 重ならない枝の操作は、変える作業が別々なので、保存先に届く順番が入れかわっても、最後の結果は変わらない。
4. 返事の「結果」と「タスク」は別に扱う。結果は必ず受け取り、タスクは手元より新しい版だけを受け取る。
5. 版は、タスクが変わるたびに保存先が1つ進める。手元では作らない。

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

16個です。4個（83行）を足し、`Board` を6行直しました。残りの11個は、035 か 001 のままです。

| 足したパーツ | 行数 | 受け取るもの | 戻り値・すること |
| --- | --- | --- | --- |
| `parallel-actions` 操作の割り当て | 26 | `slots`（`remote-action` の配列） | `waiting`、`full`、`start` |
| `locked-branches` 重なる操作を止める | 30 | `items`、`waiting`、`start` | `locked`、止めてから呼ぶ `start` |
| `newest-value` 新しい版だけを残す | 13 | `first`（版の付いた値） | `value`、`save` |
| `LockedButtons` カードのボタンを囲む | 14 | `id`、`locked`、`children` | （UI） |

### 足したパーツ

**`parts/parallel-actions.ts`**

```ts
import { derive, type Value } from '../library/value'

type Slot<Request> = {
  operation: Value<{ step: 'idle' } | { step: 'waiting' | 'unknown' | 'settled'; request: Request }>
  busy: Value<boolean>
  start: (request: Request) => void
}

/** 1つずつ待つ操作を並べ、空いているものに頼みを割り当てる。 */
export const parallelActions = <Request>({ slots }: { slots: Slot<Request>[] }) => {
  const waiting = derive(slots.map((slot) => slot.operation), (...all) =>
    all.flatMap((now) => (now.step === 'waiting' || now.step === 'unknown' ? [now.request] : [])),
  )
  const full = derive([waiting], (now) => now.length === slots.length)
  // 最後に使ったものほど後ろに並べる
  let turn = slots
  const start = (request: Request) => {
    // 結果を出しているものは、なるべく残す
    const free =
      turn.find((slot) => slot.operation.getState().step === 'idle') ?? turn.find((slot) => !slot.busy.getState())
    if (!free) return
    turn = [...turn.filter((slot) => slot !== free), free]
    free.start(request)
  }
  return { waiting, full, start }
}
```

- **`remote-action` の中身は知りません。** 要るのは `operation` の `step` と `request`、`busy`、`start` だけです。
- **結果を出しているものは、なるべく後で使います。** 先に閉じたものを使い、なければ、使ってからいちばん長くたったものを使います。

**`parts/locked-branches.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Needs<Request> = { items: Value<Item[]>; waiting: Value<Request[]>; start: (request: Request) => void }

/** 返事を待っている操作と対象が重なる頼みを止める。重なるのは、対象そのものと、その先祖と子孫。 */
export const lockedBranches = <Request extends { id: string }>({ items, waiting, start }: Needs<Request>) => {
  /** 止めているタスクの id と、待っている対象の名前。 */
  const locked = derive([items, waiting], (all, requests) => {
    const byId = new Map(all.map((t) => [t.id, t]))
    const names = new Map<string, string[]>()
    const lock = (id: string, name: string) => names.set(id, [...(names.get(id) ?? []), name])
    for (const { id } of requests) {
      const target = byId.get(id)
      if (!target) continue
      const branch = new Set([id])
      // 親は子より前に並んでいる
      for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
      for (let t = target; t.parentId !== null; t = byId.get(t.parentId)!) branch.add(t.parentId)
      for (const one of branch) lock(one, target.title)
    }
    return names
  })
  return {
    locked,
    start: (request: Request) => {
      if (!locked.getState().has(request.id)) start(request)
    },
  }
}
```

- **`start` を受け取り、確認を足した `start` を返します。** ボタンが無効になる前に2回押されても、2回目は始まりません。画面で止める条件と、始める前に止める条件が、同じ `locked` を使うのでずれません。

**`parts/newest-value.ts`**

```ts
import { derive, state } from '../library/value'

type Versioned<T> = { version: number; state: T }

/** いちばん新しい版だけを持つ。遅れて届いた古い版は捨てる。 */
export const newestValue = <T>({ first }: { first: Versioned<T> }) => {
  const { value: newest, set } = state(first)
  const value = derive([newest], (now) => now.state)
  const save = (next: Versioned<T>) => {
    if (next.version > newest.getState().version) set(next)
  }
  return { value, save }
}
```

**`parts/LockedButtons.tsx`**

```tsx
import type { ReactNode } from 'react'

type Props = { id: string; locked: Map<string, string[]>; children: ReactNode }

/** 止めているカードのボタンだけを押せなくし、何を待っているかを出す。中のカードは止めない。 */
export const LockedButtons = ({ id, locked, children }: Props) => {
  const names = locked.get(id)
  return (
    <fieldset disabled={names !== undefined} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
      {children}
      {names && <small>{names.map((name) => `「${name}」`).join('')}の返事を待っています</small>}
    </fieldset>
  )
}
```

### 直したパーツ

**`parts/Board.tsx`** 001 に `Buttons` を足した

```tsx
import type { ComponentType, ReactNode } from 'react'

type Card = { id: string; title: string; note: string; upper: boolean }
type Column<Id extends string> = { id: Id; label: string; cards: Card[] }
type Props<Id extends string> = {
  rootId: string
  columnsOf: (rootId: string) => Column<Id>[]
  onMove: (cardId: string, to: Id) => void
  /** 上位のカードの中に出すもの。渡さなければ何も出ない。 */
  Inside?: ComponentType<{ rootId: string }>
  /** カードのボタンを囲むコンポーネント。 */
  Buttons: ComponentType<{ id: string; children: ReactNode }>
}

export const Board = <Id extends string>({ rootId, columnsOf, onMove, Inside, Buttons }: Props<Id>) => {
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
              <Buttons id={card.id}>
                {columns
                  .filter((to) => to.id !== column.id)
                  .map((to) => (
                    <button key={to.id} aria-label={`${card.title}を${to.label}へ`} onClick={() => onMove(card.id, to.id)}>
                      {to.label}へ
                    </button>
                  ))}
              </Buttons>
              {card.upper && Inside && <Inside rootId={card.id} />}
            </article>
          ))}
        </section>
      ))}
    </div>
  )
}
```

カードの全体を `<fieldset disabled>` で囲むと、先祖のカードを止めたときに、中の関係のないカードまで押せなくなります。そのため、囲む範囲をカードのボタンだけにしました。

### 035 のままのパーツ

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

`remote-action` を `SLOTS` の数だけ作り、`OperationBar` も同じ数だけ重ねます。同時に待てる数を変えるには、`SLOTS` だけを直します。

**`assemble.ts`**

```ts
import type { ComponentType } from 'react'
import { createApp } from './library/app'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { LockedButtons } from './parts/LockedButtons'
import { lockedBranches } from './parts/locked-branches'
import { LockWhile } from './parts/LockWhile'
import { moveLabel } from './parts/move-label'
import { newestValue } from './parts/newest-value'
import { OperationBar } from './parts/OperationBar'
import { parallelActions } from './parts/parallel-actions'
import { remoteAction } from './parts/remote-action'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
export type Move = { id: string; to: Task['status'] }
/** 保存先のタスクの全件と、その版。版は、タスクが変わるたびに1つ進む。 */
export type Versioned = { version: number; state: Task[] }
type Send = Parameters<typeof remoteAction<Move, Versioned, string>>[0]['send']
type Store = Pick<Storage, 'getItem' | 'setItem'>
type Outside = {
  /** 保存先から読み込んだタスク。 */
  first: Versioned
  send: Send
  timeout: number
  storage: Store
  /** タブごとの保存場所。返事を待っている操作を入れる。 */
  session: Store
}

/** 同時に待てる操作の数だけ並べる。 */
const SLOTS = ['操作1', '操作2', '操作3']

export const assemble = ({ first, send, timeout, storage, session }: Outside) => {
  const app = createApp()

  // 状態。タスクは手元では更新せず、保存先の返事で置きかえる
  const tasks = app.use('受け取ったタスク', newestValue<Task[]>, { first })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first.state[0]!.id, storage })

  // 返事を待つ操作
  const slots = SLOTS.map((name) =>
    app.use(name, remoteAction<Move, Versioned, string>, { send, save: tasks.save, timeout, key: name, storage: session }),
  )
  const parallel = app.use('操作の割り当て', parallelActions<Move>, { slots })
  const moving = app.use('重なる操作を止める', lockedBranches<Move>, {
    items: tasks.value, waiting: parallel.waiting, start: parallel.start,
  })
  const onMove = (id: string, to: Task['status']) => moving.start({ id, to })

  // 計算
  const { labelOf } = app.use('操作の文', moveLabel, { items: tasks.value })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // UI
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const Buttons = app.show('カードのボタン', LockedButtons, { locked: moving.locked })
  const Inside = app.show('内側のボード', Board<Task['status']>, { columnsOf, onMove, Buttons })
  const Outside = app.show('外側のボード', Board<Task['status']>, {
    columnsOf, onMove, Buttons, rootId: picked.value, Inside,
  })
  const Locked = app.show('空きがなければ押せなくする', LockWhile, { busy: parallel.full, Body: Outside })
  // 操作ごとの状態を、ボードの上に重ねる
  const Main = slots.reduceRight<ComponentType>(
    (Body, slot, i) =>
      app.show(`${SLOTS[i]}の状態`, OperationBar<Move>, {
        operation: slot.operation, labelOf, onRetry: slot.retry, onCancel: slot.cancel, onClose: slot.close, Body,
      }),
    Locked,
  )
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right: Main })

  return { Screen, diagram: app.diagram }
}
```

**`fake-server.ts`** 035 の偽の保存先に、版の番号を足した。本番では使わない

```ts
import type { Move, Task, Versioned } from './assemble'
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
  const read = (): { version: number; tasks: Task[]; decided: Record<string, Outcome> } =>
    JSON.parse(storage.getItem('server') ?? 'null') ?? { version: 1, tasks: first, decided: {} }

  /** 1つの id の結果は、最初に届いた頼みで決め、後から変えない。 */
  const decide = ({ id, request, asked }: Order): { state: Versioned; outcome: Outcome } => {
    const { version, tasks, decided } = read()
    const before = decided[id]
    if (before) return { state: { version, state: tasks }, outcome: before }
    const { value: next, set } = state(tasks)
    if (asked === 'run') moveBranch({ items: next, save: set }).move(request.id, request.to)
    const why = check(next.getState())
    const outcome: Outcome =
      asked === 'cancel' ? { type: 'cancelled' } : why === undefined ? { type: 'done' } : { type: 'refused', why }
    // タスクを変えたときだけ、版を1つ進める
    const after = outcome.type === 'done' ? { version: version + 1, tasks: next.getState() } : { version, tasks }
    storage.setItem('server', JSON.stringify({ ...after, decided: { ...decided, [id]: outcome } }))
    return { state: { version: after.version, state: after.tasks }, outcome }
  }

  return {
    load: (): Versioned => {
      const { version, tasks } = read()
      return { version, state: tasks }
    },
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

**`main.tsx`** 遅らせるのは返事だけ。時間を選び直してから次の操作をすると、返事の順番が入れかわる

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
    // 返事だけを遅らせる。選び直してから次の操作をすると、返事の順番が入れかわる
    await new Promise((resolve) => setTimeout(resolve, way === 'there' ? 100 : network.delay))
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
      返事が遅れる時間{' '}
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

検証したのは、複数の操作を同時に待ち、返事の順番が入れかわっても、画面が正しいままかです。結果は、**正しいままでした。`remote-action` は1文字も直さずに済みました。ただし、版の番号と、重なる枝を止めることの両方が要ります**。

`node scripts/try-approach.mjs approaches/038-parallel-requests /tmp/try` で、このファイルのコードを取り出し、型の確認・下の9つのテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 返事の受け取り方を、4つで比べる

本物の `remote-action` を3つ並べ、返事の中身と受け取り方だけを変えました。通信の行きと帰りを、それぞれ0〜4秒の不規則な時間だけ遅らせ、10回に1回失敗させます。移す・やめる・やり直すを不規則に行う操作を、1,000通りずつ動かしました。重なる枝は、どの形でも止めています。返事は、どの形でも約13,000回です。

| | 届いた順に上書きする | 版で古い返事を捨てる（この案） | 対象の枝のタスクだけを返す | 対象の枝のタスクを、タスクごとの版と一緒に返す |
| --- | --- | --- | --- | --- |
| 画面が古いタスクに戻った返事 | 587回 | **0回** | 0回 | 0回 |
| 最後まで、画面と保存先が食い違ったまま | 45通り | **0通り** | 0通り | 0通り |
| 保存先に一度もなかった状態の組み合わせが出た返事 | 0回 | **0回** | 1,843回 | 1,843回 |
| 同じ。ほかの人も更新するとき | 0回 | **0回** | 6,172回 | 6,172回 |
| 保存先に要るもの | — | 全体の版 | 変えたタスクの一覧 | タスクごとの版 |

- **枝だけを返す形でも、古いタスクには戻らない。** 重なる枝を止めているので、同じタスクを変える返事を2つ同時に待つことがないため。タスクごとの版を付けても、結果は同じだった。
- **枝だけを返す形では、サマリーの件数が、保存先になかった値になることがある。** 先に反映された操作の結果が届く前に、後の操作の結果だけが出るため。ほかの人の更新は、自分がその枝を操作するまで出ない。
- **この案では、画面の件数は、いつでも保存先のどれかの版と合う。** いちばん新しい版と合うのは、待っている操作がなく、ほかの人が更新していないとき。

代わりに、返事は大きくなります。不規則な木を作り、JSON の大きさを測りました。

| タスク | 全件の返事 | 対象の枝だけの返事（上位のタスクの中央値） |
| --- | --- | --- |
| 1,000件 | 77 KB | 0.2 KB |
| 11,020件 | 888 KB | 0.2 KB |

### 重なる操作の止め方を、3つで比べる

同じ不規則な操作で、版を使う形のまま、止め方だけを変えました。

| | 止めない | 同じタスクだけ止める | 枝で止める（この案） |
| --- | --- | --- | --- |
| 押した順に反映した結果と違った | 295通り | 240通り | **0通り** |
| 押した操作のうち、始まったもの | 73% | 67% | 56% |
| 上位のタスクの操作のうち、始まったもの | 73% | 68% | 41% |

- **版の番号だけでは足りない。** 版は、保存先と画面を合わせる。押した順と違う順番で保存先に届いたことは、版では分からない。
- **止まりやすいのは上位のタスク。** 下のどれか1つの返事を待つだけで止まる。

同時に待てる数も変えました（枝で止める形）。

| 同時に待てる数 | 1（035 と同じ） | 2 | 3（この案） | 5 |
| --- | --- | --- | --- | --- |
| 押した操作のうち、始まったもの | 35% | 51% | 56% | 56% |
| 上位のタスクの操作のうち、始まったもの | 35% | 43% | 41% | 39% |

11件の小さい例では、3つより増やしても、始まる操作は増えませんでした。枝の重なりで止まるほうが多いためです。大きい木での値は測っていません。

### 画面で動かす

Chromium（ヘッドレス）で動かしました。コンソールにエラーは出ませんでした。

- サマリーで別の枝を選びながら、2つの階層で1つずつ操作し、返事の順番を入れかえた。後の操作の返事で両方のカードが動き、先の返事が届いても戻らなかった。
- 1つだけ時間切れになっても、ほかの枝は動かせた。やり直すと、その操作の結果だけが変わった。
- 2つを待つ間に読み込み直し、それぞれやり直すと、1つは「断られました」、もう1つは「保存しました」になった。
- 3つのページで、返事が遅れる時間を変えながら、押せるボタンを合わせて168回不規則に押した。返事が落ち着くたびにサマリーの件数を保存先と比べ、違いは0だった。

作りながら分かったこと：

- **待っている操作の結果が、先に画面に出る。** 後の操作の返事に、先の操作の結果も入っているため。操作の状態は「保存しています…」なのに、カードはもう「終わった」にある。間違いではないが、ちぐはぐに見える。
- **止める枝の計算は軽い。** 3つの操作を待つとき、1,000件で約0.1ミリ秒、11,020件で約1.5ミリ秒（Node.js、中央値）。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Move, type Task, type Versioned } from './assemble'
import { example } from './example'
import { createFakeServer } from './fake-server'
import { createApp } from './library/app'
import { state } from './library/value'
import { LockedButtons } from './parts/LockedButtons'
import { lockedBranches } from './parts/locked-branches'
import { moveBranch } from './parts/move-branch'
import { newestValue } from './parts/newest-value'
import { parallelActions } from './parts/parallel-actions'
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
const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms))

/** 時間切れは5秒。頼みはすぐ届き、返事だけが network.back ミリ秒遅れる。 */
const open = () => {
  const network = { back: 1000 }
  const storage = memory()
  const session = memory()
  const server = createFakeServer({
    first: example, check, storage, hop: (way) => sleep(way === 'there' ? 0 : network.back),
  })
  const show = () => {
    const { Screen } = assemble({ first: server.load(), send: server.send, timeout: 5000, storage, session })
    render(<Screen />)
  }
  show()
  const reload = () => {
    cleanup()
    show()
  }
  const saved = (id: string) => server.load().state.find((t) => t.id === id)!.status
  return { network, reload, saved }
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const press = (name: string) => fireEvent.click(button(name))
const says = () => screen.getAllByRole('status').map((one) => one.textContent)
const bar = (i: number) => within(screen.getAllByRole('status')[i]!.parentElement!)
const card = (title: string) => screen.getByRole('article', { name: title })
const columnOf = (title: string) => card(title).closest('section')?.ariaLabel
const locked = (name: string) => button(name).matches(':disabled')

const MOVE = '古いデータの移行を終わったへ'
const LABEL = '「古いデータの移行」を「終わった」へ移す操作'
const GUIDE = '利用者への案内を終わったへ'
const GUIDE_LABEL = '「利用者への案内」を「終わった」へ移す操作'

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(16)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('別の枝の操作を同時に待ち、返事の順番が入れかわっても、古いタスクに戻らない', async () => {
  const { network, saved } = open()
  network.back = 3000
  press(MOVE)
  await pass(0)
  network.back = 1000
  press(GUIDE)
  expect(says()).toEqual([`${LABEL}を保存しています…`, `${GUIDE_LABEL}を保存しています…`, ''])
  await pass(1000)
  // 後の操作の返事が先に届く。その版には、先の操作の結果も入っている
  expect(says()).toEqual([`${LABEL}を保存しています…`, `${GUIDE_LABEL}を保存しました。`, ''])
  expect([columnOf('古いデータの移行'), columnOf('利用者への案内')]).toEqual(['終わった', '終わった'])
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 5 / 7')
  await pass(2000)
  // 先の操作の返事は古い版なので、結果だけを受け取る
  expect(says()[0]).toBe(`${LABEL}を保存しました。`)
  expect(columnOf('利用者への案内')).toBe('終わった')
  expect([saved('t9'), saved('t11')]).toEqual(['done', 'done'])
})

test('待っている対象と、その先祖と子孫だけを押せなくし、理由を出す', async () => {
  open()
  press('入力の確認を終わったへ')
  expect(card('入力の確認').querySelector('small')?.textContent).toBe('「入力の確認」の返事を待っています')
  expect(['受注の受付を終わったへ', '入力の確認を終わったへ'].map(locked)).toEqual([true, true])
  expect(['画面の設計を進行中へ', MOVE, '取引先の移行を終わったへ', GUIDE].map(locked)).toEqual([false, false, false, false])
  // 別の枝を選んで先祖が画面から消えても、止めたままにする
  fireEvent.click(branch(/^入力の確認/))
  expect(locked('在庫との照合を終わったへ')).toBe(true)
  await pass(1000)
  // 断られたときも、止めたカードはまた動かせる
  expect(says()[0]).toBe('「入力の確認」を「終わった」へ移す操作は、断られました。審査が済んでいません。')
  expect(locked('在庫との照合を終わったへ')).toBe(false)
})

test('2つの操作の先祖では両方の名前を出す。続けて2回押しても、1回しか頼まない', () => {
  open()
  const twice = button('取引先の移行を終わったへ')
  act(() => {
    twice.click()
    twice.click()
  })
  expect(says()[1]).toBe('')
  press('受注の移行を終わったへ')
  expect(card('古いデータの移行').querySelector('fieldset > small')?.textContent).toBe(
    '「取引先の移行」「受注の移行」の返事を待っています',
  )
})

test('空きがなくなると、ボードの全部を押せなくする。結果の決まったものから、次の操作に使う', async () => {
  const { network } = open()
  network.back = 4000
  press('取引先の移行を終わったへ')
  await pass(0)
  network.back = 1000
  press('受注の移行を終わったへ')
  await pass(0)
  expect(locked(GUIDE)).toBe(false)
  press('画面の設計を進行中へ')
  expect(locked(GUIDE)).toBe(true)
  await pass(1000)
  expect(locked(GUIDE)).toBe(false)
  // 空いている2つのうち、使ってから長くたったほうを使う
  press(GUIDE)
  expect(says()[1]).toBe(`${GUIDE_LABEL}を保存しています…`)
  await pass(1000)
  press('画面の設計を終わったへ')
  await pass(1000)
  expect(says().slice(1)).toEqual([
    `${GUIDE_LABEL}を保存しました。`,
    '「画面の設計」を「終わった」へ移す操作を保存しました。',
  ])
  // 閉じたものがあれば、結果を出しているものより先に使う
  fireEvent.click(bar(2).getByRole('button', { name: '閉じる' }))
  press('画面の設計を進行中へ')
  expect(says()[1]).toBe(`${GUIDE_LABEL}を保存しました。`)
  expect(says()[2]).toBe('「画面の設計」を「進行中」へ移す操作を保存しています…')
})

test('時間切れ・取りやめ・やり直しは、操作ごとに別々に動く', async () => {
  const { network, saved } = open()
  network.back = 20000
  press(MOVE)
  await pass(0)
  network.back = 3000
  press(GUIDE)
  fireEvent.click(bar(1).getByRole('button', { name: 'やめる' }))
  await pass(5000)
  expect(says().slice(0, 2)).toEqual([
    `${LABEL}の結果を確かめられていません。保存されたかもしれません。`,
    `${GUIDE_LABEL}は、取りやめる前に保存されていました。`,
  ])
  // 1つの結果が分からなくても、ほかの枝は動かせる
  expect([locked('古いデータの移行を進行中へ'), locked('画面の設計を進行中へ')]).toEqual([true, false])
  fireEvent.click(bar(0).getByRole('button', { name: 'もう一度送る' }))
  await pass(3000)
  expect(says()[0]).toBe(`${LABEL}を保存しました。`)
  expect(saved('t10')).toBe('done')
})

test('待つ間に読み込み直しても、操作ごとに続きから結果を確かめられる', async () => {
  const { reload } = open()
  press(MOVE)
  press(GUIDE)
  reload()
  expect(says().map((text) => text?.includes('確かめられていません'))).toEqual([true, true, false])
  expect([locked(GUIDE), locked('画面の設計を進行中へ')]).toEqual([true, false])
  fireEvent.click(bar(1).getByRole('button', { name: 'もう一度送る' }))
  await pass(1000)
  expect(says().slice(0, 2)).toEqual([
    `${LABEL}の結果を確かめられていません。保存されたかもしれません。`,
    `${GUIDE_LABEL}を保存しました。`,
  ])
  expect(locked(GUIDE.replace('終わった', '進行中'))).toBe(false)
})

const makeRandom = (seed: number) => (n: number) => (seed = (seed * 48271) % 2147483647) % n

test('遅れ・失敗・取りやめ・ほかの人の更新を不規則に起こしても、画面は古い版に戻らず、押した順の結果になる', async () => {
  const seen = { together: 0, stale: 0, cancelled: 0, unknown: 0, stopped: 0, others: 0 }
  // ほかの人は「利用者への案内」だけを動かし、自分はそれを含む枝を動かさない
  const mine = example.filter((t) => t.id !== 't1' && t.id !== 't11')
  for (let seed = 1; seed <= 300; seed++) {
    const random = makeRandom(seed * 7919)
    const hop = async () => {
      await sleep(random(9000))
      if (!random(6)) throw new Error('つながらない')
    }
    const server = createFakeServer({ first: example, check: () => undefined, storage: memory(), hop })
    const tasks = newestValue<Task[]>({ first: server.load() })
    let newest = server.load()
    const save = (next: Versioned) => {
      if (next.version < newest.version) seen.stale++
      else newest = next
      tasks.save(next)
    }
    const session = memory()
    const slots = ['1', '2', '3'].map((key) =>
      remoteAction<Move, Versioned, string>({ send: server.send, save, timeout: 5000, key, storage: session }),
    )
    const parallel = parallelActions<Move>({ slots })
    const { start } = lockedBranches<Move>({ items: tasks.value, waiting: parallel.waiting, start: parallel.start })
    const pressed = new Map<string, Move>()
    const cancelled = new Set<string>()
    for (const slot of slots) {
      slot.operation.subscribe((now) => {
        if (now.step === 'unknown') seen.unknown++
        if (now.step === 'waiting') pressed.set(now.id, now.request)
        if (now.step === 'settled' && now.outcome.type === 'cancelled') cancelled.add(now.id)
      })
    }
    for (let step = 0; step < 40; step++) {
      const slot = slots[random(3)]!
      const to = (['todo', 'doing', 'done'] as const)[random(3)]!
      const kind = random(12)
      if (kind < 7) {
        const before = pressed.size
        start({ id: mine[random(mine.length)]!.id, to })
        if (pressed.size === before) seen.stopped++
      } else if (kind < 8) slot.cancel()
      else if (kind < 10) slot.retry()
      else {
        seen.others++
        const order = { id: `ほかの人 ${step}`, request: { id: 't11', to }, asked: 'run' as const }
        server.send(order, new AbortController().signal).catch(() => {})
      }
      if (parallel.waiting.getState().length > 1) seen.together++
      await vi.advanceTimersByTimeAsync(random(3000))
      expect(tasks.value.getState()).toEqual(newest.state)
    }
    while (parallel.waiting.getState().length) {
      slots.forEach((slot) => slot.retry())
      await vi.advanceTimersByTimeAsync(5000)
    }
    await vi.advanceTimersByTimeAsync(20000)
    const inOrder = state(example)
    const { move } = moveBranch({ items: inOrder.value, save: inOrder.set })
    for (const [id, request] of pressed) if (!cancelled.has(id)) move(request.id, request.to)
    seen.cancelled += cancelled.size
    const own = (all: Task[]) => all.filter((t) => t.id !== 't11')
    expect(own(tasks.value.getState())).toEqual(own(inOrder.value.getState()))
    expect(own(server.load().state)).toEqual(own(inOrder.value.getState()))
  }
  expect(Math.min(...Object.values(seen))).toBeGreaterThan(100)
})

test('つなぎ間違いは、型エラーになる', () => {
  const app = createApp()
  const { send } = createFakeServer({ first: example, check, storage: memory(), hop: async () => {} })
  const needs = { send, timeout: 1, key: 'k', storage: memory() }
  // @ts-expect-error 版の付いた返事を、版のない store には入れられない
  void (() => remoteAction<Move, Versioned, string>({ ...needs, save: state(example).set }))
  // @ts-expect-error 版のないタスクからは始められない
  void (() => newestValue<Task[]>({ first: example }))
  // @ts-expect-error 対象の id がない頼みは、重なりを調べられない
  void (() => lockedBranches<string>)
  // @ts-expect-error 文字の一覧は、止めているタスクではない
  void (() => app.show('ボタン', LockedButtons, { locked: ['t1'] }))
})
```

守りを1つずつ外すと、テストが失敗することも確かめました。版を見ずに入れる・分からない操作を待っていないとみなす・空きがないことを知らせない・使った順を覚えない・閉じたものを先に使わない・空いていないものに割り当てる・いつも1つ目に割り当てる・子孫を止めない・先祖を止めない・対象そのものを止めない・重なる頼みも始める・ボタンを無効にしない・理由を出さない・理由の名前を1つだけにする・3つが同じキーに保存する・空きがなくても押せる・重なりの確認を通さずにつなぐ・「やめる」「もう一度送る」「閉じる」をそれぞれ1つ目につなぐ・保存先が版を進めない、の21通りです。

## ほかの方式との違い

| | [013 楽観的更新](../013-optimistic-updates/README.md) | [035 返事を待つ操作](../035-cancellable-requests/README.md) | 038 この案 |
| --- | --- | --- | --- |
| 画面が変わるとき | 押してすぐ | 結果が決まった後 | 結果が決まった後か、ほかの操作の返事が届いたとき |
| 送り方 | キューから1件ずつ順に | 1度に1つだけ | 重ならない枝を、3つまで同時に |
| 待つ間に動かせるもの | 全部 | なし | 重ならない枝 |
| 古い返事 | 1件ずつなので起きない | 1つずつなので起きない | 版の番号で捨てる |
| 保存先に要るもの | 二重の反映を防ぐ仕組み | ID ごとの結果の記録 | ID ごとの結果の記録と、全体の版 |

## 弱い点とオーナーの指摘

弱い点：

- **上位のタスクほど動かせない。** 下の作業の返事を1つ待つだけで、先祖が全部止まる。最上位は、どの操作を待つ間も動かせない。押した操作を覚えておき、返事が届いたら始める仕組みはない。
- **返事のたびに全件を受け取る。** 11,020件では1回に約888 KB（圧縮なし）。手元の版より後の変更だけを返してもらえば減らせる見込みだが、試していない。
- **待っている操作の表示と、カードの位置がずれて見えることがある。** ほかの操作の返事で、結果が先に画面に出るため。
- **止めるのは、自分のタブの操作だけ。** ほかの人やほかのタブが同じ枝を同時に動かすと、保存先に後から届いたほうが残る。
- **重ならないと言えるのは、変える作業が枝の中だけの操作。** 別の親への移動や、枝の外の条件で断る操作では、届く順番で結果が変わる見込み。
- **操作の状態の場所を、いつも3つ分取る。** 何も待っていないときも、ボードの上が空く。
- **返事が届くたびに、全部のカードのボタンが再レンダリングされる見込み。** 止めているタスクの一覧を、1つの `Map` で渡しているため。028 の、ID ごとに購読する仕組みを使えば減らせる。
- **依存関係の図に、`remote-action` から `parallel-actions` への線が出ない。** 共通ライブラリは、配列に入れて渡した値の出どころを記録しない。
- **035 の弱い点のうち、残るもの。** 保存先の記録が増え続けることと、押したボタンが無効になってフォーカスが失われることは、変わらない。

オーナーの指摘：まだありません。
