# 036 決めた値と見込みを、集計が終わってから比べる

## 狙い

上位のタスクに決めた値（期限・人日の上限）を、タスクとは別の store に持ち、下の作業の集計が終わってから見込みと比べるアーキテクチャです。

- **構成**：033 の集計項目（`Metric`）に、比べる項目のパーツを足す。比べる項目は、見込みを集計し、結果として「決めた値を受け取って判定する関数」を返す。`compare-limits` が、その関数に決めた値を渡す
- **状態の持ち方**：タスクと、上位のタスクに決めた値（`Limit[]`）を、別々の store に持って保存する。見込みと判定は派生状態で、保存しない
- **データフロー**：タスクの更新 → `roll-up` が見込みを集計する → `compare-limits` が決めた値と比べ、下の階層の超過を数える → `merge-cells` が 033 の集計項目と並べる → `MetricList` → サマリーの行と上位のカード
- **依存の向き**：パーツどうしは import しない。`roll-up` は決めた値があることを知らず、`compare-limits` は期限や人日を知らない。どの項目を比べるかは、組み立ての `limit-checks.ts` だけが決める
- **トレードオフ**：033 の共通ライブラリとパーツを直さずに、決めた値との比較を足せる。一方、集計の途中で比べる形より計算が遅く、決めた値の `taskId` が実在するタスクを指すことは保証しない

## 全体の形

```mermaid
flowchart LR
  T["タスクの store"]
  L["決めた値の store<br/>Limit[]"]
  subgraph C["比べる項目のパーツ"]
    direction TB
    A["due-limit"]
    B["days-limit"]
  end
  R["roll-up（033 のまま）<br/>見込みを集計する"]
  K["compare-limits<br/>決めた値を渡し、下の超過を数える"]
  M["merge-cells"]
  O["033 の集計項目"]
  U["MetricList（033 のまま）"]
  T --> R
  C --> R
  R -->|"(limit) => Check を返す関数"| K
  L --> K
  K --> M
  O --> M
  M -->|cellsOf| U
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value`・`library/metric` と React だけ。
2. 決めた値を、集計の途中の値に混ぜない。`join` に渡るのは、末端の作業から計算した値だけにする。
3. 決めた値がなければ `null` を返し、何も出さない。0 や、下の見込みで埋めない。
4. 見積もりや期限のない作業があるときは、それだけで超過と分かる場合を除いて「判定できない」とする。「余裕」とは出さない。
5. 決めた値は、子を持つタスクのものだけを使う。

判定は次のとおりです。

| 項目 | 見込み | 超過 |
| --- | --- | --- |
| 期限 | 終わっていない作業の、いちばん遅い期限。期限を過ぎた作業と期限のない作業は、早くても今日と見なす | 見込みが、決めた期限より後 |
| 人日 | 下の作業の見積もりの合計（終わった作業も含む） | 見込みが、決めた人日より多い |

「下の超過」は、子孫の上位のタスクのうち、期限か人日を超えているものの件数です。自分は含みません。

## 共通ライブラリ

3ファイル、161行です。3つとも 033 のままで、足したものはありません。

`Metric<T, R>` の `R` は、どんな型でもかまいません。この案では `R` を `(limit: Limit) => Check | null` という関数にしました。集計が終わった値をクロージャーに持つので、途中の値の型は、033 と同じように外から見えません。

**`library/metric.ts`** 033 と同じ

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

20個です。16個は 033 のまま、4個を足しました。

| パーツ | 引数・Props | 033 からの変更 |
| --- | --- | --- |
| `due-limit` 決めた期限と比べる | `today` | 新規（33行） |
| `days-limit` 決めた人日と比べる | （なし） | 新規（22行） |
| `compare-limits` 決めた値を渡して判定し、下の超過を数える | `items` `limits` `checksOf` | 新規（45行） |
| `merge-cells` 2つの集計の結果を並べる | `first` `second` | 新規（9行） |
| 残りの16個 | 033 と同じ | なし |

### 比べる項目のパーツ

**`parts/due-limit.ts`**

```ts
import { metric } from '../library/metric'

type Item = { status: string; due: string | null }
type Limit = { due: string | null }
type Span = { latest: string | null; unknown: number }
type Check = { label: string; detail: string; gap: string; state: 'over' | 'within' | 'unknown' }

const DAY = 86_400_000

/** 見込みは、終わっていない作業のいちばん遅い期限。過ぎた期限や、期限のない作業も、今日より前には終わらない。 */
export const dueLimit = (today: string) =>
  metric({
    of: ({ status, due }: Item): Span => {
      if (status === 'done') return { latest: null, unknown: 0 }
      return { latest: due === null || due < today ? today : due, unknown: due === null ? 1 : 0 }
    },
    join: (a, b) => ({
      latest: a.latest === null || (b.latest !== null && a.latest < b.latest) ? b.latest : a.latest,
      unknown: a.unknown + b.unknown,
    }),
    read:
      ({ latest, unknown }) =>
      ({ due }: Limit): Check | null => {
        if (due === null) return null
        const label = '期限'
        if (latest === null) return { label, detail: `${due} まで`, gap: '完了', state: 'within' }
        const over = (Date.parse(latest) - Date.parse(due)) / DAY
        const detail = `${due} まで・見込み ${latest}${unknown > 0 ? `＋期限なし${unknown}件` : ''}`
        if (over > 0) return { label, detail, gap: `${over}日超過`, state: 'over' }
        if (unknown > 0) return { label, detail, gap: '判定できない', state: 'unknown' }
        return { label, detail, gap: `余裕${-over}日`, state: 'within' }
      },
  })
```

**`parts/days-limit.ts`**

```ts
import { metric } from '../library/metric'

type Item = { days: number | null }
type Limit = { days: number | null }
type Check = { label: string; detail: string; gap: string; state: 'over' | 'within' | 'unknown' }

/** 見込みは、終わった作業も含めた見積もりの合計。 */
export const daysLimit = () =>
  metric({
    of: ({ days }: Item) => ({ sum: days ?? 0, unknown: days === null ? 1 : 0 }),
    join: (a, b) => ({ sum: a.sum + b.sum, unknown: a.unknown + b.unknown }),
    read:
      ({ sum, unknown }) =>
      ({ days }: Limit): Check | null => {
        if (days === null) return null
        const label = '人日'
        const detail = `${days} まで・見込み ${sum}${unknown > 0 ? `＋見積もりなし${unknown}件` : ''}`
        if (sum > days) return { label, detail, gap: `${sum - days}人日超過`, state: 'over' }
        if (unknown > 0) return { label, detail, gap: '判定できない', state: 'unknown' }
        return { label, detail, gap: `余裕${days - sum}人日`, state: 'within' }
      },
  })
```

### 比べて並べるパーツ

**`parts/compare-limits.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null }
type Check = { label: string; detail: string; gap: string; state: 'over' | 'within' | 'unknown' }
type Needs<L extends { taskId: string }> = {
  items: Value<Item[]>
  limits: Value<L[]>
  /** 上位のタスクの見込みを、決めた値と比べる関数。比べる値が決まっていなければ null を返す。 */
  checksOf: Value<(id: string) => ((limit: L) => Check | null)[]>
}

export const compareLimits = <L extends { taskId: string }>({ items, limits, checksOf }: Needs<L>) => {
  const results = derive([items, limits, checksOf], (all, decided, checks) => {
    const parents = new Set(all.map((t) => t.parentId))
    const limitOf = new Map(decided.map((limit) => [limit.taskId, limit]))
    const own = new Map<string, Check[]>()
    const below = new Map<string | null, number>()
    // 親は子より前に並んでいるので、後ろから足し上げる
    for (const { id, parentId } of all.toReversed()) {
      const limit = parents.has(id) ? limitOf.get(id) : undefined
      const found = limit ? checks(id).flatMap((check) => check(limit) ?? []) : []
      own.set(id, found)
      const over = found.some((check) => check.state === 'over') ? 1 : 0
      below.set(parentId, (below.get(parentId) ?? 0) + (below.get(id) ?? 0) + over)
    }
    return { own, below }
  })

  const cellsWith = (show: (check: Check) => string | null) =>
    derive([results], ({ own, below }) => (id: string) => {
      const cells = (own.get(id) ?? []).flatMap((check) => {
        const text = show(check)
        return text === null ? [] : [{ label: check.label, text, alert: check.state === 'over' }]
      })
      const count = below.get(id) ?? 0
      return count === 0 ? cells : [...cells, { label: '下の超過', text: `${count}件`, alert: true }]
    })

  return {
    /** 決めた値と見込みの両方を出す */
    fullCells: cellsWith((check) => `${check.detail}（${check.gap}）`),
    /** 手を打つ必要があるか、判定できないものだけを、短く出す */
    shortCells: cellsWith((check) => (check.state === 'within' ? null : check.gap)),
  }
}
```

`compare-limits` は、`checksOf(id)` が返す関数に、決めた値をそのまま渡します。`L` に求めるのは `taskId` だけで、`due` も `days` も知りません。

**`parts/merge-cells.ts`**

```ts
import { derive, type Value } from '../library/value'

type CellsOf<Cell> = Value<(id: string) => Cell[]>

/** 2つの集計の結果を、1つの並びにする。 */
export const mergeCells = <Cell>({ first, second }: { first: CellsOf<Cell>; second: CellsOf<Cell> }) => {
  const cellsOf = derive([first, second], (a, b) => (id: string) => [...a(id), ...b(id)])
  return { cellsOf }
}
```

### 033 のままのパーツ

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

比べる項目は、`limit-checks.ts` に並べます。

**`limit-checks.ts`**

```ts
import type { Limit, Task } from './assemble'
import type { Metric } from './library/metric'
import { daysLimit } from './parts/days-limit'
import { dueLimit } from './parts/due-limit'

export type Check = { label: string; detail: string; gap: string; state: 'over' | 'within' | 'unknown' }

/** 決めた値と比べる項目。この順に並ぶ。 */
export const limitChecks = (today: string): Metric<Task, (limit: Limit) => Check | null>[] => [
  dueLimit(today),
  daysLimit(),
]
```

**`metrics.ts`** 033 と同じ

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

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { together } from './library/metric'
import { derive, state } from './library/value'
import { limitChecks, type Check } from './limit-checks'
import { cardMetrics, summaryMetrics, type Cell } from './metrics'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { compareLimits } from './parts/compare-limits'
import { currentDate } from './parts/current-date'
import { mergeCells } from './parts/merge-cells'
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

/** 上位のタスクに決めた値。決めていない値は null */
export type Limit = {
  taskId: string
  /** この日までに終える（YYYY-MM-DD） */
  due: string | null
  /** 使ってよい人日 */
  days: number | null
}

export const assemble = (
  first: Task[],
  firstLimits: Limit[],
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  now: () => Date = () => new Date(),
) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const limits = app.use('決めた値の保存', savedValue<Limit[]>, { key: 'limits', first: firstLimits, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })
  const { today } = app.use('今日の日付', currentDate, { now })

  // 集計。同じ rollUp を、項目を替えて4回使う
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
  const forecast = app.use('見込みの集計', rollUp<Task, ((limit: Limit) => Check | null)[]>, {
    items,
    metric: derive([today], (date) => together(limitChecks(date))),
  })

  // 決めた値との比較
  const compared = app.use('決めた値と比べる', compareLimits<Limit>, {
    items,
    limits: limits.value,
    checksOf: forecast.resultOf,
  })
  const row = app.use('行に出す項目', mergeCells<Cell>, { first: compared.shortCells, second: summary.resultOf })
  const card = app.use('カードに出す項目', mergeCells<Cell>, { first: compared.fullCells, second: cards.resultOf })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items, save: tasks.set })
  const { rows } = app.use('枝の行', branchRows, { items })
  const { columnsOf } = app.use('状態の列', statusColumns, { items, statusOf: status.resultOf })

  // UI
  const RowDetails = app.show('行の集計項目', MetricList, { cellsOf: row.cellsOf })
  const CardDetails = app.show('カードの集計項目', MetricList, { cellsOf: card.cellsOf })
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

`rollUp` を使う場所が1つ増えて、4か所になりました。サマリーには、超過と「判定できない」だけを短く出し、カードには、決めた値と見込みの両方を出します。

`diagram()` が、この組み立てから出した図です。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["決めた値の保存"]
  p3["選んだ枝の保存"]
  p4["今日の日付"]
  p5["上位の状態"]
  p6["サマリーの集計"]
  p7["カードの集計"]
  p8["見込みの集計"]
  p9["決めた値と比べる"]
  p10["行に出す項目"]
  p11["カードに出す項目"]
  p12["枝を動かす"]
  p13["枝の行"]
  p14["状態の列"]
  p15["行の集計項目"]
  p16["カードの集計項目"]
  p17["サマリー"]
  p18["内側のボード"]
  p19["外側のボード"]
  p20["画面"]
  p1 -->|items| p5
  p1 -->|items| p6
  p1 -->|items| p7
  p1 -->|items| p8
  p1 -->|items| p9
  p2 -->|limits| p9
  p8 -->|checksOf| p9
  p9 -->|first| p10
  p6 -->|second| p10
  p9 -->|first| p11
  p7 -->|second| p11
  p1 -->|items| p12
  p1 -->|save| p12
  p1 -->|items| p13
  p1 -->|items| p14
  p5 -->|statusOf| p14
  p10 -->|cellsOf| p15
  p11 -->|cellsOf| p16
  p13 -->|rows| p17
  p3 -->|pickedId| p17
  p3 -->|onPick| p17
  p15 -->|Details| p17
  p14 -->|columnsOf| p18
  p12 -->|onMove| p18
  p16 -->|Details| p18
  p14 -->|columnsOf| p19
  p12 -->|onMove| p19
  p16 -->|Details| p19
  p3 -->|rootId| p19
  p18 -->|Inside| p19
  p17 -->|Left| p20
  p19 -->|Right| p20
```

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example, exampleLimits } from './example'

const { Screen } = assemble(example, exampleLimits, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 033 と同じ例のデータに、決めた値を足したもの

```ts
import type { Limit, Task } from './assemble'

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

/** 上位のタスクに決めた値。「受注の受付」のように、何も決めていない上位もある。 */
export const exampleLimits: Limit[] = [
  { taskId: 't1', due: '2027-01-31', days: 25 },
  { taskId: 't4', due: '2026-12-28', days: 12 },
  { taskId: 't8', due: null, days: 10 },
]
```

## 確かめたこと

検証したのは、上位のタスクに決めた値と、下の作業の見込みを、033 のパーツを直さずに比べられるかです。結果は、**比べられました**。足したのはパーツ4個と、組み立てのファイルです。

`node scripts/try-approach.mjs approaches/036-limits-and-forecasts /tmp/try` で、このファイルのコードを取り出し、型の確認・下の11のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 集計の途中で混ぜる形との比較

`Metric` に、上位のタスク自身の値を混ぜる関数 `own` を足した形を2つ作り、同じ木で比べました。

- **置きかえる形**：上位に決めた値があれば、下の見込みの代わりに、決めた値を上へ渡す
- **両方を持つ形**：見込みはそのまま上へ渡し、超過したかどうかと下の件数を、途中の値に足して持つ

40件の不規則な木を1,000本作り、上位のタスク延べ20,094件を、1件ずつ下の作業を調べた答えと比べました。

| | 置きかえる形 | 両方を持つ形 | 036 この案 |
| --- | --- | --- | --- |
| 期限の超過6,693件のうち、見逃した | 467件 | 0件 | 0件 |
| 期限を超えていないのに、超過とした | 772件 | 0件 | 0件 |
| 人日の超過2,336件のうち、見逃した | 87件 | 0件 | 0件 |
| 人日を超えていないのに、超過とした | 1,659件 | 0件 | 0件 |
| 「下の超過」の件数 | 数えていない | この案と全部同じ | 不規則な木のテストで、答えと全部同じ |
| 直す、前からあるファイル | `metric.ts` と `roll-up` | `metric.ts` と `roll-up` | なし |
| 決めた値を置く場所 | タスクのプロパティ | タスクのプロパティ | 別の store |

- **置きかえる形は、途中の階層に値があると間違える。** 子に決めた値が、子の実際の見込みを隠すため。「決めた値どうしを足し上げると収まるか」を知る計算としては正しいが、見込みとの比較には使えない。
- **両方を持つ形は、正しくて速い。** それでも選ばなかったのは、033 の共通ライブラリと `roll-up` を直す必要があり、1つの項目が見込み・判定・下の件数の3つを持つことになるため。「枝の分け方によらず同じ値になるか」という 033 の共通のテストも、木の形で値が変わる「下の件数」には当てはまらない。この案の比べる項目は、どちらもこのテストを通る。

### 計算の時間

末端の作業1件の状態を変えてから、上位のタスク全部の結果を読み終わるまでの中央値です（Node.js 22、2回の測定）。

| | 1,102件（上位234件） | 11,020件（上位2,365件） |
| --- | --- | --- |
| 両方を持つ形 | 0.25・0.27ミリ秒 | 3.6・4.9ミリ秒 |
| この案 | 0.81・1.04ミリ秒 | 13.2・13.1ミリ秒 |

この案は3〜4倍かかります。1,000件ほどなら差は1ミリ秒に届かないので、直すファイルが少ないほうを選びました。

### 比べる項目を足すとき

「同時に進める作業の数の上限」を、実際に足しました。足したのはパーツ1個で、直したのは `limit-checks.ts`・`Limit` の型・例のデータです。前からあるパーツは1つも直していません。ただし下のテストは、項目が2つであることを前提にしているので、2件を直す必要がありました。

### つなぎ間違いは、どこで見つかるか

わざと10件の間違いを入れました。8件は型エラーになりました（決めた値やタスクにないプロパティを使う、結果に `state` がない、`limits` の渡し忘れ、`limits` にタスクを渡す、など）。残る2件は、サマリー用とカード用の `cellsOf` の取り違えで、型が同じなので型の不一致にはならず、テストで見つかりました。

### 画面

Chromium（1,280×800、ヘッドレス）で動かした結果です。

- **上位のカードを動かすと、超過が消える。** 例のデータで「受注の受付」を選び、「入力の確認」を「終わった」に動かすと、そのカードから期限の超過が、「受注の受付」といちばん上の行から「下の超過」が消えた。読み込み直しても、そのまま残った。
- **表示は、いつも別の計算と合う。** 1,102件と11,020件で、不規則にカードを165回動かし（うち上位のカードが12回）、枝を33回選んだ。サマリーの行とカードの延べ95,908か所を、別に計算した値と比べ、違いは0だった。
- **動かす時間。** クリックからレイアウトまでの中央値は、1,102件で6.4ミリ秒、11,020件で59.6ミリ秒。

作りながら分かったこと：

- **3つ目の答え「判定できない」が要る。** 例のデータの「古いデータの移行」は、決めた10人日に対して見込みが8人日だが、見積もりのない作業が1件ある。足した数だけを見ると「余裕2人日」になる。
- **決めた値のないタスクにも、下の超過を出す。** 「受注の受付」には何も決めていないが、下の「入力の確認」が超過している。ここで途切れると、上から順にたどれない。
- **期限を過ぎた作業は、今日を見込みにする。** 元の期限のまま比べると、期限を過ぎて残っている作業が、決めた期限に間に合うように見える。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble, type Limit, type Task } from './assemble'
import { example, exampleLimits } from './example'
import { metric, together, type Metric } from './library/metric'
import { state } from './library/value'
import { limitChecks, type Check } from './limit-checks'
import { compareLimits } from './parts/compare-limits'
import { rollUp } from './parts/roll-up'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const TODAY = '2026-12-24'
const NOW = () => new Date(2026, 11, 24, 9)
const start = (limits = exampleLimits, storage = memory()) => {
  const { Screen } = assemble(example, limits, storage, NOW)
  render(<Screen />)
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const card = (name: string) => screen.getByRole('article', { name })
const cellsIn = (box: HTMLElement) => [...box.querySelectorAll(':scope > span > span')].map((e) => e.textContent)
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

/** 同じ種から、いつも同じ乱数の列を作る */
const random = (seed: number) => (below: number) => {
  seed = (seed * 48271) % 2147483647
  return seed % below
}
type Random = (below: number) => number
const someDate = (r: Random) => (r(5) === 0 ? null : `2026-12-${10 + r(20)}`)
const randomTree = (r: Random, size: number): Task[] =>
  Array.from({ length: size }, (_, i) => ({
    id: `n${i}`,
    parentId: i === 0 ? null : `n${r(i)}`,
    title: `${i}`,
    status: (['todo', 'doing', 'done'] as const)[r(3)]!,
    days: r(5) === 0 ? null : r(20) + 1,
    due: someDate(r),
  }))
/** 決めた値のないタスクも、片方だけ決めたタスクも、末端に決めた値もある */
const randomLimits = (r: Random, all: Task[]): Limit[] =>
  all.filter(() => r(3) > 0).map((t) => ({ taskId: t.id, due: someDate(r), days: r(4) === 0 ? null : r(120) }))
const childrenOf = (all: Task[], id: string) => all.filter((t) => t.parentId === id)
const branchOf = (all: Task[], id: string): Task[] => childrenOf(all, id).flatMap((t) => [t, ...branchOf(all, t.id)])
const leavesOf = (all: Task[], id: string) => branchOf(all, id).filter((t) => childrenOf(all, t.id).length === 0)

const compare = (all: Task[], limits: Limit[], today = TODAY) => {
  const items = state(all).value
  const { resultOf } = rollUp({ items, metric: state(together(limitChecks(today))).value })
  return compareLimits({ items, limits: state(limits).value, checksOf: resultOf })
}

/** 集計のパーツを使わず、定義どおりに1件ずつ調べた答え */
const expected = (all: Task[], limits: Limit[], id: string): Check['state'][] => {
  const leaves = leavesOf(all, id)
  const limit = limits.find((l) => l.taskId === id)
  if (!limit || leaves.length === 0) return []
  const open = leaves.filter((t) => t.status !== 'done')
  const states: Check['state'][] = []
  if (limit.due !== null) {
    const { due } = limit
    const over = open.some((t) => (t.due ?? '') > due) || (open.length > 0 && TODAY > due)
    states.push(over ? 'over' : open.some((t) => t.due === null) ? 'unknown' : 'within')
  }
  if (limit.days !== null) {
    const over = leaves.reduce((sum, t) => sum + (t.days ?? 0), 0) > limit.days
    states.push(over ? 'over' : leaves.some((t) => t.days === null) ? 'unknown' : 'within')
  }
  return states
}

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files).length).toBeGreaterThan(0)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|metric))$/.test(x))).toEqual([])
})

test('決めた値と見込みの差が、サマリーとカードに出る', () => {
  start()
  expect(cellsIn(branch(/^受注システムの入れ替え/)).slice(0, 3)).toEqual([
    '期限 判定できない',
    '人日 3人日超過',
    '下の超過 1件',
  ])
  expect(cellsIn(branch(/^入力の確認/))[0]).toBe('期限 11日超過')
  expect(cellsIn(card('古いデータの移行'))[0]).toBe('人日 10 まで・見込み 8＋見積もりなし1件（判定できない）')
})

test('決めた値のない上位のタスクにも、下の超過だけは出る', () => {
  start()
  expect(cellsIn(card('受注の受付'))[0]).toBe('下の超過 1件')
  cleanup()
  start([])
  expect(screen.queryByText(/超過|判定できない/)).toBeNull()
  expect(cellsIn(card('受注の受付'))[0]).toBe('完了 2 / 4')
})

test('内側のカードを動かすと、そのカードと、上のカードとサマリーの超過が消える', () => {
  start()
  expect(cellsIn(card('入力の確認'))[0]).toBe('期限 2026-12-28 まで・見込み 2027-01-08（11日超過）')
  fireEvent.click(branch(/^入力の確認/))
  click('与信の照合を終わったへ')
  expect(cellsIn(branch(/^入力の確認/))[0]).toBe('完了 2 / 3')
  expect(screen.queryByText(/下の超過/)).toBeNull()
  fireEvent.click(branch(/^受注の受付/))
  expect(cellsIn(card('入力の確認')).slice(0, 2)).toEqual([
    '期限 2026-12-28 まで・見込み 2026-12-24（余裕4日）',
    '人日 12 まで・見込み 12（余裕0人日）',
  ])
})

test('上位のカードを動かしても、超過が消える', () => {
  start()
  click('受注の受付を終わったへ')
  expect(cellsIn(card('入力の確認'))[0]).toBe('期限 2026-12-28 まで（完了）')
  expect(screen.queryByText(/下の超過/)).toBeNull()
})

test('不規則な木でも、超過・余裕・判定できないと、下の超過の件数が、1件ずつ調べた答えと合う', () => {
  const r = random(11)
  const seen = new Set<string>()
  for (let n = 0; n < 60; n++) {
    const all = randomTree(r, 40)
    const limits = randomLimits(r, all)
    const { fullCells, shortCells } = compare(all, limits)
    const isOver = (t: Task) => expected(all, limits, t.id).includes('over')
    for (const t of all) {
      const states = expected(all, limits, t.id)
      const below = branchOf(all, t.id).filter(isOver).length
      const tail = below > 0 ? [`${below}件`] : []
      const full = fullCells.getState()(t.id)
      const asState = (text: string) =>
        text.endsWith('超過）') ? 'over' : text.endsWith('（判定できない）') ? 'unknown' : 'within'
      expect(full.slice(0, states.length).map((c) => asState(c.text))).toEqual(states)
      expect(full.slice(0, states.length).map((c) => c.alert)).toEqual(states.map((s) => s === 'over'))
      expect(full.slice(states.length).map((c) => c.text)).toEqual(tail)
      expect(shortCells.getState()(t.id)).toHaveLength(states.filter((s) => s !== 'within').length + tail.length)
      states.forEach((s) => seen.add(s))
    }
  }
  expect([...seen].toSorted()).toEqual(['over', 'unknown', 'within'])
})

test('比べる項目は全部、枝の分け方と順番によらず、同じ作業から同じ値になる', () => {
  const r = random(7)
  const limit = { taskId: '', due: '2026-12-20', days: 60 }
  for (const one of limitChecks(TODAY)) {
    for (let n = 0; n < 30; n++) {
      const all = randomTree(r, 25)
      const resultOf = (items: Task[]) =>
        rollUp({ items: state(items).value, metric: state(one).value }).resultOf.getState()
      for (const t of all.filter((x) => childrenOf(all, x.id).length > 0)) {
        const leaves = leavesOf(all, t.id).toSorted(() => r(3) - 1)
        const flat = [{ ...t, parentId: null }, ...leaves.map((l) => ({ ...l, parentId: t.id }))]
        expect(resultOf(flat)(t.id)(limit)).toEqual(resultOf(all)(t.id)(limit))
      }
    }
  }
})

test('開いたまま決めた期限を過ぎると、タスクを動かさなくても超過になる', () => {
  vi.useFakeTimers({ now: new Date(2027, 0, 31, 23, 59, 30) })
  const { Screen } = assemble(example, exampleLimits, memory())
  render(<Screen />)
  expect(cellsIn(branch(/^受注システムの入れ替え/))[0]).toBe('期限 判定できない')
  act(() => void vi.advanceTimersByTime(60_000))
  expect(cellsIn(branch(/^受注システムの入れ替え/))[0]).toBe('期限 1日超過')
})

test('決めた値は、タスクとは別のキーから読み込む', () => {
  const storage = memory()
  storage.setItem('limits', JSON.stringify([{ taskId: 't2', due: null, days: 16 }]))
  start(exampleLimits, storage)
  expect(cellsIn(card('受注の受付'))[0]).toBe('人日 16 まで・見込み 17（1人日超過）')
})

test('決めた値にないプロパティを使う項目は、型エラーになる', () => {
  const cost = metric({
    of: () => 1,
    join: (a, b) => a + b,
    read: () => (limit: { cost: number }): Check | null => (limit.cost > 0 ? null : null),
  })
  // @ts-expect-error Limit に cost はない
  const checks: Metric<Task, (limit: Limit) => Check | null>[] = [cost]
  expect(checks).toHaveLength(1)
})

test('依存関係の図が、組み立てからできる', () => {
  expect(assemble(example, exampleLimits, memory()).diagram()).toContain('-->|checksOf|')
})
```

守りを1つずつ外すと、テストが失敗することも確かめました。過ぎた期限を今日と見なさない・見積もりのない作業を数えない・「判定できない」を先に返す・孫より下の超過を数えない・末端に決めた値も使う・日付が変わっても比べ直さないなど、22通りです。

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [010 トランザクション](../010-transactions/README.md) | [033 集計項目](../033-metric-parts/README.md) | 036 この案 |
| --- | --- | --- | --- | --- |
| 上位のタスクに決めた値 | 持たない | 持たない | 持たない | 別の store に持つ |
| 集計に使う値 | 末端の作業の状態 | 末端の作業の状態 | 末端の作業の値 | 末端の作業の値と、上位に決めた値 |
| 決まりに合わないとき | （扱わない） | 更新を断り、元に戻す | （扱わない） | 更新は通し、超過として出す |
| 下の階層の問題の見つけ方 | 件数だけ | 断られた理由 | 遅れの件数 | 遅れの件数と、下の超過の件数 |

## 弱い点とオーナーの指摘

弱い点：

- **決めた値を、画面から変えられない。** 超過を見て「期限を延ばす」と決めても、入力するパーツがない。次の題（A-039）にした。
- **決めた値どうしの食い違いは見つからない。** 子に決めた期限が親に決めた期限より後でも、作業の見込みが収まっていれば何も出ない。
- **どこから手を打つかの順番は付けない。** 超過している上位のタスクは分かるが、超過の大きい順には並ばない。期限の日数と人日は、そのままでは比べられない。
- **タスクが消えても、決めた値は残る。** 実在しない `taskId` の値は無視するだけで、消さない。タスクを削除するアプリでは、片付けるパーツが要る。
- **期限の見込みは、作業に書いた期限をそのまま使う。** 前後関係や、人の空きから計算し直してはいない。作業の期限が古いままなら、見込みも古い。
- **選んだ枝そのものの見込みは、画面のどこにも詳しく出ない。** サマリーに超過だけが出る。決めた値と見込みの両方が出るのは、ボードのカードだけ。
- **内側の細いカードでは、項目が何行にも折り返す。** 033 からの弱い点で、項目が増えてさらに長くなった。
- **1件の更新で、全件を計算し直す。** 033 と同じ。
- **Firefox と Safari では動かしていない。**

オーナーの指摘：まだありません。
