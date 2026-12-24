# 039 入力中の文字を下書きの store に持ち、確定した後の判定を先に出す

## 狙い

上位のタスクに決めた値（期限・人日の上限）の入力フォームを、下書きと確定に分けるアーキテクチャです。入力中の文字は下書きの store に入れ、確定するまで、決めた値を変えません。

- **構成**：036 のパーツに、下書きを扱う非UI のパーツ `limit-draft`、2つの判定を比べる `cell-changes`、入力フォームを足す。入力欄ごとの文字と値の変換は、`parse` と `format` を持つ小さいパーツに分ける
- **状態の持ち方**：正本は、036 と同じタスクと決めた値の store。下書きは3つ目の store に、タスクの ID ごとに、書きかえた項目の文字だけを持つ。読み取れない文字も、そのまま残す。どれも localStorage に保存する。入力欄にローカル state はない
- **データフロー**：入力 → 下書きの store → `limit-draft` が、確定した後の決めた値の一覧を派生状態として作る → 同じ `compare-limits` を、いまの一覧と確定した後の一覧に使う → `cell-changes` が違う判定だけを並べる。「確定する」で、その一覧を決めた値の store に入れ、下書きを消す
- **依存の向き**：パーツどうしは import しない。`compare-limits` は下書きがあることを知らず、`limit-draft` は期限や人日を知らない。どの項目を入力欄にするかは、組み立ての `limit-fields.ts` だけが決める
- **トレードオフ**：036 のパーツを直さずに、入力と、影響の事前の確認を足せる。途中の値が正本に入らず、別の枝を選んでも読み込み直しても下書きが残る。一方、入力欄のローカル state より部品が多く、1文字ごとに判定を計算し直す。確定は1つの枝ずつになる

## 全体の形

```mermaid
flowchart LR
  F["DraftForm<br/>入力欄とボタン"]
  D["下書きの store<br/>ID ごとの、入力した文字"]
  L["決めた値の store<br/>Limit[]"]
  X["limit-draft<br/>文字を値にして、当てはめる"]
  K1["compare-limits<br/>いま"]
  K2["compare-limits<br/>確定した後"]
  C["cell-changes<br/>違う判定だけを並べる"]
  V["ChangeList"]
  R["roll-up（036 のまま）<br/>見込みの集計"]
  F -->|"onEdit(key, text)"| X
  X -->|edit| D
  D --> X
  L --> X
  X -->|inputs| F
  L --> K1
  X -->|nextLimits| K2
  R -->|checksOf| K1
  R -->|checksOf| K2
  K1 -->|before| C
  K2 -->|after| C
  C --> V
  F -.->|onConfirm| X
  X -.->|"確定したときだけ"| L
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value`・`library/metric` と React だけ。
2. 決めた値の store を更新するのは、`limit-draft` の `confirm` だけにする。
3. 入力した文字は、変換も削除もせずに持つ。値にするのは、派生状態の中だけ。
4. 空の欄は「決めない」、読み取れない文字は「まだ値ではない」と、分けて扱う。読み取れない欄が1つでもあれば、確定できず、確定した後の判定も出さない。
5. 下書きには、書きかえた項目だけを持つ。書きかえていない項目には、いつも、いまの決めた値を使う。

## 共通ライブラリ

3ファイル、161行です。3つとも 036 のままで、足したものはありません。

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

## パーツ群

28個です。20個は 036 のまま1文字も直さず、8個（220行）を足しました。

| パーツ | 引数・Props | 036 からの変更 |
| --- | --- | --- |
| `limit-draft` 下書きを持ち、確定した後の値を作る | `taskId` `limits` `saveLimits` `empty` `fields` `drafts` `saveDrafts` | 新規（72行） |
| `draft-marks` 下書きの残っているタスクに印を付ける | `drafts` | 新規（12行） |
| `cell-changes` 2つの判定の違いを並べる | `rows` `before` `after` | 新規（20行） |
| `date-text` 日付と文字の変換 | （値） | 新規（13行） |
| `count-text` 整数と文字の変換 | （値） | 新規（10行） |
| `DraftForm` 入力欄とボタン | `heading` `inputs` `hasDraft` `canConfirm` `onEdit` `onConfirm` `onCancel` `Preview` | 新規（56行） |
| `ChangeList` 変わる判定の表 | `heading` `changes` | 新規（27行） |
| `TwoRows` 上下に並べる | `Top` `Bottom` | 新規（10行） |
| 残りの20個 | 036 と同じ | なし |

### 下書きのパーツ

**`parts/limit-draft.ts`**

```ts
import { derive, type Value } from '../library/value'

type Field<L> = {
  key: string
  label: string
  hint: string
  /** 決めた値を、入力欄の文字にする */
  read: (limit: L) => string
  /** 入力欄の文字を、決めた値に入れる。読めない文字なら null を返す。 */
  write: (limit: L, text: string) => L | null
}
/** タスクの ID → 項目の key → 入力した文字。書きかえた項目だけを持つ。 */
type Drafts = Record<string, Record<string, string>>
type Needs<L extends { taskId: string }> = {
  /** 入力するタスク */
  taskId: Value<string>
  limits: Value<L[]>
  saveLimits: (next: L[]) => void
  /** まだ何も決めていないタスクの値 */
  empty: (taskId: string) => L
  fields: Field<L>[]
  drafts: Value<Drafts>
  saveDrafts: (next: Drafts) => void
}

export const limitDraft = <L extends { taskId: string }>(needs: Needs<L>) => {
  const { taskId, limits, saveLimits, empty, fields, drafts, saveDrafts } = needs
  const current = derive([limits, taskId], (all, id) => all.find((l) => l.taskId === id) ?? empty(id))
  const draft = derive([drafts, taskId], (all, id) => all[id])

  const inputs = derive([current, draft], (limit, texts) =>
    fields.map(({ key, label, hint, read, write }) => {
      const text = texts?.[key] ?? read(limit)
      return { key, label, hint, text, invalid: write(limit, text) === null }
    }),
  )
  /** 下書きを当てはめた値。下書きがないか、読めない項目が1つでもあれば null。 */
  const edited = derive([current, draft], (limit, texts) => {
    if (!texts) return null
    return fields.reduce<L | null>((made, { key, write }) => {
      const text = texts[key]
      return made === null || text === undefined ? made : write(made, text)
    }, limit)
  })
  /** 確定した後の、決めた値の一覧。確定できる下書きがなければ、いまの一覧と同じ配列。 */
  const nextLimits = derive([limits, edited], (all, made) =>
    made === null ? all : [...all.filter((l) => l.taskId !== made.taskId), made],
  )

  const put = (texts: Record<string, string>) => {
    const { [taskId.getState()]: _, ...others } = drafts.getState()
    saveDrafts(Object.keys(texts).length === 0 ? others : { ...others, [taskId.getState()]: texts })
  }
  return {
    inputs,
    nextLimits,
    hasDraft: derive([draft], (texts) => texts !== undefined),
    canConfirm: derive([edited], (made) => made !== null),
    edit: (key: string, text: string) => {
      const { [key]: _, ...others } = draft.getState() ?? {}
      const before = fields.find((f) => f.key === key)!.read(current.getState())
      // 元の文字に戻したら、書きかえていないことにする
      put(text === before ? others : { ...others, [key]: text })
    },
    confirm: () => {
      if (edited.getState() === null) return
      saveLimits(nextLimits.getState())
      put({})
    },
    cancel: () => put({}),
  }
}
```

`edited` が `null` のときは、`nextLimits` はいまの一覧と同じ配列を返します。後ろの `compare-limits` は、同じ配列なら計算し直しません。

**`parts/draft-marks.ts`**

```ts
import { derive, type Value } from '../library/value'

/** 下書きの残っているタスクに、印を付ける。 */
export const draftMarks = ({ drafts }: { drafts: Value<Record<string, unknown>> }) => {
  // 文字にして比べ、下書きの中身が変わっただけでは cellsOf を作り直さない
  const ids = derive([drafts], (all) => JSON.stringify(Object.keys(all)))
  const cellsOf = derive([ids], (text) => {
    const marked = new Set<string>(JSON.parse(text))
    return (id: string) => (marked.has(id) ? [{ label: '下書き', text: 'あり', alert: false }] : [])
  })
  return { cellsOf }
}
```

### 文字と値を変換するパーツ

**`parts/date-text.ts`**

```ts
/** 日付（YYYY-MM-DD）と、入力欄の文字を変換する。空は「決めない」、読めない文字は null。 */
export const dateText = {
  hint: '例：2027-01-31',
  format: (due: string | null) => due ?? '',
  parse: (text: string): { value: string | null } | null => {
    const plain = text.normalize('NFKC').trim().replaceAll('/', '-')
    if (plain === '') return { value: null }
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(plain)) return null
    const time = Date.parse(`${plain}T00:00:00Z`)
    // 2月30日のように、実在しない日付は、変換し直すと元に戻らない
    return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== plain ? null : { value: plain }
  },
}
```

**`parts/count-text.ts`**

```ts
/** 0以上の整数と、入力欄の文字を変換する。空は「決めない」、読めない文字は null。 */
export const countText = {
  hint: '0以上の整数',
  format: (count: number | null) => (count === null ? '' : String(count)),
  parse: (text: string): { value: number | null } | null => {
    const plain = text.normalize('NFKC').trim()
    if (plain === '') return { value: null }
    return /^\d{1,9}$/.test(plain) ? { value: Number(plain) } : null
  },
}
```

### 比べて出すパーツ

**`parts/cell-changes.ts`**

```ts
import { derive, type Value } from '../library/value'

type Cell = { label: string; text: string }
type CellsOf = Value<(id: string) => Cell[]>
type Needs = { rows: Value<{ id: string; title: string }[]>; before: CellsOf; after: CellsOf }

/** 2つの集計の結果を行ごとに比べ、違う項目だけを並べる。片方にない項目は null。 */
export const cellChanges = ({ rows, before, after }: Needs) => {
  const changes = derive([rows, before, after], (all, old, next) => {
    if (old === next) return []
    return all.flatMap(({ id, title }) => {
      const was = new Map(old(id).map((c) => [c.label, c.text]))
      const will = new Map(next(id).map((c) => [c.label, c.text]))
      return [...new Set([...was.keys(), ...will.keys()])]
        .filter((label) => was.get(label) !== will.get(label))
        .map((label) => ({ id, title, label, before: was.get(label) ?? null, after: will.get(label) ?? null }))
    })
  })
  return { changes }
}
```

`before` と `after` が何の判定なのかは知りません。036 の `merge-cells` と同じ `cellsOf` の形なら、何でも比べられます。

**`parts/ChangeList.tsx`**

```tsx
type Change = { id: string; title: string; label: string; before: string | null; after: string | null }

export const ChangeList = ({ heading, changes }: { heading: string; changes: Change[] }) => {
  if (changes.length === 0) return null
  return (
    <table aria-label={heading} style={{ fontSize: 13, marginTop: 8 }}>
      <thead>
        <tr style={{ textAlign: 'left' }}>
          <th scope="col">{heading}</th>
          <th scope="col">いま</th>
          <th scope="col">確定した後</th>
        </tr>
      </thead>
      <tbody>
        {changes.map(({ id, title, label, before, after }) => (
          <tr key={`${id} ${label}`}>
            <th scope="row" style={{ textAlign: 'left', fontWeight: 400, paddingRight: 12 }}>
              {title}・{label}
            </th>
            <td style={{ paddingRight: 12 }}>{before ?? 'なし'}</td>
            <td>{after ?? 'なし'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
```

**`parts/DraftForm.tsx`**

```tsx
import { useId, type ComponentType } from 'react'

type Input = { key: string; label: string; hint: string; text: string; invalid: boolean }
type Props = {
  heading: string
  inputs: Input[]
  hasDraft: boolean
  canConfirm: boolean
  onEdit: (key: string, text: string) => void
  onConfirm: () => void
  onCancel: () => void
  /** 入力欄の下に出すもの */
  Preview: ComponentType
}

export const DraftForm = ({ heading, inputs, hasDraft, canConfirm, onEdit, onConfirm, onCancel, Preview }: Props) => {
  const base = useId()
  return (
    <form
      aria-label={heading}
      onSubmit={(e) => {
        e.preventDefault()
        onConfirm()
      }}
      style={{ background: '#fff', border: '1px solid #d0d7e2', padding: 8, marginBottom: 8 }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'start' }}>
        <strong>{heading}</strong>
        {inputs.map(({ key, label, hint, text, invalid }) => (
          <label key={key} style={{ fontSize: 13 }}>
            {label}{' '}
            <input
              value={text}
              onChange={(e) => onEdit(key, e.currentTarget.value)}
              autoComplete="off"
              aria-invalid={invalid}
              aria-describedby={`${base}${key}`}
              style={{ width: 110, borderColor: invalid ? '#b42318' : undefined }}
            />
            <span id={`${base}${key}`} style={{ display: 'block', fontSize: 12, color: invalid ? '#b42318' : '#4a5565' }}>
              {invalid ? `読み取れない（${hint}）` : hint}
            </span>
          </label>
        ))}
        {/* disabled にすると、押した直後にフォーカスを失う。押せないときの確定は、onConfirm の先で断る。 */}
        <button aria-disabled={!canConfirm} style={{ opacity: canConfirm ? 1 : 0.5 }}>
          確定する
        </button>
        <button type="button" aria-disabled={!hasDraft} onClick={onCancel} style={{ opacity: hasDraft ? 1 : 0.5 }}>
          下書きを捨てる
        </button>
      </div>
      <Preview />
    </form>
  )
}
```

**`parts/TwoRows.tsx`**

```tsx
import type { ComponentType } from 'react'

export const TwoRows = ({ Top, Bottom }: { Top: ComponentType; Bottom: ComponentType }) => {
  return (
    <div>
      <Top />
      <Bottom />
    </div>
  )
}
```

### 036 のままのパーツ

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

入力欄は、`limit-fields.ts` に並べます。`field` の `key` と変換するパーツの型が合わなければ、型エラーになります。

**`limit-fields.ts`**

```ts
import type { Limit } from './assemble'
import { countText } from './parts/count-text'
import { dateText } from './parts/date-text'

type Kind<V> = { hint: string; format: (value: V) => string; parse: (text: string) => { value: V } | null }

const field = <K extends Exclude<keyof Limit, 'taskId'>>(key: K, label: string, kind: Kind<Limit[K]>) => ({
  key,
  label,
  hint: kind.hint,
  read: (limit: Limit) => kind.format(limit[key]),
  write: (limit: Limit, text: string): Limit | null => {
    const parsed = kind.parse(text)
    return parsed && { ...limit, [key]: parsed.value }
  },
})

/** 決めた値の入力欄。この順に並ぶ。 */
export const limitFields = [field('due', '期限', dateText), field('days', '人日', countText)]
```

**`limit-checks.ts`** 036 と同じ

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
import { limitFields } from './limit-fields'
import { cardMetrics, summaryMetrics, type Cell } from './metrics'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { cellChanges } from './parts/cell-changes'
import { ChangeList } from './parts/ChangeList'
import { compareLimits } from './parts/compare-limits'
import { currentDate } from './parts/current-date'
import { DraftForm } from './parts/DraftForm'
import { draftMarks } from './parts/draft-marks'
import { limitDraft } from './parts/limit-draft'
import { mergeCells } from './parts/merge-cells'
import { MetricList } from './parts/MetricList'
import { moveBranch } from './parts/move-branch'
import { overallStatus } from './parts/overall-status'
import { rollUp } from './parts/roll-up'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'
import { TwoRows } from './parts/TwoRows'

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
  const drafts = app.use('下書きの保存', savedValue<Record<string, Record<string, string>>>, {
    key: 'limit-drafts',
    first: {},
    storage,
  })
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

  // 決めた値の下書き
  const draft = app.use('決めた値の下書き', limitDraft<Limit>, {
    taskId: picked.value,
    limits: limits.value,
    saveLimits: limits.set,
    empty: (taskId) => ({ taskId, due: null, days: null }),
    fields: limitFields,
    drafts: drafts.value,
    saveDrafts: drafts.set,
  })
  const marks = app.use('下書きの印', draftMarks, { drafts: drafts.value })

  // 決めた値との比較。同じ compareLimits を、いまの値と、確定した後の値に使う
  const checksOf = forecast.resultOf
  const compared = app.use('いまの値と比べる', compareLimits<Limit>, { items, limits: limits.value, checksOf })
  const previewed = app.use('確定した後の値と比べる', compareLimits<Limit>, { items, limits: draft.nextLimits, checksOf })
  const checked = app.use('行に出す判定', mergeCells<Cell>, { first: marks.cellsOf, second: compared.shortCells })
  const row = app.use('行に出す項目', mergeCells<Cell>, { first: checked.cellsOf, second: summary.resultOf })
  const card = app.use('カードに出す項目', mergeCells<Cell>, { first: compared.fullCells, second: cards.resultOf })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items, save: tasks.set })
  const { rows } = app.use('枝の行', branchRows, { items })
  const { columnsOf } = app.use('状態の列', statusColumns, { items, statusOf: status.resultOf })

  const { changes } = app.use('確定すると変わる判定', cellChanges, {
    rows,
    before: compared.fullCells,
    after: previewed.fullCells,
  })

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
  const Preview = app.show('変わる判定の表', ChangeList, { heading: '確定すると変わる判定', changes })
  const Form = app.show('決めた値の入力', DraftForm, {
    heading: derive([rows, picked.value], (all, id) => `「${all.find((row) => row.id === id)?.title}」に決めた値`),
    inputs: draft.inputs,
    hasDraft: draft.hasDraft,
    canConfirm: draft.canConfirm,
    onEdit: draft.edit,
    onConfirm: draft.confirm,
    onCancel: draft.cancel,
    Preview,
  })
  const Right = app.show('入力とボード', TwoRows, { Top: Form, Bottom: Outside })
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right })

  return { Screen, diagram: app.diagram }
}
```

036 から直したのは、このファイルだけです。`compareLimits` を2回使い、`mergeCells` を3回使っています。下書きを保存したくなければ、「下書きの保存」を `state({})` に替えます。

`diagram()` が、この組み立てから出した図です。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["決めた値の保存"]
  p3["選んだ枝の保存"]
  p4["下書きの保存"]
  p5["今日の日付"]
  p6["上位の状態"]
  p7["サマリーの集計"]
  p8["カードの集計"]
  p9["見込みの集計"]
  p10["決めた値の下書き"]
  p11["下書きの印"]
  p12["いまの値と比べる"]
  p13["確定した後の値と比べる"]
  p14["行に出す判定"]
  p15["行に出す項目"]
  p16["カードに出す項目"]
  p17["枝を動かす"]
  p18["枝の行"]
  p19["状態の列"]
  p20["確定すると変わる判定"]
  p21["行の集計項目"]
  p22["カードの集計項目"]
  p23["サマリー"]
  p24["内側のボード"]
  p25["外側のボード"]
  p26["変わる判定の表"]
  p27["決めた値の入力"]
  p28["入力とボード"]
  p29["画面"]
  p1 -->|items| p6
  p1 -->|items| p7
  p1 -->|items| p8
  p1 -->|items| p9
  p3 -->|taskId| p10
  p2 -->|limits| p10
  p2 -->|saveLimits| p10
  p4 -->|drafts| p10
  p4 -->|saveDrafts| p10
  p4 -->|drafts| p11
  p1 -->|items| p12
  p2 -->|limits| p12
  p9 -->|checksOf| p12
  p1 -->|items| p13
  p10 -->|limits| p13
  p9 -->|checksOf| p13
  p11 -->|first| p14
  p12 -->|second| p14
  p14 -->|first| p15
  p7 -->|second| p15
  p12 -->|first| p16
  p8 -->|second| p16
  p1 -->|items| p17
  p1 -->|save| p17
  p1 -->|items| p18
  p1 -->|items| p19
  p6 -->|statusOf| p19
  p18 -->|rows| p20
  p12 -->|before| p20
  p13 -->|after| p20
  p15 -->|cellsOf| p21
  p16 -->|cellsOf| p22
  p18 -->|rows| p23
  p3 -->|pickedId| p23
  p3 -->|onPick| p23
  p21 -->|Details| p23
  p19 -->|columnsOf| p24
  p17 -->|onMove| p24
  p22 -->|Details| p24
  p19 -->|columnsOf| p25
  p17 -->|onMove| p25
  p22 -->|Details| p25
  p3 -->|rootId| p25
  p24 -->|Inside| p25
  p20 -->|changes| p26
  p10 -->|inputs| p27
  p10 -->|hasDraft| p27
  p10 -->|canConfirm| p27
  p10 -->|onEdit| p27
  p10 -->|onConfirm| p27
  p10 -->|onCancel| p27
  p26 -->|Preview| p27
  p27 -->|Top| p28
  p25 -->|Bottom| p28
  p23 -->|Left| p29
  p28 -->|Right| p29
```

**`main.tsx`** 036 と同じ

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example, exampleLimits } from './example'

const { Screen } = assemble(example, exampleLimits, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 036 と同じ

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

検証したのは、決めた値の入力と、確定する前の影響の確認を、036 のパーツを直さずに足せるかです。結果は、**足せました**。036 のテスト11件も、この組み立てでそのまま通りました。

`node scripts/try-approach.mjs approaches/039-draft-and-preview /tmp/try` で、このファイルのコードを取り出し、型の確認・下の13のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 下書きの持ち方の比較

3つの形を作り、Chromium でキーを1つずつ打って比べました。比べた2つの形は、`<input type="date">` と `<input type="number">` を使っています。日付の欄は、月・日・年の順に打つ表示でした。

- **入力のたびに更新する形**：`onChange` で、決めた値の store を更新する
- **ローカル state の形**：入力欄のコンポーネントが `useState` で持ち、確定したときに store を更新する

| | 入力のたびに更新 | ローカル state | 039 この案 |
| --- | --- | --- | --- |
| 期限を 2027-12-10 に直す間に、決めた値が変わった回数 | 7回（うち6回は違う日付） | 0回 | 0回 |
| 人日を 130 に直す間に、決めた値が変わった回数 | 3回（1、13、130） | 0回 | 0回 |
| 人日に `1e` と打つ | 「決めない」になる | 変わらない | 変わらず、`1e` が残る |
| 人日に `-3` と打つ | -3 になる | 変わらない | 変わらず、`-3` が残る |
| 入力中に別の枝を選ぶ | （下書きがない） | `key` がないと、前の枝の文字が別の枝の欄に出る。`key` を付けると、下書きが消える | その枝の値が出る。戻ると、下書きが残っている |
| 読み込み直す | （下書きがない） | 下書きが消える | 下書きが残る |
| 確定した後の判定を先に出す | できない | 下書きがコンポーネントの中にあり、このままではほかのパーツから読めない | できる |

- **値の検証では、途中の値を防げない。** 期限を直す途中で保存された6つの中には、2027-12-31 と 2027-12-01 のような、正しい形の日付があった。人日の 1 と 13 も同じ。確定の操作で区切る必要がある。
- **`type="date"` と `type="number"` は使わなかった。** 途中の日付や `1e` のとき、`value` は空文字になり、「空にした」と区別するには `validity.badInput` を読む必要がある。打った文字が DOM の中にしかないので、store にも残せない。この案は文字の入力欄にし、`date-text` と `count-text` で変換する。
- **全角の数字も使える。** IME で「２８」と入れると、28 として判定が出て、確定すると 28 が保存された。

### 1文字の入力にかかる手間

キーを押してからレイアウトまでの中央値と、再レンダリングされたコンポーネントの数です（ボードとサマリーをつなぐ部品の数。40回の入力を2度測った）。

| | 入力のたびに更新 | ローカル state | 039 この案 |
| --- | --- | --- | --- |
| 1,102件 | 4.1・4.2ミリ秒、263個 | 0.5・0.5ミリ秒、フォームだけ | 1.5・1.5ミリ秒、2個 |
| 11,020件 | 32.9・32.0ミリ秒、2,278個 | 0.8・0.7ミリ秒、フォームだけ | 6.7・6.4ミリ秒、2個 |

この案の2個は、入力フォームと、変わる判定の表です。ただし、**最初の1文字だけは、サマリーの行が全部再レンダリングされます**（1,102件で約18ミリ秒、11,020件で約67ミリ秒）。「下書き あり」の印が付くためです。

### 画面

Chromium（1,280×800、ヘッドレス）で動かした結果です。

- **上の階層への影響が、確定する前に分かる。** 例のデータで「入力の確認」の期限を 2027-01-15 と入力すると、そのタスクの「11日超過」が「余裕7日」に変わることと、「受注の受付」といちばん上の「下の超過」がなくなることが、表に3行で出た。その間も、サマリーは「11日超過」のままだった。
- **先に出した判定は、いつも別の計算と合う。** 1,102件で、入力・確定・下書きを捨てる・カードを動かす（45回、うち上位のカードが8回）・枝を選ぶ・読み込み直すを、不規則に300回行った。サマリーの行の延べ65,100か所と、「確定すると変わる判定」の150行を、画面のコードを使わない計算と比べ、違いは0だった。確定していないのに決めた値が変わったことも、1度もなかった。
- **サマリーと入れ子のボードは、036 のまま使える。** 「受注の受付」に下書きを残したまま、その下の「入力の確認」のカードを「終わった」へ動かせた。
- **キーボードだけで確定できる。** 欄から Enter でも、Tab で「確定する」に移って Space でも確定でき、フォーカスはその場所に残った。

作りながら分かったこと：

- **書きかえた項目だけを持つと、ほかの項目を巻き戻さない。** 下書きに全部の項目を写すと、入力の途中で決めた値の別の項目が変わったとき、確定で古い値に戻る。
- **派生状態が関数を返すときは、作り直しに気をつける。** `draft-marks` が下書きから直接 `cellsOf` を作ると、1文字ごとに新しい関数になり、サマリーの全部の行が再レンダリングされる。印の付くタスクが変わったときだけ、作り直すようにした。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { assemble, type Limit, type Task } from './assemble'
import { example, exampleLimits } from './example'
import { together } from './library/metric'
import { state } from './library/value'
import { limitChecks } from './limit-checks'
import { limitFields } from './limit-fields'
import { cellChanges } from './parts/cell-changes'
import { compareLimits } from './parts/compare-limits'
import { countText } from './parts/count-text'
import { dateText } from './parts/date-text'
import { draftMarks } from './parts/draft-marks'
import { limitDraft } from './parts/limit-draft'
import { rollUp } from './parts/roll-up'

afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const TODAY = '2026-12-24'
const start = (storage = memory()) => {
  const { Screen } = assemble(example, exampleLimits, storage, () => new Date(2026, 11, 24, 9))
  render(<Screen />)
  return { limits: () => JSON.parse(storage.getItem('limits') ?? 'null') as Limit[] | null }
}
const row = (name: string) => within(screen.getByRole('navigation')).getByRole('button', { name: new RegExp(`^${name}`) })
const pick = (name: string) => fireEvent.click(row(name))
const input = (label: string) => screen.getByLabelText<HTMLInputElement>(new RegExp(`^${label}`))
const type = (label: string, text: string) => fireEvent.change(input(label), { target: { value: text } })
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const changes = () => screen.queryAllByRole('row').slice(1).map((r) => [...r.children].map((c) => c.textContent))

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files).length).toBeGreaterThan(0)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|metric))$/.test(x))).toEqual([])
})

test('確定するまで決めた値は変わらず、上の階層まで、変わる判定が先に出る', () => {
  const { limits } = start()
  pick('入力の確認')
  type('期限', '2027-01-15')
  expect(changes()).toEqual([
    ['受注システムの入れ替え・下の超過', '1件', 'なし'],
    ['受注の受付・下の超過', '1件', 'なし'],
    ['入力の確認・期限', '2026-12-28 まで・見込み 2027-01-08（11日超過）', '2027-01-15 まで・見込み 2027-01-08（余裕7日）'],
  ])
  expect(limits()).toBeNull()
  expect(row('入力の確認').textContent).toContain('期限 11日超過')
  click('確定する')
  expect(limits()).toContainEqual({ taskId: 't4', due: '2027-01-15', days: 12 })
  expect(limits()).toHaveLength(3)
  expect(row('入力の確認').textContent).not.toMatch(/超過|下書き/)
  expect(changes()).toEqual([])
})

test('読み取れない文字があると、ほかの項目が正しくても確定できず、文字は残る', () => {
  const { limits } = start()
  type('期限', '2027-03-31')
  type('人日', '3o')
  expect(input('人日').getAttribute('aria-invalid')).toBe('true')
  expect(input('期限').getAttribute('aria-invalid')).toBe('false')
  expect(changes()).toEqual([])
  click('確定する')
  fireEvent.submit(screen.getByRole('form'))
  expect(limits()).toBeNull()
  expect([input('期限').value, input('人日').value]).toEqual(['2027-03-31', '3o'])
  type('人日', '30')
  click('確定する')
  expect(limits()).toContainEqual({ taskId: 't1', due: '2027-03-31', days: 30 })
})

test('空にして確定すると「決めない」になり、決めていなかった枝には新しく決められる', () => {
  const { limits } = start()
  type('人日', '')
  click('確定する')
  expect(limits()).toContainEqual({ taskId: 't1', due: '2027-01-31', days: null })
  pick('受注の受付')
  type('人日', '16')
  expect(changes()).toEqual([
    ['受注システムの入れ替え・下の超過', '1件', '2件'],
    ['受注の受付・人日', 'なし', '16 まで・見込み 17（1人日超過）'],
  ])
  click('確定する')
  expect(limits()).toContainEqual({ taskId: 't2', due: null, days: 16 })
})

test('下書きは枝ごとに残り、別の枝に混ざらず、読み込み直しても続けられる', () => {
  const storage = memory()
  start(storage)
  type('期限', '2027-02-')
  pick('入力の確認')
  expect([input('期限').value, input('人日').value]).toEqual(['2026-12-28', '12'])
  type('人日', '11')
  expect(row('受注システムの入れ替え').textContent).toContain('下書き あり')
  click('確定する')
  cleanup()
  const { limits } = start(storage)
  expect(row('入力の確認').textContent).not.toContain('下書き')
  pick('受注システムの入れ替え')
  expect(input('期限').value).toBe('2027-02-')
  expect(limits()).toContainEqual({ taskId: 't1', due: '2027-01-31', days: 25 })
})

test('捨てるか、元の文字に戻すと、下書きがなくなる', () => {
  start()
  type('人日', '30')
  type('期限', '2027-0')
  click('下書きを捨てる')
  expect([input('期限').value, input('人日').value]).toEqual(['2027-01-31', '25'])
  expect(row('受注システムの入れ替え').textContent).not.toContain('下書き')
  type('人日', '2')
  expect(row('受注システムの入れ替え').textContent).toContain('下書き')
  type('人日', '25')
  expect(row('受注システムの入れ替え').textContent).not.toContain('下書き')
})

test('入力中に下の作業を動かすと、下書きは残り、確定した後の判定が変わる', () => {
  start()
  pick('入力の確認')
  type('期限', '2026-12-31')
  expect(changes().at(-1)![2]).toContain('8日超過')
  click('与信の照合を終わったへ')
  expect(input('期限').value).toBe('2026-12-31')
  expect(changes()).toEqual([
    ['入力の確認・期限', '2026-12-28 まで・見込み 2026-12-24（余裕4日）', '2026-12-31 まで・見込み 2026-12-24（余裕7日）'],
  ])
})

test('入力の途中で決めた値のほうが変わっても、書きかえていない項目は、新しい値を使う', () => {
  const limits = state<Limit[]>([{ taskId: 'a', due: null, days: 5 }])
  const drafts = state<Record<string, Record<string, string>>>({})
  const draft = limitDraft<Limit>({
    taskId: state('a').value,
    limits: limits.value,
    saveLimits: limits.set,
    empty: (taskId) => ({ taskId, due: null, days: null }),
    fields: limitFields,
    drafts: drafts.value,
    saveDrafts: drafts.set,
  })
  draft.edit('days', '8')
  limits.set([{ taskId: 'a', due: '2027-01-31', days: 5 }])
  draft.confirm()
  expect(limits.value.getState()).toEqual([{ taskId: 'a', due: '2027-01-31', days: 8 }])
})

test('不規則な木でも、先に出した「確定した後」が、本当に確定した後と合う', () => {
  let seed = 11
  const r = (below: number) => (seed = (seed * 48271) % 2147483647) % below
  const date = () => (r(5) === 0 ? null : `2026-12-${10 + r(20)}`)
  let shown = 0
  for (let n = 0; n < 60; n++) {
    const all: Task[] = Array.from({ length: 40 }, (_, i) => ({
      id: `n${i}`,
      parentId: i === 0 ? null : `n${r(i)}`,
      title: `${i}`,
      status: (['todo', 'doing', 'done'] as const)[r(3)]!,
      days: r(5) === 0 ? null : r(20) + 1,
      due: date(),
    }))
    const uppers = all.filter((t) => all.some((c) => c.parentId === t.id))
    const limitOf = (taskId: string): Limit => ({ taskId, due: date(), days: r(4) === 0 ? null : r(120) })
    const limits = state(uppers.filter(() => r(3) > 0).map((t) => limitOf(t.id)))
    const drafts = state<Record<string, Record<string, string>>>({})
    const target = uppers[r(uppers.length)]!.id
    const draft = limitDraft<Limit>({
      taskId: state(target).value,
      limits: limits.value,
      saveLimits: limits.set,
      empty: (taskId) => ({ taskId, due: null, days: null }),
      fields: limitFields,
      drafts: drafts.value,
      saveDrafts: drafts.set,
    })
    const items = state(all).value
    const { resultOf } = rollUp({ items, metric: state(together(limitChecks(TODAY))).value })
    const cells = (given: typeof limits.value) => compareLimits({ items, limits: given, checksOf: resultOf }).fullCells
    const before = cells(limits.value)
    const { changes } = cellChanges({ rows: items, before, after: cells(draft.nextLimits) })
    const texts = () => new Map(all.flatMap((t) => before.getState()(t.id).map((c) => [`${t.id} ${c.label}`, c.text])))

    const next = limitOf(target)
    draft.edit('due', dateText.format(next.due))
    draft.edit('days', countText.format(next.days))
    const promised = texts()
    for (const c of changes.getState()) {
      expect(promised.get(`${c.id} ${c.label}`) ?? null).toBe(c.before)
      if (c.after === null) promised.delete(`${c.id} ${c.label}`)
      else promised.set(`${c.id} ${c.label}`, c.after)
    }
    shown += changes.getState().length
    draft.confirm()
    expect(texts()).toEqual(promised)
    expect(changes.getState()).toEqual([])
  }
  expect(shown).toBeGreaterThan(60)
})

test('入力の文字を、決まった形だけ値にする', () => {
  const dates = ['2027-01-31', ' 2027/01/31 ', '２０２７－０１－３１', '2028-02-29', '', '2027-02-29', '2027-1-31', '2027-01-3', '0202-01-31', '20271-01-31', '来月']
  expect(dates.map((text) => dateText.parse(text)?.value)).toEqual([
    '2027-01-31', '2027-01-31', '2027-01-31', '2028-02-29', null, ...Array(6).fill(undefined),
  ])
  const counts = ['25', ' ２５ ', '0', '', '-3', '1.5', '1e3', '9'.repeat(10)]
  expect(counts.map((text) => countText.parse(text)?.value)).toEqual([25, 25, 0, null, ...Array(4).fill(undefined)])
})

test('下書きの文字が変わっても、印を付けるタスクが同じなら、サマリーの行は再レンダリングされない', () => {
  const drafts = state<Record<string, unknown>>({ a: { days: '1' } })
  const { cellsOf } = draftMarks({ drafts: drafts.value })
  let told = 0
  cellsOf.subscribe(() => void told++)
  drafts.set({ a: { days: '12' } })
  expect(told).toBe(0)
  drafts.set({})
  expect(told).toBe(1)
})

test('変換できる型が違う項目は、型エラーになる', () => {
  type Field = Parameters<typeof limitDraft<Limit>>[0]['fields'][number]
  // @ts-expect-error days は文字ではなく、数か null
  const wrong: Field = { key: 'days', label: '', hint: '', read: () => '', write: (l, text) => ({ ...l, days: text }) }
  expect(wrong.key).toBe('days')
})

test('依存関係の図が、組み立てからできる', () => {
  expect(assemble(example, exampleLimits, memory()).diagram()).toContain('-->|limits|')
})
```

守りを1つずつ外すと、テストが失敗することも確かめました。読み取れない文字のまま確定する・確定しても下書きを消さない・同じタスクの値を二重に入れる・ほかの項目やほかの枝の下書きを消す・元の文字に戻しても下書きを残す・実在しない日付を通す・全角の数字を読まない・片方だけにある判定を並べない・確定した後の比較に、いまの値をつなぐなど、23通りです。

## ほかの方式との違い

| | [010 トランザクション](../010-transactions/README.md) | [032 状態機械](../032-operation-state-machine/README.md) | [036 決めた値と見込み](../036-limits-and-forecasts/README.md) | 039 この案 |
| --- | --- | --- | --- | --- |
| 決めた値 | 持たない | 持たない | 読むだけ | 画面から入力して変える |
| 途中の状態 | 更新する関数の中だけの draft | 操作の段階 | ない | タスクごとの、入力した文字 |
| 途中の状態の寿命 | 1回の更新が終わるまで | 操作が終わるまで | — | 確定するか、捨てるまで。読み込み直しても残る |
| 正しくない値 | 更新を断る | その段階で断る | （扱わない） | 文字のまま残し、確定だけを止める |
| 結果を知るとき | 更新した後 | 断られたとき | 更新した後 | 確定する前 |

## 弱い点とオーナーの指摘

弱い点：

- **確定は、1つの枝ずつ。** 「こちらの人日を減らして、あちらに回す」ときも、2つの下書きを合わせた影響は見られず、2回に分けて確定する。次の題（A-042）にした。
- **決めた値どうしの食い違いは、入力しても分からない。** 子に、親より後の期限や、親より多い人日を入れても、そのまま確定できる。036 からの弱い点。
- **カレンダーから日付を選べない。** 文字の入力欄にしたため。選ぶ部品を足すなら、選んだ日付を `onEdit` に渡せば済む見込みだが、作っていない。
- **打っている途中でも「読み取れない」と出る。** 日付は、最後の1文字を打つまで赤い文字のまま。欄を離れるまで待つ仕組みはない。
- **表が出ると、ボードが下にずれる。** 例のデータでは、3行の表で98ピクセル下がった。
- **最初の1文字だけ、サマリーが全部再レンダリングされる。** 028 の、ID ごとに購読する仕組みを使えば減らせる見込み。
- **確定した後に、前の値へ戻せない。** 誰がいつ変えたかも残らない。
- **ほかのタブで変えた決めた値は、受け取らない。** 036 と同じで、後から保存したほうが残る。
- **判定の変化を、スクリーンリーダーに知らせない。** 表は出るが、live region ではない。読み上げは試していない。
- **Firefox と Safari では動かしていない。**

オーナーの指摘：まだありません。
