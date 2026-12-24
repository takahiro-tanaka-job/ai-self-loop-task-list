# 041 枝が重なる操作を、始める前のキューに並べて順に始める

## 狙い

保存先に頼む前の操作をキューに入れ、先に頼んだ操作と枝が重ならなくなったものから自動で始めるアーキテクチャです。

- **構成**：038 の、並べた `remote-action` の手前に `request-queue` を置く。ほかに、枝の重なりを調べる `branch-overlap`、断られた操作を残す `refused-log`、キューと断られた操作を出す UI 3個を足し、038 の、操作を止めるパーツ3個は外す
- **状態の持ち方**：タスクの正本は、038 と同じく保存先。始める前の操作だけを、頼んだ順の配列として手元の store に持ち、`sessionStorage` に保存する。何を待っているかは、配列と返事を待っている操作から計算する派生状態
- **データフロー**：UI → `request-queue`（重なりがなくなるまで待つ）→ `parallel-actions` → 空いている `remote-action` → 保存先 → 返事 → 待っている操作が減る → `request-queue` が次を始める
- **依存の向き**：パーツどうしは import しない。`request-queue` は、木も保存先も知らず、重なりを調べる関数を引数で受け取る。`remote-action` は、キューがあることを知らない
- **トレードオフ**：下の作業の返事を待っている間も、上位の操作を頼んでおける。押した順の結果になり、読み込み直しても残る。一方、頼んだ操作が画面に出るまで待つ。前の操作の結果が分からないままだと、重なる操作は始まらない

## 全体の形

```mermaid
flowchart LR
  B["Board"] -->|"onMove（add）"| Q["request-queue<br/>頼んだ順の配列"]
  O["branch-overlap"] -->|overlaps| Q
  Q -->|start| P["parallel-actions"]
  P -->|start| R["remote-action × 3"]
  R <-->|"send ⇄ 版の付いた返事"| S[("保存先")]
  P -->|"waiting・full"| Q
  R -->|save| N["newest-value"] -->|tasks| D["件数・サマリー・列の計算"] -->|Props| B
  N -->|tasks| O
  R -->|operation| L["refused-log"] -->|refused| RL["RefusedList"]
  Q -->|queued| QL["QueueList・QueuedButtons"]
```

「取引先の移行」の返事を待つ間に、その親と、もう1つの子を頼んだときの流れです。

```mermaid
sequenceDiagram
  participant U as 利用者
  participant Q as request-queue
  participant R as remote-action
  U->>Q: ① 取引先の移行を「終わった」へ
  Q->>R: ① を始める
  U->>Q: ② 古いデータの移行を「終わった」へ
  Note over Q: ② は ① と重なるので待つ
  U->>Q: ③ 受注の移行を「進行中」へ
  Note over Q: ③ は ① とは重ならないが、<br/>先に頼んだ ② と重なるので待つ
  R-->>Q: ① が終わった
  Q->>R: ② を始める
  R-->>Q: ② が終わった
  Q->>R: ③ を始める
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. 重なるのは、対象が同じか、片方がもう片方の先祖のとき（038 と同じ）。
3. 操作は、返事を待っている操作とも、**自分より先に頼んだ、まだ始めていない操作とも**重ならなくなったら始める。重ならない操作は、先に始めてよい。
4. 前の操作が、保存された・断られた・取りやめたのどれでも、次を始める。結果が分からない間は始めない。
5. 始める前の操作は、保存先に頼まずに取りやめられる。始めた後は、035 の取りやめを使う。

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

19個です。6個（178行）を足し、`parallel-actions` を2行直しました。残りの12個は 038 のままです。038 の `locked-branches`・`LockedButtons`・`LockWhile` は使いません。

| 足したパーツ | 行数 | 受け取るもの | 戻り値・すること |
| --- | --- | --- | --- |
| `request-queue` 頼んだ順に始める | 51 | `entries`、`save`、`running`、`full`、`start`、`overlaps` | `queued`（待つ理由の付いた一覧）、`add`、`remove` |
| `branch-overlap` 枝の重なりを調べる | 17 | `items` | `overlaps`（2つの対象を受け取る関数） |
| `refused-log` 断られた操作を残す | 23 | `operations`（`remote-action` の状態の配列） | `refused`、`close` |
| `QueueList` キューの一覧 | 34 | `queued`、`labelOf`、`onRemove`、`Body` | （UI） |
| `QueuedButtons` カードのボタンを囲む | 24 | `id`、`queued`、`labelOf`、`children` | （UI） |
| `RefusedList` 断られた操作の一覧 | 29 | `refused`、`labelOf`、`onClose`、`Body` | （UI） |

### 足したパーツ

**`parts/request-queue.ts`**

```ts
import { derive, type Value } from '../library/value'

type Entry<Request> = { id: string; request: Request }
type Needs<Request> = {
  entries: Value<Entry<Request>[]>
  save: (next: Entry<Request>[]) => void
  /** 返事を待っている操作。 */
  running: Value<{ request: Request; asked: 'run' | 'cancel' }[]>
  full: Value<boolean>
  start: (request: Request) => void
  overlaps: Value<(a: Request, b: Request) => boolean>
}

/** 操作を頼んだ順に並べ、先に頼んだ操作と重ならなくなったものから始める。 */
export const requestQueue = <Request>({ entries, save, running, full, start, overlaps }: Needs<Request>) => {
  /** 始める前の操作と、それぞれが終わるのを待っている操作（after）。 */
  const queued = derive([entries, running, overlaps], (all, now, overlap) => {
    const earlier = now.map((one) => one.request)
    return all.map(({ id, request }) => {
      const after = earlier.filter((one) => overlap(one, request))
      // まだ始めていない操作も、後から頼んだ重なる操作には追い越させない
      earlier.push(request)
      return { id, request, after }
    })
  })
  const remove = (id: string) => save(entries.getState().filter((one) => one.id !== id))
  const startReady = () => {
    const next = queued.getState().find((one) => one.after.length === 0)
    if (full.getState() || !next) return
    start(next.request)
    // 並びが変わるので、続けて始められるものがあれば、もう一度呼ばれる
    remove(next.id)
  }
  // 返事を受け取る処理の途中で次を始めないように、処理が終わるのを待つ
  queued.subscribe(() => queueMicrotask(startReady))
  queueMicrotask(startReady)

  return {
    queued,
    add: (request: Request) => {
      const before = [
        ...running.getState(),
        ...entries.getState().map((one) => ({ request: one.request, asked: 'run' })),
      ].findLast((one) => overlaps.getState()(one.request, request))
      // 続けて2回押したときのように、直前の重なる操作と同じなら足さない
      if (before?.asked === 'run' && JSON.stringify(before.request) === JSON.stringify(request)) return
      save([...entries.getState(), { id: crypto.randomUUID(), request }])
    },
    remove,
  }
}
```

- **キューの配列は自分で持ちません。** 001 の `saved-value` を渡しているので、読み込み直しても残ります。
- **返事を受け取る処理の途中では、次を始めません。** `remote-action` は、結果を store に入れた後で、保存していた頼みを消し、残りの通信を止めます。store の変化を受けてその場で次を始めると、同じ `remote-action` で始めた次の操作の記録と通信まで消してしまいます。そのため `queueMicrotask` で、処理が終わるのを待ちます。
- **`JSON.stringify` で比べるのは、続けて2回押したときのため。** 頼みは、もともと JSON で保存できる値に限っています。

**`parts/branch-overlap.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null }
type Target = { id: string }

/** 2つの対象の枝が重なるかを答える。重なるのは、同じタスクか、片方がもう片方の先祖のとき。 */
export const branchOverlap = ({ items }: { items: Value<Item[]> }) => {
  const overlaps = derive([items], (all) => {
    const parentOf = new Map(all.map((t) => [t.id, t.parentId]))
    const within = (id: string, top: string) => {
      for (let at: string | null = id; at !== null; at = parentOf.get(at) ?? null) if (at === top) return true
      return false
    }
    return (a: Target, b: Target) => within(a.id, b.id) || within(b.id, a.id)
  })
  return { overlaps }
}
```

**`parts/refused-log.ts`**

```ts
import { state, type Value } from '../library/value'

type Settled<Request, Why> = {
  step: 'settled'
  id: string
  request: Request
  outcome: { type: 'done' } | { type: 'cancelled' } | { type: 'refused'; why: Why }
}
type Operation<Request, Why> = { step: 'idle' | 'waiting' | 'unknown' } | Settled<Request, Why>
type Refused<Request, Why> = { id: string; request: Request; why: Why }

/** 断られた操作を、利用者が閉じるまで残す。 */
export const refusedLog = <Request, Why>({ operations }: { operations: Value<Operation<Request, Why>>[] }) => {
  const { value: refused, set } = state<Refused<Request, Why>[]>([])
  for (const operation of operations) {
    operation.subscribe((now) => {
      if (now.step !== 'settled' || now.outcome.type !== 'refused') return
      set([...refused.getState(), { id: now.id, request: now.request, why: now.outcome.why }])
    })
  }
  const close = (id: string) => set(refused.getState().filter((one) => one.id !== id))
  return { refused, close }
}
```

`parallel-actions` は、空いた `remote-action` を次の操作に使い回します。038 では次を始めるのは利用者でしたが、この案では自動で始まるので、断られたという表示が、読む前に次の操作で消えます。そのため、断られた操作だけを別に残します。

**`parts/QueueList.tsx`**

```tsx
import type { ComponentType } from 'react'

type Queued<Request> = { id: string; request: Request; after: Request[] }
type Props<Request> = {
  queued: Queued<Request>[]
  labelOf: (request: Request) => string
  onRemove: (id: string) => void
  Body: ComponentType
}

/** まだ始めていない操作を、頼んだ順に出す。 */
export const QueueList = <Request,>({ queued, labelOf, onRemove, Body }: Props<Request>) => {
  return (
    <div>
      {queued.length > 0 && (
        <section aria-label="順番を待っている操作" style={{ padding: 6, marginBottom: 8, background: '#e8f0fe' }}>
          順番を待っている操作 {queued.length}
          <ol style={{ margin: 0 }}>
            {queued.map(({ id, request, after }) => (
              <li key={id}>
                {labelOf(request)}。
                {after.length > 0 ? `${after.map(labelOf).join('、')}が終わったら始めます。` : '空きができたら始めます。'}
                <button aria-label={`${labelOf(request)}を取りやめる`} onClick={() => onRemove(id)}>
                  取りやめる
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
      <Body />
    </div>
  )
}
```

**`parts/QueuedButtons.tsx`**

```tsx
import type { ReactNode } from 'react'

type Props<Request> = {
  id: string
  queued: { id: string; request: Request }[]
  labelOf: (request: Request) => string
  children: ReactNode
}

/** カードのボタンの下に、そのカードに頼んで、まだ始めていない操作を出す。ボタンは止めない。 */
export const QueuedButtons = <Request extends { id: string }>({ id, queued, labelOf, children }: Props<Request>) => {
  return (
    <div>
      {children}
      {queued.map((one) =>
        one.request.id === id ? (
          <small key={one.id} style={{ display: 'block' }}>
            順番待ち：{labelOf(one.request)}
          </small>
        ) : null,
      )}
    </div>
  )
}
```

**`parts/RefusedList.tsx`**

```tsx
import type { ComponentType } from 'react'

type Props<Request> = {
  refused: { id: string; request: Request; why: string }[]
  labelOf: (request: Request) => string
  onClose: (id: string) => void
  Body: ComponentType
}

/** 断られた操作と理由を、閉じるまで出す。 */
export const RefusedList = <Request,>({ refused, labelOf, onClose, Body }: Props<Request>) => {
  return (
    <div>
      {refused.length > 0 && (
        <ul aria-label="断られた操作" style={{ margin: '0 0 8px', padding: '6px 6px 6px 24px', background: '#fdecea' }}>
          {refused.map(({ id, request, why }) => (
            <li key={id}>
              {labelOf(request)}は、断られました。{why}
              <button aria-label={`${labelOf(request)}の知らせを閉じる`} onClick={() => onClose(id)}>
                閉じる
              </button>
            </li>
          ))}
        </ul>
      )}
      <Body />
    </div>
  )
}
```

### 直したパーツ

**`parts/parallel-actions.ts`** 038 の `waiting` に、取りやめを頼んだかどうか（`asked`）を足した

```ts
import { derive, type Value } from '../library/value'

type Slot<Request> = {
  operation: Value<{ step: 'idle' } | { step: 'waiting' | 'unknown' | 'settled'; request: Request; asked: 'run' | 'cancel' }>
  busy: Value<boolean>
  start: (request: Request) => void
}

/** 1つずつ待つ操作を並べ、空いているものに頼みを割り当てる。 */
export const parallelActions = <Request>({ slots }: { slots: Slot<Request>[] }) => {
  const waiting = derive(slots.map((slot) => slot.operation), (...all) =>
    all.flatMap((now) => (now.step === 'waiting' || now.step === 'unknown' ? [{ request: now.request, asked: now.asked }] : [])),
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

取りやめを頼んだ操作と同じ操作を、もう一度頼めるようにするためです。`asked` がないと、続けて2回押したときと区別できません。

### 038 のままのパーツ

**`parts/remote-action.ts`** 035 から直していない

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

**`parts/Board.tsx`**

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

`onMove` を `parallel.start` ではなく `queue.add` につなぎます。`parallel.start` を呼ぶのは `request-queue` だけです。

**`assemble.ts`**

```ts
import type { ComponentType } from 'react'
import { createApp } from './library/app'
import { Board } from './parts/Board'
import { branchOverlap } from './parts/branch-overlap'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveLabel } from './parts/move-label'
import { newestValue } from './parts/newest-value'
import { OperationBar } from './parts/OperationBar'
import { parallelActions } from './parts/parallel-actions'
import { QueuedButtons } from './parts/QueuedButtons'
import { QueueList } from './parts/QueueList'
import { RefusedList } from './parts/RefusedList'
import { refusedLog } from './parts/refused-log'
import { remoteAction } from './parts/remote-action'
import { requestQueue } from './parts/request-queue'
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
  /** タブごとの保存場所。返事を待っている操作と、順番を待っている操作を入れる。 */
  session: Store
}

/** 同時に待てる操作の数だけ並べる。 */
const SLOTS = ['操作1', '操作2', '操作3']

export const assemble = ({ first, send, timeout, storage, session }: Outside) => {
  const app = createApp()

  // 状態。タスクは手元では更新せず、保存先の返事で置きかえる
  const tasks = app.use('受け取ったタスク', newestValue<Task[]>, { first })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first.state[0]!.id, storage })
  const waiting = app.use('順番待ちの保存', savedValue<{ id: string; request: Move }[]>, {
    key: 'waiting', first: [], storage: session,
  })

  // 返事を待つ操作
  const slots = SLOTS.map((name) =>
    app.use(name, remoteAction<Move, Versioned, string>, { send, save: tasks.save, timeout, key: name, storage: session }),
  )
  const parallel = app.use('操作の割り当て', parallelActions<Move>, { slots })
  const { overlaps } = app.use('枝の重なり', branchOverlap, { items: tasks.value })
  const queue = app.use('順番待ち', requestQueue<Move>, {
    entries: waiting.value, save: waiting.set, running: parallel.waiting, full: parallel.full, start: parallel.start, overlaps,
  })
  const log = app.use('断られた操作', refusedLog<Move, string>, { operations: slots.map((slot) => slot.operation) })
  const onMove = (id: string, to: Task['status']) => queue.add({ id, to })

  // 計算
  const { labelOf } = app.use('操作の文', moveLabel, { items: tasks.value })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // UI
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const Buttons = app.show('カードのボタン', QueuedButtons<Move>, { queued: queue.queued, labelOf })
  const Inside = app.show('内側のボード', Board<Task['status']>, { columnsOf, onMove, Buttons })
  const Outside = app.show('外側のボード', Board<Task['status']>, {
    columnsOf, onMove, Buttons, rootId: picked.value, Inside,
  })
  // 操作の状態を、ボードの上に重ねる
  const Queue = app.show('順番待ちの一覧', QueueList<Move>, {
    queued: queue.queued, labelOf, onRemove: queue.remove, Body: Outside,
  })
  const Refused = app.show('断られた操作の一覧', RefusedList<Move>, {
    refused: log.refused, labelOf, onClose: log.close, Body: Queue,
  })
  const Main = slots.reduceRight<ComponentType>(
    (Body, slot, i) =>
      app.show(`${SLOTS[i]}の状態`, OperationBar<Move>, {
        operation: slot.operation, labelOf, onRetry: slot.retry, onCancel: slot.cancel, onClose: slot.close, Body,
      }),
    Refused,
  )
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right: Main })

  return { Screen, diagram: app.diagram }
}
```

**`fake-server.ts`** 038 と同じ。本番では使わない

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

**`main.tsx`** 038 と同じ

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

検証したのは、重なる操作を断る代わりに並べておいても、押した順の結果になるかです。結果は、**なりました。`remote-action` は1文字も直さずに済みました。ただし、返事を待っている操作とだけ比べて始めると、押した順の結果になりません**。

`node scripts/try-approach.mjs approaches/041-request-queue /tmp/try` で、このファイルのコードを取り出し、型の確認・下の12個のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 始め方を、5つで比べる

本物の `remote-action` をつなぎ、始め方だけを変えました。「保存先に順番を頼む」は、すぐに送り、「この操作の後で」という前の操作の一覧を付けて、保存先に待たせる形です。この形だけは、同時に待てる数を60にしました。ほかは3です。

| | 断る（038） | 頼んだ順に厳密に始める | 待っている操作とだけ比べて追い越す | 先に頼んだ重なる操作は追い越さない（この案） | 保存先に順番を頼む |
| --- | --- | --- | --- | --- | --- |
| 押した順の結果と違った（1,000通り） | 0通り | 0通り | **636通り** | **0通り** | 0通り |
| 押した操作のうち、始まったもの | 57% | 100% | 100% | 100% | 100% |
| 上位のタスクの操作のうち、始まったもの | 40% | 100% | 100% | 100% | 100% |
| 時間切れで、結果が分からなくなった回数 | — | — | — | 12,906回 | 21,142回 |
| 保存先に要るもの | — | — | — | — | 前の操作が決まるまで待たせる仕組み |

1通りにつき40回、操作・取りやめ・やり直しを不規則に行い（操作は合わせて約26,600回）、通信の行きと帰りを0〜4秒遅らせ、10回に1回失敗させました。時間切れの「—」は、測っていません。

次に、失敗しない通信（行きと帰りが0.5〜1.5秒ずつ）で、押してから結果が出るまでを測りました。500通り、1通り20回です。

| 結果が出るまでの秒数（中央値 / 遅いほうから1割の境目） | 断る（038） | 頼んだ順に厳密に | 追い越す | この案 | 保存先に順番を頼む |
| --- | --- | --- | --- | --- | --- |
| 平均1秒おきに押す：下の作業 | 2.0 / 2.6 | 3.6 / 8.3 | 2.4 / 5.0 | 2.8 / 7.3 | 2.0 / 2.6 |
| 平均1秒おきに押す：上位のタスク | 2.0 / 2.6 | 4.4 / 8.8 | 3.6 / 9.3 | 3.8 / 8.0 | 2.0 / 2.6 |
| 平均3秒おきに押す：上位のタスク | 2.0 / 2.6 | 2.2 / 3.5 | 2.2 / 3.5 | 2.2 / 3.5 | 2.0 / 2.6 |

「断る」の値は、始まった操作だけのものです。

- **速さだけなら、保存先に順番を頼む形がいちばん。** 前の操作の返事が手元に届くのを待たずに送れるため。代わりに、保存先に待たせる仕組みが要る。前の操作が1つ届かないと、後の操作も保存先で待ったまま時間切れになり、時間切れは約1.6倍に増えた。
- **追い越さない決まりで遅くなるのは、続けて押したときだけ。** 平均3秒おきなら、始め方による差はほぼない。

### 上位の操作が、いつまでも始まらないことはないか

「古いデータの移行」の下の2つの作業を、1秒おきに2分間頼み続けました。その途中で、上位の「古いデータの移行」を1回だけ頼み、始まるまでを50通り測りました。038 で「始まらなかった」のは、押したときに断られ、そのままになったものです。

| | 断る（038） | 頼んだ順に厳密に | 追い越す | この案 |
| --- | --- | --- | --- | --- |
| 始まらなかった | 40通り | 0通り | 0通り | 0通り |
| 始まるまでの秒数（中央値 / 最長） | — | 2.4 / 6.5 | 8.8 / 114.8 | 2.4 / 6.5 |

追い越す形では、下の作業が途切れるまで、上位の操作が後回しになります。最長は約2分でした。

### 画面で動かす

Chromium（ヘッドレス）で動かしました。コンソールにエラーは出ませんでした。

- サマリーと2つの階層のボードを見ながら、下の作業2つの返事を待つ間に、それぞれの上位のタスクを頼んだ。2つとも順番待ちに入り、読み込み直しても残り、前の操作をやり直すと自動で始まった。
- 前の操作が断られても次が始まり、断られた理由は残った。
- サマリーで枝を選び直して、上位のタスクを動かした。
- 3つのページで、押せるボタンを合わせて210回不規則に押した。順番待ちは最大で5つになった。落ち着くたび（合わせて15回）にサマリーの件数を保存先と比べ、違いは0だった。

作りながら分かったこと：

- **返事の処理の途中で次を始めると壊れる。** `queueMicrotask` を外すと、不規則に動かすテストが失敗した。1つずつなら正しい `remote-action` も、つなぎ方で前提が崩れる。
- **待つ理由の計算は軽い。** 10個並んでいるとき、タスクが変わるたびに、1,000件で約0.1ミリ秒、11,020件で約1.3ミリ秒。100個並べても、約1.1ミリ秒と約2.7ミリ秒だった（Node.js、中央値）。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Move, type Task, type Versioned } from './assemble'
import { example } from './example'
import { createFakeServer } from './fake-server'
import { createApp } from './library/app'
import { state } from './library/value'
import { branchOverlap } from './parts/branch-overlap'
import { moveBranch } from './parts/move-branch'
import { newestValue } from './parts/newest-value'
import { parallelActions } from './parts/parallel-actions'
import { QueueList } from './parts/QueueList'
import { refusedLog } from './parts/refused-log'
import { remoteAction } from './parts/remote-action'
import { requestQueue } from './parts/request-queue'
import { savedValue } from './parts/saved-value'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const memory = (from: [string, string][] = []) => {
  const kept = new Map(from)
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    copy: () => memory([...kept]),
  }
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
  const reload = async () => {
    cleanup()
    show()
    await pass(0)
  }
  const saved = (id: string) => server.load().state.find((t) => t.id === id)!.status
  return { network, reload, saved }
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const press = async (name: string) => {
  fireEvent.click(button(name))
  await pass(0)
}
const says = () => screen.getAllByRole('status').map((one) => one.textContent)
const bar = (i: number) => within(screen.getAllByRole('status')[i]!.parentElement!)
const card = (title: string) => screen.getByRole('article', { name: title })
const columnOf = (title: string) => card(title).closest('section')?.ariaLabel
const queued = () => {
  const list = screen.queryByRole('region', { name: '順番を待っている操作' })
  return list ? within(list).getAllByRole('listitem').map((one) => one.firstChild!.textContent + one.childNodes[2]!.textContent!) : []
}
const refused = () => {
  const list = screen.queryByRole('list', { name: '断られた操作' })
  return list ? within(list).getAllByRole('listitem').map((one) => one.textContent) : []
}
const label = (title: string, to: string) => `「${title}」を「${to}」へ移す操作`

const LOWER = label('取引先の移行', '終わった')
const UPPER = label('古いデータの移行', '終わった')

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(19)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('重なる操作は順番を待ち、前の操作が終わると自動で始まる。重ならない操作は先に始まる', async () => {
  const { saved } = open()
  await press('取引先の移行を終わったへ')
  await press('古いデータの移行を進行中へ')
  await press('利用者への案内を終わったへ')
  expect(says()).toEqual([
    `${LOWER}を保存しています…`,
    `${label('利用者への案内', '終わった')}を保存しています…`,
    '',
  ])
  expect(queued()).toEqual([`${label('古いデータの移行', '進行中')}${LOWER}が終わったら始めます。`])
  expect(card('古いデータの移行').querySelector('small')?.textContent).toBe(
    `順番待ち：${label('古いデータの移行', '進行中')}`,
  )
  expect(card('受注の移行').querySelector('small')).toBeNull()
  await pass(1100)
  expect(queued()).toEqual([])
  expect(says()[2]).toBe(`${label('古いデータの移行', '進行中')}を保存しています…`)
  await pass(1100)
  // 先に済ませた作業は戻らず、残りだけが進行中になる
  expect([saved('t9'), saved('t10'), saved('t11')]).toEqual(['done', 'doing', 'done'])
  expect([columnOf('取引先の移行'), columnOf('受注の移行')]).toEqual(['終わった', '進行中'])
})

test('後から頼んだ下の操作は、順番を待っている上位の操作を追い越さない', async () => {
  const { saved } = open()
  await press('取引先の移行を終わったへ')
  await press('古いデータの移行を終わったへ')
  // 「受注の移行」は、いま返事を待っている操作とは重ならない
  await press('受注の移行を進行中へ')
  expect(queued()).toEqual([
    `${UPPER}${LOWER}が終わったら始めます。`,
    `${label('受注の移行', '進行中')}${UPPER}が終わったら始めます。`,
  ])
  await pass(3300)
  expect(queued()).toEqual([])
  expect([saved('t9'), saved('t10')]).toEqual(['done', 'doing'])
})

test('続けて2回押しても1回しか頼まない。同じ操作でも、間に別の操作があれば頼む', async () => {
  const { saved } = open()
  const twice = button('取引先の移行を終わったへ')
  act(() => {
    twice.click()
    twice.click()
  })
  await pass(0)
  await press('取引先の移行を終わったへ')
  expect(queued()).toEqual([])
  await press('取引先の移行を進行中へ')
  await press('取引先の移行を進行中へ')
  await press('取引先の移行を終わったへ')
  expect(queued()).toHaveLength(2)
  await pass(3300)
  expect(saved('t9')).toBe('done')
  // 取りやめを頼んだ後なら、同じ操作をもう一度頼める
  await press('受注の移行を終わったへ')
  fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
  await press('受注の移行を終わったへ')
  expect(queued()).toHaveLength(1)
})

test('空きがなければ、重ならない操作も順番を待つ', async () => {
  open()
  await press('取引先の移行を終わったへ')
  await press('受注の移行を終わったへ')
  await press('画面の設計を進行中へ')
  await press('利用者への案内を終わったへ')
  const GUIDE = label('利用者への案内', '終わった')
  expect(queued()).toEqual([`${GUIDE}空きができたら始めます。`])
  await pass(1100)
  expect(queued()).toEqual([])
  expect(says()).toContain(`${GUIDE}を保存しています…`)
})

test('順番を待っている操作は、保存先に頼まずに取りやめられる。残りは続ける', async () => {
  const { saved } = open()
  await press('取引先の移行を進行中へ')
  await press('古いデータの移行を終わったへ')
  await press('受注の移行を進行中へ')
  await press(`${UPPER}を取りやめる`)
  // 間の操作がなくなったので、重ならない操作はすぐに始まる
  expect(queued()).toEqual([])
  await pass(1100)
  expect([saved('t9'), saved('t10')]).toEqual(['doing', 'doing'])
})

test('前の操作が断られても次を始める。断られたことは、閉じるまで残る', async () => {
  const { saved } = open()
  await press('入力の確認を終わったへ')
  await press('受注の受付をこれからへ')
  await pass(1100)
  const REFUSED = `${label('入力の確認', '終わった')}は、断られました。審査が済んでいません。閉じる`
  expect(refused()).toEqual([REFUSED])
  await pass(1100)
  expect([saved('t5'), saved('t6'), saved('t7')]).toEqual(['todo', 'todo', 'todo'])
  // 操作の状態の場所が3つとも次の操作に使われても、残っている
  for (const name of ['取引先の移行', '受注の移行', '利用者への案内']) await press(`${name}を進行中へ`)
  expect(says().filter((text) => text?.includes('断られました'))).toEqual([])
  expect(refused()).toEqual([REFUSED])
  await pass(1100)
  await press('入力の確認を終わったへ')
  await pass(1100)
  expect(refused()).toEqual([REFUSED, REFUSED])
  fireEvent.click(screen.getAllByRole('button', { name: `${label('入力の確認', '終わった')}の知らせを閉じる` })[0]!)
  await press(`${label('入力の確認', '終わった')}の知らせを閉じる`)
  expect(refused()).toEqual([])
})

test('前の操作の結果が分からない間は始めない。やり直して結果が決まると始まる', async () => {
  const { network, saved } = open()
  network.back = 20000
  await press('取引先の移行を終わったへ')
  await press('古いデータの移行を進行中へ')
  await pass(5000)
  expect(says()[0]).toContain('確かめられていません')
  expect(queued()).toHaveLength(1)
  network.back = 1000
  fireEvent.click(bar(0).getByRole('button', { name: 'もう一度送る' }))
  await pass(1100)
  expect(queued()).toEqual([])
  await pass(1100)
  expect([saved('t9'), saved('t10')]).toEqual(['done', 'doing'])
})

test('読み込み直しても、順番を待っている操作が残り、続きから始まる', async () => {
  const { reload, saved } = open()
  await press('取引先の移行を終わったへ')
  await press('古いデータの移行を進行中へ')
  await reload()
  expect(queued()).toEqual([`${label('古いデータの移行', '進行中')}${LOWER}が終わったら始めます。`])
  fireEvent.click(bar(0).getByRole('button', { name: 'もう一度送る' }))
  await pass(2200)
  expect([saved('t9'), saved('t10')]).toEqual(['done', 'doing'])
  await reload()
  expect(queued()).toEqual([])
})

test('読み込み直したとき、待つ理由がなくなっていれば、何も押さなくても始まる', async () => {
  const session = memory([['waiting', JSON.stringify([{ id: 'a', request: { id: 't11', to: 'done' } }])]])
  const server = createFakeServer({ first: example, check, storage: memory(), hop: async () => {} })
  assemble({ first: server.load(), send: server.send, timeout: 5000, storage: memory(), session })
  await vi.advanceTimersByTimeAsync(10)
  expect(server.load().state.find((t) => t.id === 't11')!.status).toBe('done')
  expect(session.getItem('waiting')).toBe('[]')
})

const makeRandom = (seed: number) => (n: number) => (seed = (seed * 48271) % 2147483647) % n

test('遅れ・失敗・取りやめ・断り・読み込み直しを不規則に起こしても、押した順の結果になる', async () => {
  const seen = { together: 0, queued: 0, cancelled: 0, removed: 0, refused: 0, unknown: 0, reloaded: 0 }
  for (let seed = 1; seed <= 300; seed++) {
    const random = makeRandom(seed * 7919)
    const hop = async () => {
      await sleep(random(6000))
      if (!random(8)) throw new Error('つながらない')
    }
    const server = createFakeServer({ first: example, check, storage: memory(), hop })
    const pressed: Move[] = []
    const dropped = new Set<Move>()

    /** 1つのタブ。閉じた後は、何も送らない。 */
    const openTab = (session: ReturnType<typeof memory>) => {
      const page = { live: true }
      const tasks = newestValue<Task[]>({ first: server.load() })
      const send: typeof server.send = (order, signal) => (page.live ? server.send(order, signal) : new Promise(() => {}))
      const slots = ['1', '2', '3'].map((key) =>
        remoteAction<Move, Versioned, string>({ send, save: tasks.save, timeout: 4000, key, storage: session }),
      )
      const parallel = parallelActions<Move>({ slots })
      const { overlaps } = branchOverlap({ items: tasks.value })
      const waiting = savedValue<{ id: string; request: Move }[]>({ key: 'waiting', first: [], storage: session })
      const queue = requestQueue<Move>({
        entries: waiting.value, save: waiting.set, running: parallel.waiting, full: parallel.full, start: parallel.start, overlaps,
      })
      const log = refusedLog<Move, string>({ operations: slots.map((slot) => slot.operation) })
      for (const slot of slots) {
        slot.operation.subscribe((now) => {
          if (!page.live) return
          if (now.step === 'unknown') seen.unknown++
          if (now.step !== 'settled' || now.outcome.type !== 'cancelled') return
          seen.cancelled++
          dropped.add(pressed.find((one) => JSON.stringify(one) === JSON.stringify(now.request))!)
        })
      }
      return { page, session, slots, parallel, waiting, queue, log, tasks }
    }

    let tab = openTab(memory())
    for (let step = 0; step < 40; step++) {
      const kind = random(24)
      const { slots, queue, waiting } = tab
      if (kind < 14) {
        const request = { id: example[random(example.length)]!.id, to: (['todo', 'doing', 'done'] as const)[random(3)]!, n: step }
        pressed.push(request)
        queue.add(request)
      } else if (kind < 16) slots[random(3)]!.cancel()
      else if (kind < 21) slots[random(3)]!.retry()
      else if (kind < 23) {
        const all = waiting.value.getState()
        const one = all[random(all.length || 1)]
        if (one) {
          seen.removed++
          dropped.add(pressed.find((p) => JSON.stringify(p) === JSON.stringify(one.request))!)
          queue.remove(one.id)
        }
      } else {
        seen.reloaded++
        seen.refused += tab.log.refused.getState().length
        tab.page.live = false
        tab = openTab(tab.session.copy())
      }
      if (tab.parallel.waiting.getState().length > 1) seen.together++
      if (tab.queue.queued.getState().length) seen.queued++
      await vi.advanceTimersByTimeAsync(random(3000))
    }
    while (tab.waiting.value.getState().length || tab.parallel.waiting.getState().length) {
      tab.slots.forEach((slot) => slot.retry())
      await vi.advanceTimersByTimeAsync(4000)
    }
    seen.refused += tab.log.refused.getState().length
    const inOrder = state(example)
    const { move } = moveBranch({
      items: inOrder.value,
      save: (next) => {
        if (!check(next)) inOrder.set(next)
      },
    })
    for (const one of pressed) if (!dropped.has(one)) move(one.id, one.to)
    expect(server.load().state).toEqual(inOrder.value.getState())
    expect(tab.tasks.value.getState()).toEqual(server.load().state)
  }
  expect(Math.min(...Object.values(seen))).toBeGreaterThan(100)
})

test('つなぎ間違いは、型エラーになる', () => {
  const app = createApp()
  const items = state(example).value
  const entries = state<{ id: string; request: Move }[]>([])
  const needs = { entries: entries.value, save: entries.set, full: state(false).value, start: () => {} }
  const { overlaps } = branchOverlap({ items })
  // @ts-expect-error 待っている操作の代わりに、タスクの一覧を渡している
  void (() => requestQueue<Move>({ ...needs, overlaps, running: items }))
  // @ts-expect-error 対象の id がない頼みは、重なりを調べられない
  void (() => requestQueue<string>({ ...needs, overlaps }))
  // @ts-expect-error 断られた操作には、順番を待つ理由（after）がない
  void (() => app.show('一覧', QueueList<Move>, { queued: refusedLog<Move, string>({ operations: [] }).refused }))
})
```

守りを1つずつ外すと、テストが失敗することも確かめました。待っている操作と比べない・先に並んだ操作と比べない・返事の処理の途中で始める・変わっても始めない・開いたときに始めない・空きを見ない・先頭の1つしか見ない・始めても消さない・同じ頼みを足す・取りやめ中でも同じとみなす・最後でなく最初の重なりと比べる・並んだ操作とは同じか比べない・待っている操作とは同じか比べない・先頭に並べる・1つの取りやめで全部を消す・子孫との重なりを見ない・先祖との重なりを見ない・同じタスクの重なりだけを見る・断りを残さない・前の断りを消す・断りを閉じられない・1つの `remote-action` の断りを受け取らない・キューを保存しない・取りやめをつながない・キューを通さずにつなぐ・結果が分からない操作を待っていないとみなす・順番待ちを全部のカードに出す・待つ理由を分けない、の28通りです。

## ほかの方式との違い

| | [013 楽観的更新](../013-optimistic-updates/README.md) | [035 返事を待つ操作](../035-cancellable-requests/README.md) | [038 並べて待つ操作](../038-parallel-requests/README.md) | 041 この案 |
| --- | --- | --- | --- | --- |
| 待つ間に頼める操作 | 全部 | なし | 重ならない枝 | 全部 |
| 送り方 | キューから1件ずつ順に | 1度に1つだけ | 重ならない枝を、3つまで同時に | 同左。重なる操作は、前の操作が終わってから |
| 画面が変わるとき | 押してすぐ | 結果が決まった後 | 結果が決まった後 | 結果が決まった後 |
| 押した操作の取りやめ | — | 保存先に頼む | 保存先に頼む | 始める前なら、手元だけで取りやめる |
| 保存先に要るもの | 二重の反映を防ぐ仕組み | ID ごとの結果の記録 | ID ごとの結果の記録と、全体の版 | 038 と同じ |

## 弱い点とオーナーの指摘

弱い点：

- **頼んだ後の状態を前提にした操作を選べない。** カードは、返事が届くまで元の列にあり、ボタンは「ほかの列へ」しか出ない。順番待ちが終わった後の見込みを出す形を、次の題（A-044）にした。
- **前の操作の結果が分からないままだと、重なる操作はいつまでも始まらない。** 「もう一度送る」か、順番待ちの「取りやめる」を利用者が押す必要がある。自動でやり直す仕組みはない。
- **前の操作が断られても、後の操作はそのまま始まる。** 前の操作が成功する前提で頼んでいた場合は、利用者が気づいて取りやめるしかない。
- **タブを複製すると、同じ操作が2回始まる見込み。** 複製したタブは `sessionStorage` の中身を引き継ぎ、キューの操作の ID は、始めるときに `remote-action` が新しく作るため。試していない。
- **続けて押すと、結果が出るまでが長くなる。** 保存先に順番を頼める形なら縮む。
- **断られた操作の一覧は、読み込み直すと消える。** 保存していないため。
- **ボードの上の表示が増えた。** 操作の状態が3つ、断られた操作、順番待ちが並び、順番待ちが増えるとボードが下へ動く。断られたことは、操作の状態と一覧の両方に出る。
- **順番待ちに入ったことを、スクリーンリーダーに知らせない。** `role="status"` があるのは、操作の状態だけ。
- **順番待ちが変わるたびに、全部のカードのボタンが再レンダリングされる見込み。** 1つの配列を全部のカードに渡しているため。
- **038 の弱い点のうち、残るもの。** 返事のたびに全件を受け取ること、守るのは自分のタブの操作の順だけなこと、重なりを枝だけで決めていることは、変わらない。

オーナーの指摘：まだありません。
