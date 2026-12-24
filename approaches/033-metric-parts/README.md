# 033 集計項目を、1項目1パーツの小さい定義で足す

## 狙い

上位のタスクの集計項目を、「作業1件の値」「2つの値の合わせ方」「結果の作り方」の3つの純粋関数で定義し、木をたどる計算は1つのパーツに任せるアーキテクチャです。

- **構成**：001 の依存性注入に、集計項目（`Metric`）の型を足す。項目は1つずつ別のパーツにし、`roll-up` が渡された項目を木の下から合わせる。`MetricList` は、結果の `label` と `text` を並べるだけの Presentational コンポーネント
- **状態の持ち方**：store に持つのは、タスク・選んだ枝・今日の日付。集計の結果は派生状態で、保存しない。カードを置く列も、集計の1つとして計算する
- **データフロー**：タスクか日付の更新 → `roll-up` が木を1回たどり、全部の項目を計算する → `cellsOf(id)` → `MetricList` → サマリーの行と上位のカード
- **依存の向き**：パーツどうしは import しない。項目のパーツは木も画面も知らず、`roll-up` と UI のパーツは、どの項目があるかを知らない。並べる項目は、組み立ての `metrics.ts` だけが決める
- **トレードオフ**：項目を足すときは、パーツを1つ書いて `metrics.ts` に並べるだけで済み、前からあるパーツを直さない。一方、書けるのは「2つの値を合わせる」形の項目だけで、1件の更新でも全件を計算し直す

## 全体の形

```mermaid
flowchart LR
  subgraph M["集計項目のパーツ"]
    direction TB
    A["progress"]
    B["late-count"]
    C["remaining-days など"]
  end
  L["metrics.ts（組み立て）<br/>どの項目を、どの順に出すか"]
  R["roll-up<br/>木を下から1回たどる"]
  T["タスクの store"]
  U["MetricList<br/>label と text を並べる"]
  V["BranchList・Board<br/>Details に置くだけ"]
  M --> L --> R
  T --> R
  R -->|cellsOf| U
  U -->|Details| V
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value`・`library/metric` と React だけ。
2. `join` は、合わせる順番と組み合わせ方が変わっても、同じ値になるように書く（数学でいう結合法則と交換法則）。枝の分け方は、タスクごとに違うため。
3. `join` は引数を書き換えず、新しい値を返す。子の値を、親の最初の値としてそのまま使うため。
4. 割り算や丸めは `join` でせず、最後の `read` でする。平均どうしの平均は、全体の平均と合わない。
5. 項目が使うプロパティは、`due: string | null` のように必須で宣言する。`due?: string` と書くと、`due` のないタスクを渡しても型エラーにならない。

## 共通ライブラリ

3ファイル、161行です。`metric.ts`（46行）を足しました。`value.ts` と `app.ts` は 001 のままです。

**`library/metric.ts`** 集計項目の型と、複数の項目を1つにまとめる関数

```ts
/** 途中の値を並べて持ち、番号で読み書きする。R は、読み出した結果の型。 */
type Totals<T, R> = {
  start: (at: number, item: T) => void
  add: (to: number, from: number) => void
  read: (at: number) => R
}

/** 集計の1項目。件数を渡すと、途中の値の入れ物を作る。途中の値の型は、外から見えない。 */
export type Metric<T, R> = (size: number) => Totals<T, R>

type Spec<T, S, R> = {
  /** 末端の1件の値 */
  of: (item: T) => S
  /** 2つの値の合わせ方。引数は書き換えず、新しい値を返す。 */
  join: (a: S, b: S) => S
  /** 合わせ終わった値から、結果を作る */
  read: (total: S) => R
}

export const metric =
  <T, S extends {} | null, R>({ of, join, read }: Spec<T, S, R>): Metric<T, R> =>
  (size) => {
    const totals = new Array<S | undefined>(size)
    return {
      start: (at, item) => {
        totals[at] = of(item)
      },
      add: (to, from) => {
        const before = totals[to]
        totals[to] = before === undefined ? totals[from] : join(totals[from]!, before)
      },
      read: (at) => read(totals[at]!),
    }
  }

/** 複数の項目を、1つの項目にまとめる。結果は配列になる。 */
export const together =
  <T, R>(metrics: Metric<T, R>[]): Metric<T, R[]> =>
  (size) => {
    const each = metrics.map((make) => make(size))
    return {
      start: (at, item) => each.forEach((m) => m.start(at, item)),
      add: (to, from) => each.forEach((m) => m.add(to, from)),
      read: (at) => each.map((m) => m.read(at)),
    }
  }
```

- **途中の値の型 `S` は、`Metric<T, R>` に出てきません。** `{ done, all }` を持つ項目も、日付を持つ項目も、同じ `Metric<Task, Cell>[]` に並べられます。値の配列をクロージャーに入れたので、`any` も型アサーションも要りません。
- **`together` の結果も、また1つの `Metric` です。** `roll-up` は、項目が1つか20個かを知らずに、木を1回だけたどります。
- **タスク管理のことは何も知りません。** 「番号 `from` の値を、番号 `to` に合わせる」だけで、木の形も `status` も出てきません。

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

16個です。3個は 001 のまま、4個を直し、9個を足しました。001 の `count-below` は、要らなくなったので外しました。

| パーツ | 引数・Props | 001 からの変更 |
| --- | --- | --- |
| `saved-value` `move-branch` `TwoPanes` | 001 と同じ | なし |
| `branch-rows` 枝を行に並べる | `items` | 件数の計算を外した（+3 −8） |
| `status-columns` 状態の列に分ける | `items` `statusOf` | 件数の代わりに、状態を受け取る（+5 −9） |
| `BranchList` 枝の一覧 | 001 の Props と `Details` | 件数の代わりに `Details` を置く（+13 −4） |
| `Board` 列とカード | 001 の Props と `Details` | 件数の代わりに `Details` を置く（+6 −3） |
| `roll-up` 項目を木の下から合わせる | `items` `metric` | 新規（22行） |
| `overall-status` 上位の状態 | （なし） | 新規（11行） |
| `progress` 完了の件数 | （なし） | 新規（8行） |
| `late-count` 遅れの件数 | `today` | 新規（11行） |
| `next-due` 次の期限 | （なし） | 新規（11行） |
| `remaining-days` 残りの人日 | （なし） | 新規（16行） |
| `effort-rate` 工数の消化 | （なし） | 新規（15行） |
| `current-date` 今日の日付 | `now` | 新規（12行） |
| `MetricList` 項目を並べる | `id` `cellsOf` | 新規（14行） |

行数は、字下げだけの変更を除いた数です。

### 集計項目のパーツ

**`parts/progress.ts`**

```ts
import { metric } from '../library/metric'

export const progress = () =>
  metric({
    of: (task: { status: string }) => ({ done: task.status === 'done' ? 1 : 0, all: 1 }),
    join: (a, b) => ({ done: a.done + b.done, all: a.all + b.all }),
    read: ({ done, all }) => ({ label: '完了', text: `${done} / ${all}`, alert: false }),
  })
```

**`parts/late-count.ts`**

```ts
import { metric } from '../library/metric'

type Item = { status: string; due: string | null }

/** 日付は YYYY-MM-DD。期限の当日は、まだ遅れに数えない。 */
export const lateCount = (today: string) =>
  metric({
    of: ({ status, due }: Item): number => (status !== 'done' && due !== null && due < today ? 1 : 0),
    join: (a, b) => a + b,
    read: (late) => ({ label: '遅れ', text: `${late}件`, alert: late > 0 }),
  })
```

**`parts/next-due.ts`**

```ts
import { metric } from '../library/metric'

type Item = { status: string; due: string | null }

/** 終わっていない作業の、いちばん早い期限。 */
export const nextDue = () =>
  metric({
    of: ({ status, due }: Item) => (status === 'done' ? null : due),
    join: (a, b) => (a === null ? b : b === null || a < b ? a : b),
    read: (due) => ({ label: '次の期限', text: due ?? '—', alert: false }),
  })
```

**`parts/remaining-days.ts`**

```ts
import { metric } from '../library/metric'

type Item = { status: string; days: number | null }

/** 見積もりのない作業は 0 日とせず、件数を別に数えて出す。 */
export const remainingDays = () =>
  metric({
    of: ({ status, days }: Item) =>
      status === 'done' ? { days: 0, unknown: 0 } : { days: days ?? 0, unknown: days === null ? 1 : 0 },
    join: (a, b) => ({ days: a.days + b.days, unknown: a.unknown + b.unknown }),
    read: ({ days, unknown }) => ({
      label: '残り',
      text: `${days}人日${unknown > 0 ? `＋見積もりなし${unknown}件` : ''}`,
      alert: false,
    }),
  })
```

**`parts/effort-rate.ts`**

```ts
import { metric } from '../library/metric'

type Item = { status: string; days: number | null }

/** 終わった作業の割合を、件数ではなく見積もりの人日で出す。割るのは、合わせ終わってから。 */
export const effortRate = () =>
  metric({
    of: ({ status, days }: Item) => ({ done: status === 'done' ? (days ?? 0) : 0, all: days ?? 0 }),
    join: (a, b) => ({ done: a.done + b.done, all: a.all + b.all }),
    read: ({ done, all }) => ({
      label: '工数の消化',
      text: all === 0 ? '—' : `${Math.floor((done / all) * 100)}%`,
      alert: false,
    }),
  })
```

**`parts/overall-status.ts`**

```ts
import { metric } from '../library/metric'

type Status = 'todo' | 'doing' | 'done'

/** 全部が同じ状態ならその状態、混ざっていれば進行中。 */
export const overallStatus = () =>
  metric({
    of: (task: { status: Status }) => task.status,
    join: (a, b): Status => (a === b ? a : 'doing'),
    read: (status) => status,
  })
```

`overall-status` は画面に出す項目ではなく、カードを置く列を決めます。001 は、3つの件数を数えてから列を決めていました。同じ形で書けたので、件数の型 `{ todo, doing, done }` は、どのパーツにもなくなりました。

`remaining-days` は、進行中の作業を、見積もりの全部が残っているものとして数えます。途中までの実績を持つプロパティがないためです。

### 木をたどるパーツと、日付のパーツ

**`parts/roll-up.ts`**

```ts
import type { Metric } from '../library/metric'
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null }
type Needs<T extends Item, R> = { items: Value<T[]>; metric: Value<Metric<T, R>> }

export const rollUp = <T extends Item, R>({ items, metric }: Needs<T, R>) => {
  const resultOf = derive([items, metric], (all, make) => {
    const at = new Map(all.map((t, i) => [t.id, i]))
    const parents = new Set(all.map((t) => t.parentId))
    const totals = make(all.length)
    // 親は子より前に並んでいるので、後ろから足し上げる
    for (let i = all.length - 1; i >= 0; i--) {
      const t = all[i]!
      if (!parents.has(t.id)) totals.start(i, t)
      const above = t.parentId === null ? undefined : at.get(t.parentId)
      if (above !== undefined) totals.add(above, i)
    }
    return (id: string): R => totals.read(at.get(id)!)
  })
  return { resultOf }
}
```

**`parts/current-date.ts`**

```ts
import { state } from '../library/value'

/** 今日の日付（YYYY-MM-DD）。開いたまま日付が変わっても、1分以内に新しくなる。 */
export const currentDate = ({ now }: { now: () => Date }) => {
  const read = () => {
    const d = now()
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
  }
  const { value, set } = state(read())
  setInterval(() => set(read()), 60_000)
  return { today: value }
}
```

### UI のパーツ

**`parts/MetricList.tsx`**

```tsx
type Cell = { label: string; text: string; alert: boolean }
type Props = { id: string; cellsOf: (id: string) => Cell[] }

export const MetricList = ({ id, cellsOf }: Props) => {
  return (
    <span style={{ display: 'flex', flexWrap: 'wrap', gap: '0 10px', fontSize: 12, color: '#4a5565' }}>
      {cellsOf(id).map((cell) => (
        <span key={cell.label} style={cell.alert ? { color: '#b42318', fontWeight: 700 } : undefined}>
          {cell.label} {cell.text}
        </span>
      ))}
    </span>
  )
}
```

**`parts/BranchList.tsx`**

```tsx
import type { ComponentType } from 'react'

type Row = { id: string; title: string; depth: number }
type Props = {
  rows: Row[]
  pickedId: string
  onPick: (id: string) => void
  /** 行の中に出すもの。渡さなければ何も出ない。 */
  Details?: ComponentType<{ id: string }>
}

export const BranchList = ({ rows, pickedId, onPick, Details }: Props) => {
  return (
    <nav aria-label="上位のタスク">
      {rows.map((row) => (
        <button
          key={row.id}
          aria-pressed={row.id === pickedId}
          onClick={() => onPick(row.id)}
          style={{ display: 'block', width: '100%', textAlign: 'left', paddingLeft: 8 + row.depth * 16 }}
        >
          {row.title}
          {Details && <Details id={row.id} />}
        </button>
      ))}
    </nav>
  )
}
```

**`parts/Board.tsx`**

```tsx
import type { ComponentType } from 'react'

type Card = { id: string; title: string; upper: boolean }
type Column<Id extends string> = { id: Id; label: string; cards: Card[] }
type Props<Id extends string> = {
  rootId: string
  columnsOf: (rootId: string) => Column<Id>[]
  onMove: (cardId: string, to: Id) => void
  /** 上位のカードの、名前の下に出すもの。渡さなければ何も出ない。 */
  Details?: ComponentType<{ id: string }>
  /** 上位のカードの中に出すもの。渡さなければ何も出ない。 */
  Inside?: ComponentType<{ rootId: string }>
}

export const Board = <Id extends string>({ rootId, columnsOf, onMove, Details, Inside }: Props<Id>) => {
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
              {card.title}
              {card.upper && Details && <Details id={card.id} />}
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

`BranchList` と `Board` は、`Details` に `id` を渡すだけです。何が表示されるかを知らないので、項目が増えても直しません。

### 残りのパーツ

**`parts/branch-rows.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }

export const branchRows = ({ items }: { items: Value<Item[]> }) => {
  const rows = derive([items], (all) => {
    const parents = new Set(all.map((t) => t.parentId))
    const depth = new Map<string | null, number>([[null, -1]])
    for (const t of all) depth.set(t.id, (depth.get(t.parentId) ?? -1) + 1)
    return all
      .filter((t) => parents.has(t.id))
      .map((t) => ({ id: t.id, title: t.title, depth: depth.get(t.id)! }))
  })
  return { rows }
}
```

**`parts/status-columns.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Status = 'todo' | 'doing' | 'done'
type Needs = { items: Value<Item[]>; statusOf: Value<(id: string) => Status> }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

export const statusColumns = ({ items, statusOf }: Needs) => {
  const columnsOf = derive([items, statusOf], (all, status) => {
    const children = Map.groupBy(all, (t) => t.parentId)
    return (rootId: string) => {
      const cards = (children.get(rootId) ?? []).map((t) => {
        return { id: t.id, title: t.title, upper: children.has(t.id), status: status(t.id) }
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

**`parts/saved-value.ts`** 001 と同じ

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

**`parts/move-branch.ts`** 001 と同じ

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

どの項目をどこに出すかは、`metrics.ts` だけに書きます。サマリーは幅が狭いので2つ、カードには5つを並べました。

**`metrics.ts`**

```ts
import type { Task } from './assemble'
import type { Metric } from './library/metric'
import { effortRate } from './parts/effort-rate'
import { lateCount } from './parts/late-count'
import { nextDue } from './parts/next-due'
import { progress } from './parts/progress'
import { remainingDays } from './parts/remaining-days'

export type Cell = { label: string; text: string; alert: boolean }

/** サマリーの行に出す項目。この順に並ぶ。 */
export const summaryMetrics = (today: string): Metric<Task, Cell>[] => [progress(), lateCount(today)]

/** 上位のカードに出す項目。この順に並ぶ。 */
export const cardMetrics = (today: string): Metric<Task, Cell>[] => [
  progress(),
  lateCount(today),
  nextDue(),
  remainingDays(),
  effortRate(),
]
```

`Metric<Task, Cell>[]` と書いてあるので、タスクにないプロパティを使う項目や、`label` のない結果を返す項目を並べると、ここで型エラーになります。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { together } from './library/metric'
import { derive, state } from './library/value'
import { cardMetrics, summaryMetrics, type Cell } from './metrics'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { currentDate } from './parts/current-date'
import { MetricList } from './parts/MetricList'
import { moveBranch } from './parts/move-branch'
import { overallStatus } from './parts/overall-status'
import { rollUp } from './parts/roll-up'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'

type Status = 'todo' | 'doing' | 'done'
export type Task = {
  id: string
  parentId: string | null
  title: string
  status: Status
  /** 見積もり（人日）。なければ null */
  days: number | null
  /** 期限（YYYY-MM-DD）。なければ null */
  due: string | null
}

export const assemble = (
  first: Task[],
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  now: () => Date = () => new Date(),
) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })
  const { today } = app.use('今日の日付', currentDate, { now })

  // 集計。同じ rollUp を、項目を替えて3回使う
  const items = tasks.value
  const status = app.use('上位の状態', rollUp<Task, Status>, { items, metric: state(overallStatus()).value })
  const summary = app.use('サマリーの集計', rollUp<Task, Cell[]>, {
    items,
    metric: derive([today], (date) => together(summaryMetrics(date))),
  })
  const cards = app.use('カードの集計', rollUp<Task, Cell[]>, {
    items,
    metric: derive([today], (date) => together(cardMetrics(date))),
  })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items, save: tasks.set })
  const { rows } = app.use('枝の行', branchRows, { items })
  const { columnsOf } = app.use('状態の列', statusColumns, { items, statusOf: status.resultOf })

  // UI
  const RowDetails = app.show('行の集計項目', MetricList, { cellsOf: summary.resultOf })
  const CardDetails = app.show('カードの集計項目', MetricList, { cellsOf: cards.resultOf })
  const Summary = app.show('サマリー', BranchList, {
    rows,
    pickedId: picked.value,
    onPick: picked.set,
    Details: RowDetails,
  })
  const board = { columnsOf, onMove: move, Details: CardDetails }
  const Inside = app.show('内側のボード', Board<Status>, board)
  const Outside = app.show('外側のボード', Board<Status>, { ...board, rootId: picked.value, Inside })
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right: Outside })

  return { Screen, diagram: app.diagram }
}
```

`rollUp` は、列を決める状態・サマリーの行・カードの3か所で使っています。`today` が変わると項目を作り直すので、タスクを動かさなくても遅れが計算し直されます。

`diagram()` が、この組み立てから出した図です。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["選んだ枝の保存"]
  p3["今日の日付"]
  p4["上位の状態"]
  p5["サマリーの集計"]
  p6["カードの集計"]
  p7["枝を動かす"]
  p8["枝の行"]
  p9["状態の列"]
  p10["行の集計項目"]
  p11["カードの集計項目"]
  p12["サマリー"]
  p13["内側のボード"]
  p14["外側のボード"]
  p15["画面"]
  p1 -->|items| p4
  p1 -->|items| p5
  p1 -->|items| p6
  p1 -->|items| p7
  p1 -->|save| p7
  p1 -->|items| p8
  p1 -->|items| p9
  p4 -->|statusOf| p9
  p5 -->|cellsOf| p10
  p6 -->|cellsOf| p11
  p8 -->|rows| p12
  p2 -->|pickedId| p12
  p2 -->|onPick| p12
  p10 -->|Details| p12
  p9 -->|columnsOf| p13
  p7 -->|onMove| p13
  p11 -->|Details| p13
  p9 -->|columnsOf| p14
  p7 -->|onMove| p14
  p11 -->|Details| p14
  p2 -->|rootId| p14
  p13 -->|Inside| p14
  p12 -->|Left| p15
  p14 -->|Right| p15
```

**`main.tsx`** 001 と同じ

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 001 と同じ例のデータに、見積もりと期限を付けたもの

```ts
import type { Task } from './assemble'

/** 枝ごとに深さと件数が違う例。[深さ, 名前, 状態, 見積もり, 期限]。状態から後は、いちばん下の作業だけが持つ。 */
const LINES: [number, string, Task['status']?, (number | null)?, (string | null)?][] = [
  [0, '受注システムの入れ替え'],
  [1, '受注の受付'],
  [2, '画面の設計', 'done', 5, '2026-12-11'],
  [2, '入力の確認'],
  [3, '必須の項目', 'done', 2, '2026-12-16'],
  [3, '在庫との照合', 'doing', 6, '2026-12-22'],
  [3, '与信の照合', 'todo', 4, '2027-01-08'],
  [1, '古いデータの移行'],
  [2, '取引先の移行', 'todo', 8, '2027-01-15'],
  [2, '受注の移行', 'todo', null, '2027-01-29'],
  [1, '利用者への案内', 'todo', 3, null],
]

const above: string[] = []
export const example: Task[] = LINES.map(([depth, title, status, days, due], i) => {
  const id = `t${i + 1}`
  above[depth] = id
  const parentId = above[depth - 1] ?? null
  return { id, parentId, title, status: status ?? 'todo', days: days ?? null, due: due ?? null }
})
```

## 確かめたこと

検証したのは、集計項目を小さい定義に分ければ、前からあるパーツを直さずに、項目を足せるかです。結果は、**足せました。ただし、2つの値を合わせていける項目に限ります**。

`node scripts/try-approach.mjs approaches/033-metric-parts /tmp/try` で、このファイルのコードを取り出し、型の確認・下の11のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 項目を1つ足すときに直すもの

001 には「遅れの件数」を、この案には「1件の平均の見積もり」を、実際に足して比べました。

| | 001 | 033 この案 |
| --- | --- | --- |
| 直した、前からあるパーツ | 4個（`count-below` `branch-rows` `status-columns` `BranchList`） | 0個 |
| 足したパーツ | 0個 | 1個 |
| 直した、組み立てのファイル | `assemble.ts` | `metrics.ts` に2行 |

例のデータと `main.tsx` の変更は、除いて数えました。この案の下の11のテストは、項目を足した後も直さずに通ります。タスクに新しいプロパティが要る項目なら、どちらの形でも、`Task` の型とデータも直します。

### 計算の時間

`roll-up` だけを替え、3つの形を同じ項目・同じ更新で動かしました。結果は3つとも同じでした。値は、末端の作業1件の状態を変えてから、上位のタスク全部の結果を読み終わるまでの中央値です（Node.js 22、2回の測定のうち1回目）。

| | 1項目 | 5項目 | 20項目 |
| --- | --- | --- | --- |
| 1,102件：項目ごとに木をたどる | 0.13ミリ秒 | 1.07ミリ秒 | 5.22ミリ秒 |
| 1,102件：全部の項目を1回でたどる（この案） | 0.16ミリ秒 | 0.37ミリ秒 | 0.99ミリ秒 |
| 1,102件：変わった枝だけを計算し直す | 0.03ミリ秒 | 0.08ミリ秒 | 0.24ミリ秒 |
| 11,020件：項目ごとに木をたどる | 2.6ミリ秒 | 17.1ミリ秒 | 86.7ミリ秒 |
| 11,020件：全部の項目を1回でたどる（この案） | 3.3ミリ秒 | 9.6ミリ秒 | 39.0ミリ秒 |
| 11,020件：変わった枝だけを計算し直す | 0.4ミリ秒 | 1.3ミリ秒 | 6.8ミリ秒 |

- **項目が5つ以上なら、1回でたどるほうが速い。** 1つだけなら、まとめる手間の分、わずかに遅い。
- **いちばん速いのは、変わった枝だけを計算し直す形。** それでも選ばなかったのは、1,000件ほどなら差が1ミリ秒に届かず、前回の木と値を持ち続けるコードが要るため。1万件で項目が多いなら、こちらにする。`roll-up` の差し替えと、`metric.ts` に途中の値を消す関数を1つ足すことで済む見込み。項目のパーツは変わらない。

### 書ける項目と、書けない項目

| 項目 | 書けるか | 途中の値 |
| --- | --- | --- |
| 合計・件数 | 書ける | 数 |
| 最大・最小（次の期限） | 書ける | 値1つ |
| 割合・平均 | 書ける | 分子と分母。割るのは `read` |
| 種類の数 | 書けるが、重い | 値の `Set`。上位ほど大きくなる |
| 中央値 | 書けるが、重い | 値の配列。上位ほど大きくなる |

重い2つは、11,020件で最初に計算する時間が、合計の2.9ミリ秒に対し、種類の数で13.5ミリ秒、中央値で15.0ミリ秒でした。上位のタスク自身の値（上位に決めた期限など）や、タスクどうしの前後関係を使う項目は、`of` が末端の作業しか受け取らないので書けません。

### 書き間違いは、どこで見つかるか

わざと15件の間違いを入れました。

| 見つかる場所 | 件数 | 間違い |
| --- | --- | --- |
| 型 | 5件 | タスクにないプロパティを使う、`of` と `join` の型が違う、`join` が違う形を返す、結果に `label` がない、`null` のまま足す |
| 「枝の分け方によらず同じ値になるか」のテスト | 7件 | 平均の平均、割合の平均、途中の丸め、引き算、片方だけを残す、並び順に頼る文字の連結、引数の書き換え |
| どちらでも見つからない | 3件 | 完了を除き忘れる、期限の当日も遅れにする、合わせるたびに1多く足す |

2つ目のテストは、項目の中身を知らずに、`metrics.ts` に並べた項目の全部に当たります。項目を足した人が、このテストを書き足す必要はありません。3つ目は、項目ごとに期待する値を書いたテストで見つけます。

### 画面

Chromium（1,280×800、ヘッドレス）で動かした結果です。

- **サマリーとカードの項目は、いつも合う。** 1,102件（上位242件）と11,020件（上位2,424件）で、不規則にカードを188回動かし（うち上位のカードが43回）、枝を52回選んだ。表示された項目と列を、別に計算した値と延べ16,109か所で比べ、違いは0だった。
- **動かす時間。** クリックからレイアウトまでの中央値は、1,102件で4.4ミリ秒、11,020件で40.2ミリ秒。サマリーの全部の行を描画する時間を含む。
- **開いたまま日付が変わっても、遅れの件数が変わる。** 時計を進めるテストで確かめた。

作りながら分かったこと：

- **列を決める計算も、集計項目の1つだった。** 「同じならその状態、違えば進行中」という合わせ方で、件数から決める 001 と同じ列になることを、300件の木で確かめた。
- **見積もりのない作業を 0 人日として足すと、残りが少なく見える。** 件数を別に数えて「8人日＋見積もりなし1件」と出した。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { metric, together, type Metric } from './library/metric'
import { state } from './library/value'
import { cardMetrics } from './metrics'
import { lateCount } from './parts/late-count'
import { overallStatus } from './parts/overall-status'
import { rollUp } from './parts/roll-up'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const NOW = () => new Date(2026, 11, 24, 9)
const start = () => {
  const { Screen } = assemble(example, memory(), NOW)
  render(<Screen />)
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const card = (name: string) => screen.getByRole('article', { name })
const columnOf = (title: string) => card(title).closest('section')?.ariaLabel
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

/** 同じ種から、いつも同じ乱数の列を作る */
const random = (seed: number) => (below: number) => {
  seed = (seed * 48271) % 2147483647
  return seed % below
}
const pickLeaf = (r: (below: number) => number) => ({
  status: (['todo', 'doing', 'done'] as const)[r(3)]!,
  days: r(5) === 0 ? null : r(20) + 1,
  due: r(5) === 0 ? null : `2026-12-${10 + r(20)}`,
})
const randomTree = (r: (below: number) => number, size: number): Task[] =>
  Array.from({ length: size }, (_, i) => ({
    id: `n${i}`,
    parentId: i === 0 ? null : `n${r(i)}`,
    title: `${i}`,
    ...pickLeaf(r),
  }))
const leavesOf = (all: Task[], id: string): Task[] => {
  const children = all.filter((t) => t.parentId === id)
  return children.length === 0 ? all.filter((t) => t.id === id) : children.flatMap((t) => leavesOf(all, t.id))
}
const resultsOf = <R,>(items: Task[], one: Metric<Task, R>) =>
  rollUp({ items: state(items).value, metric: state(one).value }).resultOf.getState()

/** どの枝の値も、その枝の作業だけを順番を変えて1段に並べ直したときの値と同じか */
const followsLaw = (one: Metric<Task, unknown>) => {
  const r = random(7)
  return Array.from({ length: 30 }, () => randomTree(r, 25)).every((all) => {
    const results = resultsOf(all, one)
    const before = all.map((t) => JSON.stringify(results(t.id)))
    return all.every((t, i) => {
      const leaves = leavesOf(all, t.id).toSorted(() => r(3) - 1)
      const flat = [{ ...t, parentId: null }, ...leaves.map((l, n) => ({ ...l, id: `leaf${n}`, parentId: t.id }))]
      return JSON.stringify(resultsOf(flat, one)(t.id)) === before[i]
    })
  })
}

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files).length).toBeGreaterThan(0)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|metric))$/.test(x))).toEqual([])
})

test('サマリーの行と上位のカードに、集計項目が並ぶ', () => {
  start()
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え完了 2 / 7遅れ 1件')
  const text = [...card('古いデータの移行').querySelectorAll(':scope > span > span')].map((e) => e.textContent)
  const wanted = ['完了 0 / 2', '遅れ 0件', '次の期限 2027-01-15', '残り 8人日＋見積もりなし1件', '工数の消化 0%']
  expect(text).toEqual(expect.arrayContaining(wanted))
})

test('上位のカードを動かすと、サマリーとカードの項目がどれも変わる', () => {
  start()
  expect(card('受注の受付').textContent).toContain('遅れ 1件')
  click('受注の受付を終わったへ')
  expect(columnOf('受注の受付')).toBe('終わった')
  expect(card('受注の受付').textContent).toContain('完了 4 / 4遅れ 0件次の期限 —残り 0人日工数の消化 100%')
  expect(branch(/^受注システムの入れ替え/).textContent).toContain('完了 4 / 7遅れ 0件')
})

test('枝を選んで内側のボードで動かしても、外側のカードとサマリーが合う', () => {
  start()
  fireEvent.click(branch(/^受注の受付/))
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
  click('在庫との照合を終わったへ')
  expect(card('入力の確認').textContent).toContain('完了 2 / 3遅れ 0件次の期限 2027-01-08残り 4人日')
  expect(branch(/^入力の確認/).textContent).toContain('完了 2 / 3遅れ 0件')
})

test('開いたまま日付が変わると、タスクを動かさなくても遅れが増える', () => {
  vi.useFakeTimers({ now: new Date(2027, 0, 8, 23, 59, 30) })
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  expect(branch(/^受注システムの入れ替え/).textContent).toContain('遅れ 1件')
  act(() => void vi.advanceTimersByTime(60_000))
  expect(branch(/^受注システムの入れ替え/).textContent).toContain('遅れ 2件')
})

test('組み立てに並べた項目は全部、枝の分け方と順番によらず、同じ作業から同じ値になる', () => {
  for (const one of [...cardMetrics('2026-12-24'), overallStatus()]) expect(followsLaw(one)).toBe(true)
})

test('合わせ方の間違いは、同じ確認で見つかる', () => {
  const read = (x: unknown) => x
  const days = (t: Task) => t.days ?? 0
  const average = metric({ of: days, join: (a, b) => (a + b) / 2, read })
  const mutating = metric({
    of: (t: Task) => ({ days: days(t) }),
    join: (a, b) => {
      a.days += b.days
      return a
    },
    read,
  })
  const lastWins = metric({ of: days, join: (_, b) => b, read })
  for (const wrong of [average, mutating, lastWins]) expect(followsLaw(wrong)).toBe(false)
})

test('列を決める状態は、下の作業の件数から決めた状態と同じ', () => {
  const all = randomTree(random(3), 300)
  const statusOf = resultsOf(all, overallStatus())
  for (const t of all) {
    const below = leavesOf(all, t.id).map((l) => l.status)
    const same = (['todo', 'done'] as const).find((s) => below.every((b) => b === s))
    expect(statusOf(t.id)).toBe(same ?? 'doing')
  }
})

test('まとめて計算しても、1項目ずつ計算したときと同じになる', () => {
  const all = randomTree(random(5), 300)
  const metrics = cardMetrics('2026-12-24')
  const combined = resultsOf(all, together(metrics))
  const single = metrics.map((one) => resultsOf(all, one))
  for (const t of all) expect(combined(t.id)).toEqual(single.map((of) => of(t.id)))
})

test('タスクにない値を使う項目は、組み立てで型エラーになる', () => {
  type Plain = { id: string; parentId: string | null; status: string }
  // @ts-expect-error due を持たないタスクには、期限を使う項目を渡せない
  const metrics: Metric<Plain, unknown>[] = [lateCount('2026-12-24')]
  expect(metrics).toHaveLength(1)
})

test('依存関係の図が、組み立てからできる', () => {
  expect(assemble(example, memory()).diagram()).toContain('-->|Details|')
})
```

守りを1つずつ外すと、テストが失敗することも確かめました。前の値を捨てる・項目の順を逆にする・上位のタスク自身の値も数える・木を前から足す・日付を更新しない・カードにサマリーの項目を渡すなど、16通りです。

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [003 signals](../003-shared-table/README.md) | [011 JSON の設定](../011-json-config/README.md) | 033 この案 |
| --- | --- | --- | --- | --- |
| 集計できるもの | 状態ごとの件数 | 状態ごとの件数 | 状態ごとの件数 | 2つの値を合わせられるもの全部 |
| 項目を足すとき | 件数を使うパーツを全部直す | 集計と表示のパーツを直す | 集計のパーツを直す。出すかどうかは設定で選べる | パーツを1つ足し、`metrics.ts` に並べる |
| 1件の更新で計算する範囲 | 全件 | 変わった枝だけ | 全件 | 全件 |
| 出す項目を変えるとき | コードを直す | コードを直す | 画面を開いたまま変えられる | コードを直す |

## 弱い点とオーナーの指摘

弱い点：

- **上位のタスク自身の値を使えない。** 上位に決めた期限と、下の作業の期限を比べる、といった項目は書けない。上位を把握するには要るので、次の題（A-036）にした。
- **値の意味の間違いは、項目ごとのテストでしか見つからない。** 当日を遅れに数えるか、のような決まりは、型にも共通のテストにも出ない。
- **項目を並べすぎると、カードが読みにくくなる。** 内側の細いカードでは、5項目が7行に折り返した。何を出すかを枝ごとに変える仕組みはない。
- **項目から、該当する作業へ移れない。** 「遅れ 3件」と出ても、どの作業かは枝を開いて探す。
- **結果は、もう文になっている。** `read` が `label` と `text` を作るので、文言を外から渡すには、030 のように値だけを返す形に変える。数で並べ替えることもできない。
- **今日の日付から集計への矢印が、図に出ない。** 組み立ての中の `derive` を通すと、001 の `createApp` が元のパーツを見失う。
- **1件の更新で、全件を計算し直す。** 1万件を超えて項目も多いときは、変わった枝だけを計算し直す `roll-up` に替える。
- **001 の保存データは読めない。** 見積もりと期限のプロパティがないため。変換するなら、017 と組み合わせる。
- **Firefox と Safari では動かしていない。**

オーナーの指摘：まだありません。
