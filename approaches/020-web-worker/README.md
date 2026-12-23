# 020 派生状態の計算を Web Worker に移す

## 狙い

派生状態の計算を Web Worker に移し、メインスレッドには state・操作・描画だけを残すアーキテクチャです。

- **構成**：001 の依存性注入のまま、派生状態のパーツだけを Worker の中で組み立てる。メインスレッドとの間は、共通ライブラリの `remote` と `serve` がつなぐ
- **状態の持ち方**：正本のタスクと選んだ枝は、001 と同じくメインスレッドの store に持つ。Worker はその複製を持ち、計算した結果はメインスレッドの読み取り専用の store に入る
- **データフロー**：store → 変わった分だけを Worker へ送る → 派生状態 → 変わった分だけを送り返す → Props → UI → コールバック → アクション → store。返事が届くまで次は送らず、結果は全部を1回で入れかえる
- **依存の向き**：パーツどうしは import せず、Worker の中で動くことも知らない。Worker に入れるパーツは `derivations.ts` が、残りは `assemble.ts` が決める
- **トレードオフ**：33,031件で、メインスレッドが続けて止まる時間が 001 の約48ミリ秒から約30ミリ秒に減る。一方、正しい件数が出るまでは1〜2割遅くなり、その間は1つ前の件数が出る。約1,000件では効果がない

## 全体の形

```mermaid
flowchart LR
  subgraph M["メインスレッド（assemble.ts）"]
    direction TB
    S["state とアクション<br/>saved-value / move-branch"]
    R["remote<br/>結果を入れた読み取り専用の store"]
    U["UI のパーツ<br/>BranchList / Board"]
    R -->|Props| U
    U -->|コールバック| S
  end
  subgraph W["Web Worker（derivations.ts）"]
    direction TB
    V["serve<br/>タスクの複製"]
    C["派生状態のパーツ<br/>count-below / branch-rows / status-columns"]
    V --> C
  end
  S -->|"変わったタスクだけ"| V
  C -->|"変わった行と、見えている列だけ"| R
```

決まりは4つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。Worker の中で動くパーツも同じ。
2. Worker に入れるのは、派生状態だけ。正本の state と保存は、メインスレッドに残す。
3. Worker へ送る計算は、いつも1つだけ。返事を待つ間に何度変わっても、次に送るのは最新の state との差にする。
4. 届いた結果は、1回の更新で全部入れかえる。サマリーとボードは、いつも同じ時点の state から計算したものになる。

### 結果が届くまでの画面

| 場所 | 届くまでの間 |
| --- | --- |
| サマリーで選んだ行の色 | すぐ変わる（計算が要らないので、メインスレッドの state を直接使う） |
| ボードの枝 | 前に選んだ枝を出したまま。空のボードは出さない |
| 件数とカードの列 | 1つ前の値を出したまま。操作は続けられる |
| 「計算中…」の表示 | 200ミリ秒を超えたときだけ出す |

古いカードをもう一度押しても、問題は起きません。操作は「この列に移す」という形で、画面の古い値ではなく、最新の state に対して実行します。

## 共通ライブラリ

5ファイル、253行です。`value.ts` と `app.ts` は 001 のままで、足したのは3ファイル、138行です。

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

**`library/patch.ts`** 前の値との差を作り、当てはめる。送る量を減らす

```ts
/** 前の値との差。長さが同じ配列は変わった要素だけ、それ以外は値を丸ごと入れる。変わっていなければ undefined。 */
export type Patch = { whole: unknown } | { at: number[]; items: unknown[] }

const same = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  // 中身を比べるのは、ふつうのオブジェクトだけ。Map や配列は、いつも「変わった」とみなす
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => k in b && Object.is(a[k as keyof typeof a], b[k as keyof typeof b]))
  )
}

export const diff = (before: unknown, now: unknown): Patch | undefined => {
  if (Object.is(before, now)) return undefined
  if (!Array.isArray(before) || !Array.isArray(now) || before.length !== now.length) return { whole: now }
  const at: number[] = []
  now.forEach((item, i) => {
    if (!same(before[i], item)) at.push(i)
  })
  return at.length === 0 ? undefined : { at, items: at.map((i) => now[i]) }
}

export const patch = (before: unknown, change: Patch): unknown => {
  if ('whole' in change) return change.whole
  const next = [...(before as unknown[])]
  change.at.forEach((i, n) => (next[i] = change.items[n]))
  return next
}

/** キーごとの差。変わっていないキーは入れない。 */
export type Patches = Record<string, Patch>

export const diffAll = (before: Record<string, unknown>, now: Record<string, unknown>): Patches =>
  Object.fromEntries(
    Object.keys(now).flatMap((key) => {
      const change = key in before ? diff(before[key], now[key]) : { whole: now[key] }
      return change ? [[key, change]] : []
    }),
  )

export const patchAll = (before: Record<string, unknown>, changes: Patches): Record<string, unknown> => ({
  ...before,
  ...Object.fromEntries(Object.entries(changes).map(([key, change]) => [key, patch(before[key], change)])),
})
```

配列の長さが変わったとき（タスクの追加や削除）は、差を作らずに丸ごと送ります。

**`library/serve.ts`** Worker の側。受け取った値を store に入れ、派生状態を計算して返す

```ts
import { diffAll, patchAll, type Patches } from './patch'
import { state, type Value } from './value'

export type Values = Record<string, unknown>
export type Wrapped<T> = { [K in keyof T]: Value<T[K]> }

/** Worker の中で使う。`self` も、テスト用の MessagePort も渡せる。 */
type Scope = {
  postMessage: (message: Patches) => void
  addEventListener: (type: 'message', listen: (event: MessageEvent<Patches>) => void) => void
}

/** 届いた値から派生状態を計算し、前に送った結果との差を返す。 */
export const serve = <In extends Values, Out extends Values>(
  scope: Scope,
  build: (inputs: Wrapped<In>) => Wrapped<Out>,
) => {
  let received: Values = {}
  let sent: Values = {}
  let setters: Record<string, (next: unknown) => void> = {}
  let outputs: Wrapped<Values> | undefined

  scope.addEventListener('message', ({ data }) => {
    received = patchAll(received, data)
    if (outputs) {
      for (const key of Object.keys(data)) setters[key]!(received[key])
    } else {
      const made = Object.entries(received).map(([key, first]) => [key, state(first)] as const)
      setters = Object.fromEntries(made.map(([key, { set }]) => [key, set]))
      outputs = build(Object.fromEntries(made.map(([key, { value }]) => [key, value])) as Wrapped<In>)
    }
    const now = Object.fromEntries(Object.entries(outputs).map(([key, value]) => [key, value.getState()]))
    const changes = diffAll(sent, now)
    sent = now
    // 何も変わらなくても返す。返事が、次を送ってよい合図になる
    scope.postMessage(changes)
  })
}
```

**`library/remote.ts`** メインスレッドの側。Worker へ値を送り、結果を読み取り専用の store にする

```ts
import { diffAll, patchAll, type Patches } from './patch'
import type { Values, Wrapped } from './serve'
import { derive, state, type Value } from './value'

/** idle: 結果は最新 / busy: 計算中で、値は1つ前のもの / failed: Worker が止まり、もう更新されない */
export type Status = 'idle' | 'busy' | 'failed'

/** `Worker` のうち、使う分だけ。 */
export type Port = {
  postMessage: (message: Patches) => void
  addEventListener: {
    (type: 'message', listen: (event: MessageEvent<Patches>) => void): void
    (type: 'error', listen: () => void): void
  }
}

/** Worker の計算結果を、読み取り専用の store として返す関数を作る。戻り値は、`derive` の戻り値と同じように使える。 */
export const remote = <In extends Values, Out extends Values>(port: Port, first: Out) => (inputs: Wrapped<In>) => {
  const result = state<Out>(first)
  const status = state<Status>('busy')
  const read = () => Object.fromEntries(Object.entries(inputs).map(([key, value]) => [key, value.getState()]))
  let sent: Values = {}
  let received: Values = {}
  let waiting = false

  // 返事が届くまで、次は送らない。その間に何度変わっても、次に送るのは最新の値との差だけになる
  const send = () => {
    if (waiting || status.value.getState() === 'failed') return
    const now = read()
    const changes = diffAll(sent, now)
    if (Object.keys(changes).length === 0) return status.set('idle')
    sent = now
    waiting = true
    status.set('busy')
    port.postMessage(changes)
  }

  port.addEventListener('message', ({ data }) => {
    waiting = false
    received = patchAll(received, data)
    // 全部の結果を1回で入れかえるので、サマリーとボードの時点が食い違わない
    result.set(received as Out)
    send()
  })
  port.addEventListener('error', () => status.set('failed'))
  for (const value of Object.values(inputs)) value.subscribe(send)
  send()

  const outputs = Object.fromEntries(
    Object.keys(first).map((key) => [key, derive([result.value], (now) => now[key])]),
  ) as Wrapped<Out>
  return { ...outputs, status: status.value as Value<Status> }
}
```

`remote(port, first)` は、非UI のパーツと同じ「引数 → 戻り値」の関数を返します。`app.use` でそのまま登録でき、依存関係の図にも出ます。`port` を引数にしたので、テストでは本物の Worker の代わりを渡せます。

## パーツ群

11個です。上の8個は 001 のままで、1文字も直していません。

| パーツ | 動く場所 | 引数（UI は Props） | 戻り値 |
| --- | --- | --- | --- |
| `saved-value` 状態の永続化 | メイン | `key` `first` `storage` | `value` `set` |
| `move-branch` 枝を動かすアクション | メイン | `items` `save` | `move` |
| `count-below` 下の件数を数える | **Worker** | `items` | `counts` |
| `branch-rows` 枝を行に並べる | **Worker** | `items` `counts` | `rows` |
| `status-columns` 状態の列に分ける | **Worker** | `items` `counts` | `columnsOf` |
| `BranchList` 枝の一覧 | メイン | `rows` `pickedId` `onPick` | （UI） |
| `Board` 列とカード | メイン | `rootId` `columnsOf` `onMove` `Inside` | （UI） |
| `TwoPanes` 左右に並べる | メイン | `Left` `Right` | （UI） |
| `visible-columns` 画面に出す分の列を計算する（新） | **Worker** | `rootId` `columnsOf` | `visible` |
| `column-lookup` 届いた列を引く（新） | メイン | `visible` | `rootId` `columnsOf` |
| `WithStatus` 計算中と停止を表示する（新） | メイン | `status` `Body` | （UI） |

`visible-columns` と `column-lookup` が要るのは、`status-columns` の戻り値が関数で、Worker の外へ送れないからです（structured clone は関数を複製できません）。Worker の中で関数を呼んで Map にし、メインスレッドで関数の形に戻します。`status-columns` も `Board` も、そのことを知りません。

### 新しいパーツ

**`parts/visible-columns.ts`**

```ts
import { derive, type Value } from '../library/value'

type Column = { cards: { id: string; upper: boolean }[] }
type Needs<C extends Column> = { rootId: Value<string>; columnsOf: Value<(rootId: string) => C[]> }

/** 関数は Worker の外へ送れないので、画面に出す分だけを先に計算して Map にする。 */
export const visibleColumns = <C extends Column>({ rootId, columnsOf }: Needs<C>) => {
  const visible = derive([rootId, columnsOf], (root, of) => {
    const outside = of(root)
    const uppers = outside.flatMap((column) => column.cards).filter((card) => card.upper)
    return { rootId: root, columns: new Map([[root, outside], ...uppers.map((card) => [card.id, of(card.id)] as const)]) }
  })
  return { visible }
}
```

**`parts/column-lookup.ts`**

```ts
import { derive, type Value } from '../library/value'

type Needs<C> = { visible: Value<{ rootId: string; columns: Map<string, C[]> }> }

/** Worker から届いた Map を、ボードが受け取る関数の形に戻す。 */
export const columnLookup = <C>({ visible }: Needs<C>) => ({
  rootId: derive([visible], (now) => now.rootId),
  columnsOf: derive([visible], (now) => (rootId: string) => now.columns.get(rootId) ?? []),
})
```

**`parts/WithStatus.tsx`**

```tsx
import type { ComponentType } from 'react'

type Props = { status: 'idle' | 'busy' | 'failed'; Body: ComponentType }

export const WithStatus = ({ status, Body }: Props) => {
  const busy = status === 'busy'
  return (
    <div aria-busy={busy}>
      {status === 'failed' ? (
        <p role="alert" style={{ margin: 0 }}>
          件数を計算できなくなりました。操作は保存されています。画面を読み込み直してください。
        </p>
      ) : (
        // すぐに終わる計算で点滅しないように、200ミリ秒たってから見せる
        <p style={{ margin: 0, opacity: busy ? 1 : 0, transition: busy ? 'opacity 0s 200ms' : 'none' }}>計算中…</p>
      )}
      <Body />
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

**`parts/move-branch.ts`**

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

組み立ては2つに分かれます。Worker の中を `derivations.ts` が、メインスレッドを `assemble.ts` が受け持ちます。

**`derivations.ts`** Worker の中の組み立て。普通の関数なので、Worker がなくても呼べる

```ts
import type { Task } from './assemble'
import type { Value } from './library/value'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { statusColumns } from './parts/status-columns'
import { visibleColumns } from './parts/visible-columns'

type Inputs = { tasks: Value<Task[]>; picked: Value<string> }

export const derivations = ({ tasks, picked }: Inputs) => {
  const { counts } = countBelow({ items: tasks })
  const { rows } = branchRows({ items: tasks, counts })
  const { columnsOf } = statusColumns({ items: tasks, counts })
  const { visible } = visibleColumns({ rootId: picked, columnsOf })
  // counts は返さない。返した値だけが、メインスレッドへ送られる
  return { rows, visible }
}
```

**`derive.worker.ts`** Worker の入り口

```ts
import { derivations } from './derivations'
import { serve } from './library/serve'

serve(self, derivations)
```

**`assemble.ts`** `derivations` からは型だけを import する。計算のコードは、メインスレッドのバンドルに入らない

```ts
import type { derivations } from './derivations'
import { createApp } from './library/app'
import { remote, type Port } from './library/remote'
import type { Value } from './library/value'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { columnLookup } from './parts/column-lookup'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'
import { TwoPanes } from './parts/TwoPanes'
import { WithStatus } from './parts/WithStatus'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

type Unwrapped<T> = { [K in keyof T]: T[K] extends Value<infer V> ? V : never }
type In = Unwrapped<Parameters<typeof derivations>[0]>
type Out = Unwrapped<ReturnType<typeof derivations>>
type Column = NonNullable<ReturnType<Out['visible']['columns']['get']>>[number]

export const assemble = (first: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>, port: Port) => {
  const app = createApp()

  // 状態と操作
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })

  // 派生状態。計算は Worker の中の derivations.ts が受け持つ
  const empty: Out = { rows: [], visible: { rootId: '', columns: new Map() } }
  const { rows, visible, status } = app.use('派生状態（Worker）', remote<In, Out>(port, empty), {
    tasks: tasks.value,
    picked: picked.value,
  })
  const { rootId, columnsOf } = app.use('列を引く', columnLookup<Column>, { visible })

  // UI。サマリーで選んだ枝の色はすぐ変わり、ボードは結果が届いたときに変わる
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move })
  const Outside = app.show('外側のボード', Board<Status>, { columnsOf, onMove: move, rootId, Inside })
  const Panes = app.show('左右の配置', TwoPanes, { Left: Summary, Right: Outside })
  const Screen = app.show('画面', WithStatus, { status, Body: Panes })

  return { Screen, diagram: app.diagram }
}
```

`diagram()` が、この組み立てから出した図です（手では書いていません）。Worker の中は1つのパーツとして出ます。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["選んだ枝の保存"]
  p3["枝を動かす"]
  p4["派生状態（Worker）"]
  p5["列を引く"]
  p6["サマリー"]
  p7["内側のボード"]
  p8["外側のボード"]
  p9["左右の配置"]
  p10["画面"]
  p1 -->|items| p3
  p1 -->|save| p3
  p1 -->|tasks| p4
  p2 -->|picked| p4
  p4 -->|visible| p5
  p4 -->|rows| p6
  p2 -->|pickedId| p6
  p2 -->|onPick| p6
  p5 -->|columnsOf| p7
  p3 -->|onMove| p7
  p5 -->|columnsOf| p8
  p3 -->|onMove| p8
  p5 -->|rootId| p8
  p7 -->|Inside| p8
  p6 -->|Left| p9
  p8 -->|Right| p9
  p4 -->|status| p10
  p9 -->|Body| p10
```

動かすための残りのファイルです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const worker = new Worker(new URL('./derive.worker.ts', import.meta.url), { type: 'module' })
const { Screen } = assemble(example, localStorage, worker)
createRoot(document.getElementById('root')!).render(<Screen />)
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

検証したのは、派生状態のパーツを直さずに Worker へ移せるかと、それで速くなるかです。結果は、**移せました。ただし、効くのは1万件ほどからで、効果は「メインスレッドが続けて止まる時間」だけです。正しい件数が出るまでの時間は、かえって延びました**。

`node scripts/try-approach.mjs approaches/020-web-worker /tmp/try` で、このファイルのコードを取り出し、型の確認・下の10のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 速さを比べる

作った例を3つの件数で用意し、ビルドしたものを Chromium（1,280×800）で開きました。サマリーの行は250・2,388・7,165行、ボードのカードは56枚です。押してから、正しい件数が出て次の描画が終わるまで、メインスレッドの空きを測り続けました。「止まる」は、その間でいちばん長く続けて止まった時間です。どちらも12回の中央値で、案の順番を逆にして2回測り、2回の値を並べました。単位はミリ秒です。

内側のカード（末端のタスク1件）を動かしたとき：

| | 1,102件 止まる | 1,102件 正しい件数まで | 11,011件 止まる | 11,011件 正しい件数まで | 33,031件 止まる | 33,031件 正しい件数まで |
| --- | --- | --- | --- | --- | --- | --- |
| 001 | 5.5 / 4.9 | 11.2 / 9.6 | 17.1 / 17.2 | 38.3 / 39.4 | 47.9 / 42.8 | 91.1 / 81.1 |
| 003 | 5.4 / 5.4 | 9.1 / 9.3 | 7.5 / 7.4 | 9.3 / 9.3 | 13.2 / 13.2 | 16.7 / 17.4 |
| 020 全部を送る形 | 3.8 / 5.4 | 11.4 / 16.0 | 15.7 / 15.0 | 52.0 / 49.7 | 37.0 / 42.0 | 120.1 / 128.3 |
| **020 この案** | 4.6 / 5.2 | 12.8 / 11.8 | 10.0 / 11.3 | 38.9 / 39.1 | 30.4 / 30.5 | 101.0 / 99.2 |
| 019 | 3.1 / 3.5 | 9.0 / 8.3 | 17.1 / 14.0 | 24.3 / 27.1 | 47.7 / 45.9 | 56.1 / 56.6 |
| 020 ＋ 019 の一覧 | 2.9 / 3.4 | 9.7 / 9.9 | 11.1 / 10.9 | 32.4 / 30.1 | 27.4 / 32.0 | 67.0 / 71.4 |

外側のカード（子を持つタスク）を動かしたときも、003 を含めてほぼ同じ値でした。33,031件で、001 が止まる時間は47.7 / 53.7、この案は25.4 / 27.4でした。

- **1,102件では、効果がない。** 001 でも止まる時間は約5ミリ秒で、Worker に移しても変わらなかった。
- **33,031件で、止まる時間が約3分の2になった。** それでも約30ミリ秒は残る。60fps の1フレーム（約17ミリ秒）には収まらない。
- **正しい件数が出るまでは、33,031件で1〜2割遅くなった。** 2回とも、メインスレッドとの往復の分だけ延びた。
- **11,011件からは、003 のほうが、どちらの時間も短い。** 計算する場所を変えるより、計算する量を減らすほうが効いた。
- **開く時間は、速くならない。** 33,031件で 001 が334 / 287、この案が412 / 438ミリ秒だった。最初はタスクを全部送るため。

### 時間の内訳

33,031件で、処理を1つずつ15回測った中央値です。

| 処理 | 時間（ミリ秒） | この案での場所 |
| --- | --- | --- |
| 派生状態の計算 | 18.7 | Worker |
| 保存（`JSON.stringify` と `setItem`、約279万文字） | 23.7 | メイン |
| 枝を動かすアクション | 2.9 | メイン |
| 変わったタスクを探す | 0.4 | メイン |
| 変わった行を探す | 1.7 | Worker |
| 参考：タスクを全部複製する（`structuredClone`） | 32.8 | （送らない） |

- **全部を送ると、複製のほうが計算より長い。** 複製の32.8ミリ秒には、送る側と受け取る側の両方が入っている。変わった分だけを送ることが、この方式の前提になる。
- **残っている時間のほとんどは、保存だった。** `localStorage` は Worker の中では使えないので、移せない。

### そのほか

- **派生状態の3個のパーツは、1文字も直していない。** 001 の8個のパーツと共通ライブラリの2ファイルが、001 のファイルと一致した。
- **古い結果に戻らない。** 100通りの不規則な操作（状態の変更・追加・枝の選択、それぞれ40手）で、画面に出る結果はいつもどれか1つの時点の state と一致し、時点は前に戻らず、最後は最新の state にそろった。「返事を待つ」処理を外すと、テストが失敗することも確かめた。
- **続けて押しても、操作は消えない。** 33,031件の例で、画面が追いつかないうちに20回押しても、最後の件数は合った。
- **Worker を読み込めないと、画面に出る。** Chromium で Worker のファイルの読み込みを失敗させると、メッセージだけが出て、サマリーもボードも出なかった。
- **Worker の中の例外も、画面に出る。** 最後に届いた結果は残り、その後の操作も保存された。
- **リロードしても続けられる。** 選んだ枝とタスクが復元され、選んだ枝のボードが出た。
- **React Compiler が効く。** 4つの UI のパーツが、全部変換された。

作りながら分かったこと：

- **結果に「どの枝を計算したか」も入れる必要があった。** ボードの `rootId` にメインスレッドの選んだ枝を渡すと、その枝の列がまだ届いていないので、空のボードが一度出る。結果に入れた `rootId` を使うと、前のボードを出したまま待てる。
- **派生状態のパーツが毎回新しい行を作るので、参照の比較では差が出せない。** 中身を1段だけ比べることにした。この比較は Worker の中で行うので、メインスレッドは止まらない。
- **`derivations` は普通の関数なので、テストでは Worker なしで呼び、正しい結果として使えた。**

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { assemble, type Task } from './assemble'
import { derivations } from './derivations'
import { example } from './example'
import { diff } from './library/patch'
import { remote, type Port } from './library/remote'
import { serve } from './library/serve'
import { state, type Value } from './library/value'

afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}

/** 返事が届く時点を、テストから決められる Worker。データは本物と同じく structuredClone で複製する。 */
const fakeWorker = (build: Parameters<typeof serve>[1] = derivations as never) => {
  const inbox: unknown[] = []
  const listeners = { message: (_: MessageEvent) => {}, error: () => {} }
  let handle = (_: MessageEvent) => {}
  serve(
    {
      postMessage: (data) => listeners.message(new MessageEvent('message', { data: structuredClone(data) })),
      addEventListener: (_, listen) => (handle = listen),
    },
    build,
  )
  const port = {
    postMessage: (data) => void inbox.push(structuredClone(data)),
    addEventListener: (type: 'message' | 'error', listen: (event: MessageEvent) => void) =>
      void Object.assign(listeners, { [type]: listen }),
  } as Port
  /** 届いているメッセージを1つ処理して、返事をする。 */
  const answer = () => {
    const [data] = inbox.splice(0, 1)
    try {
      handle(new MessageEvent('message', { data }))
    } catch {
      listeners.error()
    }
  }
  return { port, inbox, answer }
}

const open = (storage = memory()) => {
  const worker = fakeWorker()
  const { Screen } = assemble(example, storage, worker.port)
  const view = render(<Screen />)
  const answer = () => act(worker.answer)
  answer()
  return { ...worker, answer, storage, view }
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(11)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('上位のカードを動かすと、返事が届いたときに、ボードとサマリーが一緒に変わる', () => {
  const { answer, view } = open()
  press('古いデータの移行を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  expect(columnOf('古いデータの移行')).toBe('これから')
  expect(view.container.querySelector('[aria-busy="true"]')).not.toBeNull()
  answer()
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(view.container.querySelector('[aria-busy="true"]')).toBeNull()
})

test('内側のボードで動かしても、外側のカードとサマリーが合う', () => {
  const { answer } = open()
  press('取引先の移行を終わったへ')
  answer()
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 2')
  expect(columnOf('古いデータの移行')).toBe('進行中')
})

test('枝を選ぶと、サマリーの色はすぐ変わり、ボードは返事が届くまで前の枝を出す', () => {
  const { answer, storage } = open()
  fireEvent.click(branch(/^入力の確認/))
  expect(branch(/^入力の確認/).getAttribute('aria-pressed')).toBe('true')
  expect(columnOf('古いデータの移行')).toBe('これから')
  answer()
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
  press('与信の照合を進行中へ')
  answer()
  cleanup()
  open(storage)
  expect(branch(/^入力の確認/).getAttribute('aria-pressed')).toBe('true')
  expect(columnOf('与信の照合')).toBe('進行中')
})

test('返事を待つ間に続けて動かしても、送るのは1つずつで、最後の結果にそろう', () => {
  const { answer, inbox } = open()
  press('取引先の移行を終わったへ')
  press('受注の移行を終わったへ')
  press('利用者への案内を終わったへ')
  expect(inbox).toHaveLength(1)
  answer()
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 3 / 7')
  expect(inbox).toHaveLength(1)
  answer()
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 5 / 7')
  expect(inbox).toHaveLength(0)
})

const spread = (_: string, value: unknown) => (value instanceof Map ? [...value] : value)
const equal = (a: unknown, b: unknown) => JSON.stringify(a, spread) === JSON.stringify(b, spread)

/** 種を決めた乱数。失敗したときに、同じ順番でもう一度動かせる。 */
const random = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2 ** 32
}

test('不規則に操作しても、結果はいつもどれか1つの時点と一致し、時点は戻らない', () => {
  const STATUSES = ['todo', 'doing', 'done'] as const
  for (let seed = 0; seed < 100; seed += 1) {
    const next = random(seed)
    const pick = <T,>(from: readonly T[]) => from[Math.floor(next() * from.length)]!
    const tasks = state<Task[]>(example)
    const picked = state(example[0]!.id)
    const { port, inbox, answer } = fakeWorker()
    const empty = { rows: [] as unknown, visible: undefined as unknown }
    const { rows, visible, status } = remote<{ tasks: Task[]; picked: string }, typeof empty>(port, empty)({
      tasks: tasks.value,
      picked: picked.value,
    })
    const now = () => {
      const made = derivations({ tasks: tasks.value, picked: picked.value })
      return structuredClone({ rows: made.rows.getState(), visible: made.visible.getState() })
    }
    const moments = [now()]
    let shown = 0
    const check = () => {
      const result = { rows: rows.getState(), visible: visible.getState() }
      const at = moments.findIndex((moment, i) => i >= shown && equal(moment, result))
      expect(at).toBeGreaterThanOrEqual(shown)
      shown = at
    }
    answer()
    check()
    for (let step = 0; step < 40; step += 1) {
      const dice = next()
      if (dice < 0.4) {
        const id = pick(example).id
        const to = pick(STATUSES)
        tasks.set(tasks.value.getState().map((t) => (t.id === id ? { ...t, status: to } : t)))
        moments.push(now())
      } else if (dice < 0.5) {
        // 件数が変わると、差ではなく全部を送る
        const id = `new${step}`
        tasks.set([...tasks.value.getState(), { id, parentId: pick(example).id, title: id, status: 'todo' }])
        moments.push(now())
      } else if (dice < 0.6) {
        picked.set(pick(example).id)
        moments.push(now())
      } else if (inbox.length > 0) {
        answer()
        check()
      }
      expect(inbox.length).toBeLessThanOrEqual(1)
    }
    while (inbox.length > 0) answer()
    expect({ rows: rows.getState(), visible: visible.getState() }).toEqual(moments.at(-1))
    expect(status.getState()).toBe('idle')
  }
})

test('1件動かしたときに送るのは、変わったタスクと、変わった行だけ', () => {
  const { answer, inbox } = open()
  press('取引先の移行を終わったへ')
  expect(inbox).toEqual([{ tasks: { at: [8], items: [{ ...example[8], status: 'done' }] } }])
  answer()
  const before = [{ id: 'a', n: 1 }, { id: 'b', n: 1 }]
  expect(diff(before, [{ id: 'a', n: 1 }, { id: 'b', n: 2 }])).toEqual({ at: [1], items: [{ id: 'b', n: 2 }] })
  expect(diff(before, structuredClone(before))).toBeUndefined()
})

test('Worker の中で例外が出ると、画面で知らせ、最後の結果を残し、その後の操作も保存する', () => {
  let broken = false
  const worker = fakeWorker((inputs) => {
    const { rows, visible } = derivations(inputs as never)
    const getState = () => {
      if (broken) throw new Error('計算の不具合')
      return rows.getState()
    }
    return { visible, rows: { ...rows, getState } }
  })
  const storage = memory()
  const { Screen } = assemble(example, storage, worker.port)
  render(<Screen />)
  act(worker.answer)
  broken = true
  press('取引先の移行を終わったへ')
  act(worker.answer)
  expect(screen.getByRole('alert').textContent).toContain('件数を計算できなくなりました')
  press('利用者への案内を終わったへ')
  expect(worker.inbox).toHaveLength(0)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  const saved: Task[] = JSON.parse(storage.getItem('tasks')!)
  expect(saved.filter((t) => t.status === 'done').map((t) => t.title)).toEqual(
    expect.arrayContaining(['取引先の移行', '利用者への案内']),
  )
})

test('つなぎ間違いは、型エラーになる', () => {
  const { port } = fakeWorker()
  const make = remote<{ picked: string }, { n: number }>(port, { n: 0 })
  // @ts-expect-error 入力の型が違う
  void (() => make({ picked: state(1).value }))
  // @ts-expect-error 入力を渡していない
  void (() => make({}))
  // @ts-expect-error 結果にない値
  void (() => make({ picked: state('a').value }).rows)
  // @ts-expect-error 派生状態のパーツの引数が足りない
  void (() => derivations({ picked: state('a').value }))
  const n: () => Value<number> = () => make({ picked: state('a').value }).n
  void n
})

test('依存関係の図に、Worker へ渡す値と受け取る値が出る', () => {
  const text = assemble(example, memory(), fakeWorker().port).diagram()
  expect(text).toContain('派生状態（Worker）')
  expect(text).toContain('-->|tasks|')
  expect(text).toContain('-->|visible|')
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [003 signals](../003-shared-table/README.md) | [019 list virtualization](../019-virtual-list/README.md) | 020 この案 |
| --- | --- | --- | --- | --- |
| 減らすもの | なし | 計算と再レンダリング | DOM の要素と、描画するコンポーネント | メインスレッドで行う計算 |
| 派生状態を計算する場所 | メインスレッド | メインスレッド | メインスレッド | Worker |
| 操作した直後の件数 | すぐ正しい | すぐ正しい | すぐ正しい | 結果が届くまで、1つ前の値 |
| 派生状態のパーツ | 普通の関数 | フィールドごとに書く | 001 のまま | 001 のまま |

Worker との通信は、Comlink のようなライブラリでも書けます。ただし Comlink は関数の呼び出しを非同期にするもので、差だけを送ることや、返事を待つ間の更新をまとめることは、別に書く必要があります。

**使うとよい場合**：件数が1万件を超え、派生状態の計算が数十ミリ秒かかり、001 のパーツを書き直したくないとき。クリティカルパスのような、差分では計算しにくい重い処理を足すときにも向く見込みです（試していません）。件数を数えるだけなら、003 のほうが速いです。

## 弱い点とオーナーの指摘

弱い点：

- **保存が、メインスレッドに残る。** 33,031件では、1件動かすたびに全件を文字列にするので約24ミリ秒かかる。計算を移しても、いちばん長い処理が残った。→ A-023（#279）で、変わった分だけを保存する方式を試す。
- **操作した直後は、1つ前の件数が出る。** 33,031件で約0.1秒。動かしたカードも、その間は元の列に残る。013 のように先に画面へ反映すれば隠せるが、件数の計算をメインスレッドにも書くことになる。
- **タスクを2か所に持つ。** Worker にも全件の複製があるので、メモリーが増える（量は測っていない）。
- **派生状態を足すとき、送れる形かを考える必要がある。** 関数を返すパーツは、`visible-columns` のような変換が要る。関数を返しても型エラーにはならず、実行時に `DataCloneError` になる。
- **`visible-columns` は、ボードが2段であることを前提にしている。** 005 のように深くまで開くには、開いている枝の ID も Worker へ送る。
- **タスクの追加・削除・並べ替えには弱い。** 長さが変わると全件を送り、並べ替えると動いた分を全部送る。
- **Worker が止まったら、自動では戻らない。** メッセージを出すだけで、起動し直さない。
- **Worker の中で終わらない計算を止める方法がない。** 「計算中…」が出たままになる。
- **測ったのは、4コアの環境だけ。** コアの少ない端末では、差が縮む見込み。

オーナーの指摘：まだありません。
