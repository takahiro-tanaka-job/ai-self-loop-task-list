# 042 複数の枝の下書きをまとめて判定し、1回の更新で確定する

## 狙い

別々の時に入力した複数の枝の下書きから、確定するものを選び、合わせた影響を確かめてから、1回の更新で確定するアーキテクチャです。

- **構成**：039 の `limit-draft` を、選んだ枝の入力を扱う `draft-texts` と、選んだ下書きをまとめる `draft-batch` に分ける。決めた値と下書きをまとめて保存する `saved-record` と、決めた値どうしの食い違いを出す `compare-decided` を足す
- **状態の持ち方**：正本のタスクは 039 と同じ store。決めた値と下書きは1つの store に入れ、localStorage の1つのキーに保存する。確定する対象から外したかどうかは、下書きの中に持つ
- **データフロー**：入力 → 下書き → `draft-batch` が、選んだ下書きを全部当てはめた決めた値の一覧を派生状態として作る → `compare-limits` と `compare-decided` を、いまの一覧と確定した後の一覧に使う → `cell-changes` が違いを並べる。確定は、保存できたときだけ store を1回更新する
- **依存の向き**：パーツどうしは import しない。`compare-limits` は下書きがあることも、何件をまとめたかも知らない。食い違いの決まりは `days-share` と `due-order` に分け、`limit-rules.ts` に並べる
- **トレードオフ**：減らす側と増やす側の片方だけが確定することがなく、保存に失敗しても一部だけが変わらない。前の判定のパーツは直さずに使える。一方、1文字の入力ごとに全部の判定を計算し直すので、039 より遅い。食い違いは知らせるだけで、確定は止めない

## 全体の形

```mermaid
flowchart LR
  F["DraftFields<br/>選んだ枝の入力欄"]
  T["draft-texts"]
  S["saved-record<br/>決めた値と下書き（1つのキー）"]
  B["draft-batch<br/>選んだ下書きを当てはめる"]
  P["DraftBatchPanel<br/>下書きの一覧と確定ボタン"]
  K1["compare-limits と compare-decided<br/>いま"]
  K2["compare-limits と compare-decided<br/>確定した後"]
  C["cell-changes（039 のまま）"]
  V["ChangeList（039 のまま）"]
  F -->|onEdit| T
  T -->|"keep（下書きだけ）"| S
  S -->|"limits・drafts"| T
  T -->|inputs| F
  S -->|"limits・drafts"| B
  B -->|entries| P
  P -.->|"onToggle・onConfirm"| B
  B -.->|"commit（決めた値と下書きを1回で）"| S
  S -->|limits| K1
  B -->|nextLimits| K2
  K1 -->|before| C
  K2 -->|after| C
  C --> V
  V --> P
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value`・`library/metric` と React だけ。
2. 決めた値を更新するのは、`draft-batch` の `confirm` だけにする。決めた値の更新と、確定した下書きの削除は、1回の `commit` で行う。
3. `commit` は、保存できたときだけ store を変える。文字の入力は `keep` で store に入れ、保存できなくても画面に残す。
4. 新しい下書きは、はじめから確定する対象に入れる。対象から外せるのは、利用者だけにする。
5. 対象の中に読み取れない下書きが1つでもあれば、全体を確定できず、確定した後の判定も出さない。飛ばして残りだけを確定することはしない。

## 共通ライブラリ

3ファイル、161行です。3つとも 039 のままで、足したものはありません。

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

34個です。26個は 039 のまま1文字も直さず、2個（`limit-draft` と `DraftForm`）を外し、8個（321行）を足しました。

| パーツ | 引数・Props | 039 からの変更 |
| --- | --- | --- |
| `saved-record` 複数の値を1つのキーに保存する | `key` `first` `storage` | 新規（40行） |
| `draft-texts` 選んだ枝の入力を下書きに入れる | `taskId` `limits` `empty` `fields` `drafts` `save` | `limit-draft` の入力の部分（51行） |
| `draft-batch` 選んだ下書きをまとめて確定する | `tasks` `limits` `empty` `fields` `drafts` `saveDrafts` `commit` | `limit-draft` の確定の部分を、複数に広げた（70行） |
| `compare-decided` 決めた値どうしの食い違いを出す | `items` `limits` `rules` | 新規（35行） |
| `days-share` 人日の合計の決まり | （値） | 新規（12行） |
| `due-order` 期限の順番の決まり | （値） | 新規（14行） |
| `DraftFields` 入力欄 | `heading` `inputs` `hasDraft` `onEdit` `onCancel` | `DraftForm` から、確定ボタンと `Preview` を除いた（43行） |
| `DraftBatchPanel` 下書きの一覧と確定ボタン | `entries` `canConfirm` `saved` `onToggle` `onOpen` `onConfirm` `Preview` | 新規（56行） |
| 残りの26個 | 039 と同じ | なし |

`limit-draft` と `DraftForm` は、直さずに残すこともできました。ただ、「この枝だけを確定」と「まとめて確定」の2つのボタンが並び、前者は合わせた影響を見ずに確定できてしまうので、外しました。

### 保存するパーツ

**`parts/saved-record.ts`**

```ts
import { derive, state, type Value } from '../library/value'

type Needs<S> = { key: string; first: S; storage: Pick<Storage, 'getItem' | 'setItem'> }

/** 複数の値を、1つのキーにまとめて保存する。項目ごとの Value と、まとめて変える関数を返す。 */
export const savedRecord = <S extends Record<string, unknown>>({ key, first, storage }: Needs<S>) => {
  const text = storage.getItem(key)
  const { value, set } = state<S>(text === null ? first : JSON.parse(text))
  const saved = state(true)

  const write = (next: S) => {
    try {
      storage.setItem(key, JSON.stringify(next))
      saved.set(true)
    } catch {
      saved.set(false)
    }
    return saved.value.getState()
  }
  const values = Object.fromEntries(
    Object.keys(first).map((name) => [name, derive([value], (all) => all[name])]),
  ) as { [K in keyof S]: Value<S[K]> }

  return {
    ...values,
    /** 最後の保存ができたか */
    saved: saved.value,
    /** 保存できたときだけ変える。保存できなければ、どの項目も変えない。 */
    commit: (part: Partial<S>) => {
      const next = { ...value.getState(), ...part }
      if (write(next)) set(next)
    },
    /** 保存できなくても変える。打った文字を失わないために使う。 */
    keep: (part: Partial<S>) => {
      const next = { ...value.getState(), ...part }
      write(next)
      set(next)
    },
  }
}
```

039 まで使ってきた `saved-value` は、store を変えた後に保存します。保存で例外が出ると、画面の state だけが先に進みます。`commit` は、先に保存します。

### 下書きのパーツ

**`parts/draft-texts.ts`**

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
/** texts は、書きかえた項目の文字だけを持つ。held は、まとめて確定する対象から外したか。 */
type Drafts = Record<string, { texts: Record<string, string>; held: boolean }>
type Needs<L extends { taskId: string }> = {
  /** 入力するタスク */
  taskId: Value<string>
  limits: Value<L[]>
  /** まだ何も決めていないタスクの値 */
  empty: (taskId: string) => L
  fields: Field<L>[]
  drafts: Value<Drafts>
  save: (next: { drafts: Drafts }) => void
}

/** 選んだタスクの入力欄を作り、入力した文字を下書きに入れる。 */
export const draftTexts = <L extends { taskId: string }>({ taskId, limits, empty, fields, drafts, save }: Needs<L>) => {
  const current = derive([limits, taskId], (all, id) => all.find((l) => l.taskId === id) ?? empty(id))
  const draft = derive([drafts, taskId], (all, id) => all[id])

  const put = (texts: Record<string, string>) => {
    const { [taskId.getState()]: before, ...others } = drafts.getState()
    const next = { texts, held: before?.held ?? false }
    save({ drafts: Object.keys(texts).length === 0 ? others : { ...others, [taskId.getState()]: next } })
  }
  return {
    inputs: derive([current, draft], (limit, kept) =>
      fields.map(({ key, label, hint, read, write }) => {
        const text = kept?.texts[key] ?? read(limit)
        return { key, label, hint, text, invalid: write(limit, text) === null }
      }),
    ),
    hasDraft: derive([draft], (kept) => kept !== undefined),
    edit: (key: string, text: string) => {
      const { [key]: _, ...others } = draft.getState()?.texts ?? {}
      const before = fields.find((f) => f.key === key)!.read(current.getState())
      // 元の文字に戻したら、書きかえていないことにする
      put(text === before ? others : { ...others, [key]: text })
    },
    cancel: () => put({}),
  }
}
```

**`parts/draft-batch.ts`**

```ts
import { derive, type Value } from '../library/value'

type Field<L> = {
  key: string
  label: string
  read: (limit: L) => string
  /** 読めない文字なら null を返す */
  write: (limit: L, text: string) => L | null
}
type Drafts = Record<string, { texts: Record<string, string>; held: boolean }>
type Needs<L extends { taskId: string }> = {
  /** 下書きを並べる順番と、名前 */
  tasks: Value<{ id: string; title: string }[]>
  limits: Value<L[]>
  empty: (taskId: string) => L
  fields: Field<L>[]
  drafts: Value<Drafts>
  saveDrafts: (next: { drafts: Drafts }) => void
  /** 決めた値と下書きを、1回で変える */
  commit: (next: { limits: L[]; drafts: Drafts }) => void
}

/** 複数のタスクの下書きを1つにまとめ、1回で確定する。 */
export const draftBatch = <L extends { taskId: string }>(needs: Needs<L>) => {
  const { tasks, limits, empty, fields, drafts, saveDrafts, commit } = needs

  const entries = derive([tasks, limits, drafts], (all, decided, kept) => {
    const limitOf = new Map(decided.map((l) => [l.taskId, l]))
    return all.flatMap(({ id, title }) => {
      const draft = kept[id]
      if (!draft) return []
      const before = limitOf.get(id) ?? empty(id)
      let after = before
      const edits = fields.flatMap(({ key, label, read, write }) => {
        const text = draft.texts[key]
        if (text === undefined) return []
        const next = write(after, text)
        after = next ?? after
        return [{ label, before: read(before), after: next ? read(next) : text, invalid: next === null }]
      })
      return [{ id, title, included: !draft.held, invalid: edits.some((e) => e.invalid), edits, after }]
    })
  })
  const included = derive([entries], (all) => all.filter((e) => e.included))
  const canConfirm = derive([included], (all) => all.length > 0 && all.every((e) => !e.invalid))
  /** 確定した後の、決めた値の一覧。確定できなければ、いまの一覧と同じ配列。 */
  const nextLimits = derive([limits, included, canConfirm], (all, chosen, ready) => {
    if (!ready) return all
    const changed = new Set(chosen.map((e) => e.id))
    return [...all.filter((l) => !changed.has(l.taskId)), ...chosen.map((e) => e.after)]
  })

  return {
    entries,
    nextLimits,
    canConfirm,
    /** まとまりに入れるか、外すかを切り替える */
    toggle: (id: string) => {
      const all = drafts.getState()
      const draft = all[id]
      if (draft) saveDrafts({ drafts: { ...all, [id]: { ...draft, held: !draft.held } } })
    },
    confirm: () => {
      if (!canConfirm.getState()) return
      const done = new Set(included.getState().map((e) => e.id))
      const rest = Object.entries(drafts.getState()).filter(([id]) => !done.has(id))
      commit({ limits: nextLimits.getState(), drafts: Object.fromEntries(rest) })
    },
  }
}
```

### 決めた値どうしを比べるパーツ

**`parts/compare-decided.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null }
type Rule<L> = {
  label: string
  /** この項目の値が決まっているか */
  decided: (limit: L) => boolean
  /** 決めた値を、下でいちばん近くに決めた値と比べる。食い違いがなければ null を返す。 */
  check: (own: L, below: L[]) => string | null
}
type Needs<L extends { taskId: string }> = { items: Value<Item[]>; limits: Value<L[]>; rules: Rule<L>[] }

/** 上位と下位に決めた値どうしの食い違いを、上位のタスクごとに出す。 */
export const compareDecided = <L extends { taskId: string }>({ items, limits, rules }: Needs<L>) => {
  const cellsOf = derive([items, limits], (all, decided) => {
    const parents = new Set(all.map((t) => t.parentId))
    const limitOf = new Map(decided.map((l) => [l.taskId, l]))
    const cells = new Map<string, { label: string; text: string; alert: boolean }[]>()
    for (const rule of rules) {
      const nearest = new Map<string | null, L[]>()
      // 親は子より前に並んでいるので、後ろから集める
      for (const { id, parentId } of all.toReversed()) {
        const below = nearest.get(id) ?? []
        const own = parents.has(id) ? limitOf.get(id) : undefined
        const uses = own !== undefined && rule.decided(own)
        const text = uses ? rule.check(own, below) : null
        if (text !== null) cells.set(id, [...(cells.get(id) ?? []), { label: rule.label, text, alert: true }])
        // 値のない階層は飛ばし、下の値をそのまま上に渡す
        nearest.set(parentId, [...(nearest.get(parentId) ?? []), ...(uses ? [own] : below)])
      }
    }
    return (id: string) => cells.get(id) ?? []
  })
  return { cellsOf }
}
```

結果は `compare-limits` と同じ `cellsOf` の形なので、039 の `merge-cells` と `cell-changes` に、そのまま渡せます。

**`parts/days-share.ts`**

```ts
type Limit = { days: number | null }

/** 下に決めた人日の合計が、上位に決めた人日を超えていないか。 */
export const daysShare = {
  label: '人日の配分',
  decided: ({ days }: Limit) => days !== null,
  check: (own: Limit, below: Limit[]) => {
    const sum = below.reduce((total, { days }) => total + (days ?? 0), 0)
    const over = sum - (own.days ?? 0)
    return over > 0 ? `下に決めた合計が ${sum}（${over}人日多い）` : null
  },
}
```

**`parts/due-order.ts`**

```ts
type Limit = { due: string | null }

const DAY = 86_400_000

/** 下に決めた期限が、上位に決めた期限より遅くないか。 */
export const dueOrder = {
  label: '期限の順番',
  decided: ({ due }: Limit) => due !== null,
  check: (own: Limit, below: Limit[]) => {
    const latest = below.reduce((last, { due }) => (due !== null && due > last ? due : last), own.due ?? '')
    if (own.due === null || latest === own.due) return null
    return `下に ${latest} まで（${(Date.parse(latest) - Date.parse(own.due)) / DAY}日遅い）`
  },
}
```

### UI のパーツ

**`parts/DraftFields.tsx`**

```tsx
import { useId } from 'react'

type Input = { key: string; label: string; hint: string; text: string; invalid: boolean }
type Props = {
  heading: string
  inputs: Input[]
  hasDraft: boolean
  onEdit: (key: string, text: string) => void
  onCancel: () => void
}

export const DraftFields = ({ heading, inputs, hasDraft, onEdit, onCancel }: Props) => {
  const base = useId()
  return (
    <div
      role="group"
      aria-labelledby={base}
      style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'start', background: '#fff', border: '1px solid #d0d7e2', padding: 8 }}
    >
      <strong id={base}>{heading}</strong>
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
      {/* disabled にすると、押した直後にフォーカスを失う */}
      <button aria-disabled={!hasDraft} onClick={onCancel} style={{ opacity: hasDraft ? 1 : 0.5 }}>
        この枝の下書きを捨てる
      </button>
    </div>
  )
}
```

**`parts/DraftBatchPanel.tsx`**

```tsx
import type { ComponentType } from 'react'

type Edit = { label: string; before: string; after: string; invalid: boolean }
type Entry = { id: string; title: string; included: boolean; invalid: boolean; edits: Edit[] }
type Props = {
  entries: Entry[]
  canConfirm: boolean
  /** 最後の保存ができたか */
  saved: boolean
  onToggle: (id: string) => void
  onOpen: (id: string) => void
  onConfirm: () => void
  /** 下書きの一覧の下に出すもの */
  Preview: ComponentType
}

export const DraftBatchPanel = ({ entries, canConfirm, saved, onToggle, onOpen, onConfirm, Preview }: Props) => {
  const included = entries.filter((e) => e.included)
  const unreadable = included.filter((e) => e.invalid)
  return (
    <section
      aria-label="下書きをまとめて確定"
      style={{ background: '#fff', border: '1px solid #d0d7e2', padding: 8, margin: '8px 0', fontSize: 13 }}
    >
      {entries.map(({ id, title, included, edits }) => (
        <div key={id} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <label>
            <input type="checkbox" checked={included} onChange={() => onToggle(id)} /> {title}
          </label>
          {edits.map(({ label, before, after, invalid }) => (
            <span key={label} style={{ color: invalid ? '#b42318' : undefined }}>
              {label} {before || 'なし'} → {after || 'なし'}
              {invalid && '（読み取れない）'}
            </span>
          ))}
          <button aria-label={`${title}の入力欄を開く`} onClick={() => onOpen(id)}>
            開く
          </button>
        </div>
      ))}
      {/* disabled にすると、押した直後にフォーカスを失う。押せないときの確定は、onConfirm の先で断る。 */}
      <button aria-disabled={!canConfirm} onClick={onConfirm} style={{ opacity: canConfirm ? 1 : 0.5 }}>
        選んだ{included.length}件を確定する
      </button>
      {unreadable.length > 0 && (
        <span style={{ color: '#b42318', marginLeft: 8 }}>
          読み取れない下書きがある（{unreadable.map((e) => e.title).join('、')}）。直すか、選択から外すと確定できる。
        </span>
      )}
      <div role="alert" style={{ color: '#b42318' }}>
        {!saved && 'ブラウザーに保存できなかった。決めた値は変わっていない。'}
      </div>
      <Preview />
    </section>
  )
}
```

### 039 のままのパーツ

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

決めた値どうしの決まりは、`limit-rules.ts` に並べます。決まりを足すときは、`label`・`decided`・`check` を持つパーツを作り、ここに1つ足します。

**`limit-rules.ts`**

```ts
import { daysShare } from './parts/days-share'
import { dueOrder } from './parts/due-order'

/** 決めた値どうしで確かめる決まり。この順に並ぶ。 */
export const limitRules = [dueOrder, daysShare]
```

**`limit-fields.ts`** 039 と同じ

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
import { limitRules } from './limit-rules'
import { cardMetrics, summaryMetrics, type Cell } from './metrics'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { cellChanges } from './parts/cell-changes'
import { ChangeList } from './parts/ChangeList'
import { compareDecided } from './parts/compare-decided'
import { compareLimits } from './parts/compare-limits'
import { currentDate } from './parts/current-date'
import { draftBatch } from './parts/draft-batch'
import { DraftBatchPanel } from './parts/DraftBatchPanel'
import { DraftFields } from './parts/DraftFields'
import { draftMarks } from './parts/draft-marks'
import { draftTexts } from './parts/draft-texts'
import { mergeCells } from './parts/merge-cells'
import { MetricList } from './parts/MetricList'
import { moveBranch } from './parts/move-branch'
import { overallStatus } from './parts/overall-status'
import { rollUp } from './parts/roll-up'
import { savedRecord } from './parts/saved-record'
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

/** 決めた値と下書き。1回で変えるので、1つのキーに保存する。 */
export type Plan = { limits: Limit[]; drafts: Record<string, { texts: Record<string, string>; held: boolean }> }

export const assemble = (
  first: Task[],
  firstLimits: Limit[],
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  now: () => Date = () => new Date(),
) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const plan = app.use('決めた値と下書きの保存', savedRecord<Plan>, {
    key: 'plan',
    first: { limits: firstLimits, drafts: {} },
    storage,
  })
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

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items, save: tasks.set })
  const { rows } = app.use('枝の行', branchRows, { items })
  const { columnsOf } = app.use('状態の列', statusColumns, { items, statusOf: status.resultOf })

  // 決めた値の下書き
  const { limits, drafts } = plan
  const empty = (taskId: string): Limit => ({ taskId, due: null, days: null })
  const texts = app.use('選んだ枝の入力', draftTexts<Limit>, {
    taskId: picked.value,
    limits,
    empty,
    fields: limitFields,
    drafts,
    save: plan.keep,
  })
  const batch = app.use('下書きのまとまり', draftBatch<Limit>, {
    tasks: rows,
    limits,
    empty,
    fields: limitFields,
    drafts,
    saveDrafts: plan.keep,
    commit: plan.commit,
  })
  const marks = app.use('下書きの印', draftMarks, { drafts })

  // 決めた値の判定。同じパーツを、いまの値と、確定した後の値に使う
  const checksOf = forecast.resultOf
  const compared = app.use('いまの値と見込み', compareLimits<Limit>, { items, limits, checksOf })
  const decided = app.use('いまの値どうし', compareDecided<Limit>, { items, limits, rules: limitRules })
  const nextLimits = batch.nextLimits
  const nextCompared = app.use('確定した後の値と見込み', compareLimits<Limit>, { items, limits: nextLimits, checksOf })
  const nextDecided = app.use('確定した後の値どうし', compareDecided<Limit>, { items, limits: nextLimits, rules: limitRules })

  const before = app.use('いまの判定', mergeCells<Cell>, { first: compared.fullCells, second: decided.cellsOf })
  const after = app.use('確定した後の判定', mergeCells<Cell>, { first: nextCompared.fullCells, second: nextDecided.cellsOf })
  const { changes } = app.use('確定すると変わる判定', cellChanges, { rows, before: before.cellsOf, after: after.cellsOf })

  const short = app.use('行に出す判定', mergeCells<Cell>, { first: compared.shortCells, second: decided.cellsOf })
  const marked = app.use('行に出す印と判定', mergeCells<Cell>, { first: marks.cellsOf, second: short.cellsOf })
  const row = app.use('行に出す項目', mergeCells<Cell>, { first: marked.cellsOf, second: summary.resultOf })
  const card = app.use('カードに出す項目', mergeCells<Cell>, { first: before.cellsOf, second: cards.resultOf })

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
  const Fields = app.show('決めた値の入力', DraftFields, {
    heading: derive([rows, picked.value], (all, id) => `「${all.find((row) => row.id === id)?.title}」に決めた値`),
    inputs: texts.inputs,
    hasDraft: texts.hasDraft,
    onEdit: texts.edit,
    onCancel: texts.cancel,
  })
  const Batch = app.show('まとめて確定', DraftBatchPanel, {
    entries: batch.entries,
    canConfirm: batch.canConfirm,
    saved: plan.saved,
    onToggle: batch.toggle,
    onOpen: picked.set,
    onConfirm: batch.confirm,
    Preview,
  })
  const Inputs = app.show('入力と確定', TwoRows, { Top: Fields, Bottom: Batch })
  const Right = app.show('入力とボード', TwoRows, { Top: Inputs, Bottom: Outside })
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right })

  return { Screen, diagram: app.diagram }
}
```

`mergeCells` を6回、`compareLimits` と `compareDecided` を2回ずつ使っています。`diagram()` が、この組み立てから出した図です。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["決めた値と下書きの保存"]
  p3["選んだ枝の保存"]
  p4["今日の日付"]
  p5["上位の状態"]
  p6["サマリーの集計"]
  p7["カードの集計"]
  p8["見込みの集計"]
  p9["枝を動かす"]
  p10["枝の行"]
  p11["状態の列"]
  p12["選んだ枝の入力"]
  p13["下書きのまとまり"]
  p14["下書きの印"]
  p15["いまの値と見込み"]
  p16["いまの値どうし"]
  p17["確定した後の値と見込み"]
  p18["確定した後の値どうし"]
  p19["いまの判定"]
  p20["確定した後の判定"]
  p21["確定すると変わる判定"]
  p22["行に出す判定"]
  p23["行に出す印と判定"]
  p24["行に出す項目"]
  p25["カードに出す項目"]
  p26["行の集計項目"]
  p27["カードの集計項目"]
  p28["サマリー"]
  p29["内側のボード"]
  p30["外側のボード"]
  p31["変わる判定の表"]
  p32["決めた値の入力"]
  p33["まとめて確定"]
  p34["入力と確定"]
  p35["入力とボード"]
  p36["画面"]
  p1 -->|items| p5
  p1 -->|items| p6
  p1 -->|items| p7
  p1 -->|items| p8
  p1 -->|items| p9
  p1 -->|save| p9
  p1 -->|items| p10
  p1 -->|items| p11
  p5 -->|statusOf| p11
  p3 -->|taskId| p12
  p2 -->|limits| p12
  p2 -->|drafts| p12
  p2 -->|save| p12
  p10 -->|tasks| p13
  p2 -->|limits| p13
  p2 -->|drafts| p13
  p2 -->|saveDrafts| p13
  p2 -->|commit| p13
  p2 -->|drafts| p14
  p1 -->|items| p15
  p2 -->|limits| p15
  p8 -->|checksOf| p15
  p1 -->|items| p16
  p2 -->|limits| p16
  p1 -->|items| p17
  p13 -->|limits| p17
  p8 -->|checksOf| p17
  p1 -->|items| p18
  p13 -->|limits| p18
  p15 -->|first| p19
  p16 -->|second| p19
  p17 -->|first| p20
  p18 -->|second| p20
  p10 -->|rows| p21
  p19 -->|before| p21
  p20 -->|after| p21
  p15 -->|first| p22
  p16 -->|second| p22
  p14 -->|first| p23
  p22 -->|second| p23
  p23 -->|first| p24
  p6 -->|second| p24
  p19 -->|first| p25
  p7 -->|second| p25
  p24 -->|cellsOf| p26
  p25 -->|cellsOf| p27
  p10 -->|rows| p28
  p3 -->|pickedId| p28
  p3 -->|onPick| p28
  p26 -->|Details| p28
  p11 -->|columnsOf| p29
  p9 -->|onMove| p29
  p27 -->|Details| p29
  p11 -->|columnsOf| p30
  p9 -->|onMove| p30
  p27 -->|Details| p30
  p3 -->|rootId| p30
  p29 -->|Inside| p30
  p21 -->|changes| p31
  p12 -->|inputs| p32
  p12 -->|hasDraft| p32
  p12 -->|onEdit| p32
  p12 -->|onCancel| p32
  p13 -->|entries| p33
  p13 -->|canConfirm| p33
  p2 -->|saved| p33
  p13 -->|onToggle| p33
  p3 -->|onOpen| p33
  p13 -->|onConfirm| p33
  p31 -->|Preview| p33
  p32 -->|Top| p34
  p33 -->|Bottom| p34
  p34 -->|Top| p35
  p30 -->|Bottom| p35
  p28 -->|Left| p36
  p35 -->|Right| p36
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

検証したのは、複数の枝の下書きを、039 の判定のパーツを直さずに、まとめて確かめて1回で確定できるかです。結果は、**できました**。`compare-limits`・`cell-changes`・`merge-cells`・`roll-up` は、1文字も直していません。

`node scripts/try-approach.mjs approaches/042-batch-confirm /tmp/try` で、このファイルのコードを取り出し、型の確認・下の13のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### まとまりの作り方の比較

40件の不規則な木を1,000通り作り、枝Aの人日を減らして枝Bに同じだけ回す下書きを入れました。677通りには、これと関係のない枝の下書きも1〜2件混ぜています。そのうち445通りでは、関係のない下書きに読み取れないものがあります。別に209通りで、増やす側のBを読み取れない文字にしました。確定の操作を1回ずつ行った結果です（1つの枝ずつの形だけは、AとBで2回）。

| | 1つの枝ずつ（039） | 下書きの全部 | 読み取れない下書きを飛ばす | 042 選んだ枝だけ |
| --- | --- | --- | --- | --- |
| AとBの片方だけが変わった状態ができる | 1,000通り（うち209通りは、そのまま残る） | 0 | 209通り | 0 |
| 片方だけの間、前にも後にもない食い違いが出る | 増やす側から確定すると39通り、減らす側からなら0 | 0 | 32通り | 0 |
| 関係のない下書きまで確定する | 0 | 178通り | 408通り | 0 |
| AとBは正しいのに、確定できない | 0 | 360通り | 0 | 0 |

- **「選んだ枝だけ」の結果は、利用者が、関係のない下書きを正しく外したときのもの。** 新しい下書きははじめから対象に入るので、外し忘れれば「下書きの全部」と同じになる。
- **読み取れない下書きを自動で飛ばす形は使わなかった。** 増やす側が打ち間違いだと、減らす側だけが確定する。この案では全体を止め、直すか外すかを利用者が選ぶ。

### 保存に失敗したとき

2〜4つの枝を確定する途中で、`setItem` の1回目、2回目…を順に失敗させました。

| 確定する枝が4つのとき | 1つの枝ずつ保存 | まとめて、2つのキーに保存 | 042 1つのキーに保存 |
| --- | --- | --- | --- |
| 1回の確定での書き込み | 8回 | 2回 | 1回 |
| 一部の枝だけが保存された | 8通り中6 | 2通り中0 | 1通り中0 |
| 決めた値は保存されたのに、その下書きが残った | 8通り中4 | 2通り中1 | 1通り中0 |
| 画面の state と保存データが違った | 8通り中8 | 2通り中2 | 1通り中0 |

左の2つは、039 と同じ `saved-value`（store を変えてから保存する）を使った形です。Chromium でも、localStorage を実際にいっぱいにして文字を打ち、打った文字が画面に残ること、保存データが変わらないこと、「保存できなかった」と出ることを確かめました。確定が失敗する場合は、下のテストで確かめています。

### 画面

Chromium（1,280×800、ヘッドレス）で動かした結果です。

- **1つずつでは出る食い違いが、まとめると消えることが、確定する前に分かる。** 例のデータで「古いデータの移行」の人日を 10 から 14 にすると、いちばん上に「下に決めた合計が 26（1人日多い）」と出る。続けて「入力の確認」を 12 から 11 にすると、この行が消え、代わりに「入力の確認」が見込みを1人日超えることが出た。
- **先に出した食い違いは、別の計算と合う。** 入力・選択の切り替え・確定・枝を選ぶ・カードを動かす・読み込み直すを、不規則に300回行った（確定できたのは11回、読み取れない下書きで止まったのは14回）。決めた値・下書き・サマリーの食い違い・「確定すると変わる判定」の食い違いの行を、画面のコードを使わない計算と延べ5,215か所で比べ、違いは0だった。
- **上位のタスクは、これまでどおり動かせる。** 確定した後に「受注システムの入れ替え」を選び、2つの階層を見ながら「受注の受付」を「終わった」へ動かした。
- **キーボードだけで確定できる。** 期限の欄から Tab を7回押して確定ボタンに移り、Space で確定した。フォーカスはボタンに残った。

### 1文字の入力にかかる時間

例のデータを繰り返して増やした木で、入力からレイアウトまでの中央値を2度ずつ測りました（40回の入力）。

| | 039 | 042 この案 |
| --- | --- | --- |
| 1,102件（決めた値300件） | 2.9・2.2ミリ秒 | 4.2・4.2ミリ秒 |
| 11,002件（決めた値3,000件） | 12.1・16.2ミリ秒 | 37.1・39.0ミリ秒 |

`compare-decided` が増えたことと、1文字ごとに決めた値の全件も一緒に保存することが理由と見ていますが、内訳は測っていません。

作りながら分かったこと：

- **「対象から外した」印は、下書きの中に持つほうがよい。** ID の一覧として別に持つと、下書きを捨てたり確定したりするたびに消す必要がある。消し忘れると、次に作った下書きが、知らないうちに対象から外れる。
- **保存の失敗は、操作によって扱いを変える。** 全部を「保存できなければ変えない」にすると、容量がいっぱいのときに文字を打てなくなる。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { assemble, type Limit, type Plan, type Task } from './assemble'
import { example, exampleLimits } from './example'
import { together } from './library/metric'
import { state } from './library/value'
import { limitChecks } from './limit-checks'
import { limitFields } from './limit-fields'
import { limitRules } from './limit-rules'
import { cellChanges } from './parts/cell-changes'
import { compareDecided } from './parts/compare-decided'
import { compareLimits } from './parts/compare-limits'
import { draftBatch } from './parts/draft-batch'
import { mergeCells } from './parts/merge-cells'
import { rollUp } from './parts/roll-up'
import { savedRecord } from './parts/saved-record'

afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  const disk = {
    full: false,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (disk.full) throw new DOMException('', 'QuotaExceededError')
      kept.set(k, v)
    },
  }
  return disk
}
const TODAY = '2026-12-24'
const start = (storage = memory()) => {
  const { Screen } = assemble(example, exampleLimits, storage, () => new Date(2026, 11, 24, 9))
  render(<Screen />)
  const plan = (): Plan => JSON.parse(storage.getItem('plan') ?? 'null') ?? { limits: exampleLimits, drafts: {} }
  return { storage, plan, days: () => Object.fromEntries(plan().limits.map((l) => [l.taskId, l.days])) }
}
const row = (name: string) => within(screen.getByRole('navigation')).getByRole('button', { name: new RegExp(`^${name}`) })
const pick = (name: string) => fireEvent.click(row(name))
const input = (label: string) => screen.getByRole<HTMLInputElement>('textbox', { name: new RegExp(`^${label}`) })
const type = (label: string, text: string) => fireEvent.change(input(label), { target: { value: text } })
const edit = (name: string, label: string, text: string) => {
  pick(name)
  type(label, text)
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name })
const confirm = () => click(/件を確定する$/)
const changes = () => screen.queryAllByRole('row').slice(1).map((r) => [...r.children].map((c) => c.textContent))

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files).length).toBeGreaterThan(0)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|metric))$/.test(x))).toEqual([])
})

test('2つの枝の下書きを合わせた影響が先に出て、1回で確定できる', () => {
  const { days, plan } = start()
  edit('古いデータの移行', '人日', '14')
  expect(changes()).toEqual([
    ['受注システムの入れ替え・人日の配分', 'なし', '下に決めた合計が 26（1人日多い）'],
    ['古いデータの移行・人日', '10 まで・見込み 8＋見積もりなし1件（判定できない）', '14 まで・見込み 8＋見積もりなし1件（判定できない）'],
  ])
  edit('入力の確認', '人日', '11')
  expect(changes().map((c) => c[0])).toEqual(['入力の確認・人日', '古いデータの移行・人日'])
  expect(days()).toEqual({ t1: 25, t4: 12, t8: 10 })
  confirm()
  expect(days()).toEqual({ t1: 25, t4: 11, t8: 14 })
  expect(plan().drafts).toEqual({})
  expect(changes()).toEqual([])
  expect(row('受注システムの入れ替え').textContent).not.toContain('配分')
})

test('選択から外した下書きは、影響にも確定にも入らず、読み込み直しても外れたまま残る', () => {
  const { storage } = start()
  edit('古いデータの移行', '人日', '14')
  edit('入力の確認', '人日', '11')
  fireEvent.click(box('古いデータの移行'))
  expect(changes().map((c) => c[0])).toEqual(['入力の確認・人日'])
  cleanup()
  const { days, plan } = start(storage)
  expect([box('古いデータの移行').checked, box('入力の確認').checked]).toEqual([false, true])
  confirm()
  expect(days()).toEqual({ t1: 25, t4: 11, t8: 10 })
  expect(plan().drafts).toEqual({ t8: { texts: { days: '14' }, held: true } })
  // 外したまま文字を直しても、外れたまま
  edit('古いデータの移行', '人日', '13')
  expect(box('古いデータの移行').checked).toBe(false)
  fireEvent.click(box('古いデータの移行'))
  confirm()
  expect(days()).toEqual({ t1: 25, t4: 11, t8: 13 })
})

test('読み取れない下書きが混ざると、残りも確定せず、外すと残りだけを確定できる', () => {
  const { days, plan } = start()
  edit('入力の確認', '人日', '11')
  edit('古いデータの移行', '人日', '1o')
  expect(screen.getByText(/^読み取れない下書きがある/).textContent).toContain('（古いデータの移行）')
  expect(changes()).toEqual([])
  confirm()
  expect(days()).toEqual({ t1: 25, t4: 12, t8: 10 })
  fireEvent.click(box('古いデータの移行'))
  expect(changes()).toHaveLength(1)
  confirm()
  expect(days()).toEqual({ t1: 25, t4: 11, t8: 10 })
  expect(plan().drafts.t8!.texts).toEqual({ days: '1o' })
})

test('下書きがないか、全部を外したら、確定しても何も変わらない', () => {
  const { storage, days } = start()
  confirm()
  expect(storage.getItem('plan')).toBeNull()
  edit('入力の確認', '人日', '11')
  fireEvent.click(box('入力の確認'))
  expect(screen.getByRole('button', { name: '選んだ0件を確定する' }).getAttribute('aria-disabled')).toBe('true')
  confirm()
  expect(days().t4).toBe(12)
})

test('下書きの一覧から入力欄を開き、その枝の下書きだけを捨てられる', () => {
  const { plan } = start()
  edit('入力の確認', '期限', '')
  type('人日', '13')
  edit('古いデータの移行', '人日', '14')
  expect(screen.getByText('期限 2026-12-28 → なし')).toBeTruthy()
  click('入力の確認の入力欄を開く')
  expect([input('期限').value, input('人日').value]).toEqual(['', '13'])
  click('この枝の下書きを捨てる')
  expect(input('期限').value).toBe('2026-12-28')
  expect(Object.keys(plan().drafts)).toEqual(['t8'])
  // 元の文字に戻しても、下書きはなくなる
  edit('古いデータの移行', '人日', '10')
  expect(plan().drafts).toEqual({})
})

test('保存できないと、決めた値も下書きも変わらず、保存できるようになったら同じ下書きで確定できる', () => {
  const { storage, days, plan } = start()
  edit('古いデータの移行', '人日', '14')
  edit('入力の確認', '人日', '11')
  const kept = storage.getItem('plan')
  storage.full = true
  confirm()
  expect(storage.getItem('plan')).toBe(kept)
  expect(screen.getByRole('alert').textContent).toContain('保存できなかった')
  expect(changes()).toHaveLength(2)
  expect(row('入力の確認').textContent).toContain('下書き あり')
  // 打った文字は、保存できなくても画面に残る
  type('人日', '9')
  expect(input('人日').value).toBe('9')
  storage.full = false
  confirm()
  expect(screen.getByRole('alert').textContent).toBe('')
  expect(days()).toEqual({ t1: 25, t4: 9, t8: 14 })
  expect(plan().drafts).toEqual({})
})

test('決めた値と下書きは、購読している側から見ても、同時に変わる', () => {
  const record = savedRecord({ key: 'k', first: { a: 1, b: 1 }, storage: memory() })
  const seen: number[][] = []
  const look = () => void seen.push([record.a.getState(), record.b.getState()])
  record.a.subscribe(look)
  record.b.subscribe(look)
  record.commit({ a: 2, b: 2 })
  record.keep({ b: 3 })
  expect(seen).toEqual([[2, 2], [2, 2], [2, 3]])
})

test('期限の食い違いも、値のない階層を飛ばして見つかる', () => {
  start()
  edit('入力の確認', '期限', '2027-02-10')
  expect(changes()).toContainEqual(['受注システムの入れ替え・期限の順番', 'なし', '下に 2027-02-10 まで（10日遅い）'])
  edit('受注システムの入れ替え', '期限', '2027-02-10')
  expect(changes().filter((c) => c[0]!.includes('順番'))).toEqual([])
  fireEvent.click(box('受注システムの入れ替え'))
  confirm()
  expect(row('受注システムの入れ替え').textContent).toContain('期限の順番 下に 2027-02-10 まで（10日遅い）')
})

test('子がなくなって末端になったタスクに残った値は、食い違いに数えない', () => {
  const items = state([{ id: 'a', parentId: null }, { id: 'b', parentId: 'a' }]).value
  const limits = state<Limit[]>([{ taskId: 'a', due: null, days: 5 }, { taskId: 'b', due: null, days: 9 }]).value
  expect(compareDecided({ items, limits, rules: limitRules }).cellsOf.getState()('a')).toEqual([])
})

test('入力の途中で下の作業を動かすと、下書きは残り、確定した後の判定が変わる', () => {
  start()
  edit('入力の確認', '期限', '2026-12-31')
  expect(changes().at(-1)![2]).toContain('8日超過')
  click('与信の照合を終わったへ')
  expect(changes().at(-1)![2]).toContain('余裕7日')
  expect(box('入力の確認').checked).toBe(true)
})

test('不規則な木でも、先に出した「確定した後」が、確定した後とも、別に計算した食い違いとも合う', () => {
  let seed = 11
  const r = (below: number) => (seed = (seed * 48271) % 2147483647) % below
  const date = () => (r(5) === 0 ? null : `2026-12-${10 + r(20)}`)
  let shown = 0
  let found = 0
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
    const drafts: Plan['drafts'] = {}
    const expected = new Map(uppers.filter(() => r(3) > 0).map((t) => [t.id, limitOf(t.id)]))
    const plan = savedRecord<Plan>({ key: 'plan', first: { limits: [...expected.values()], drafts }, storage: memory() })
    for (const { id } of uppers.filter(() => r(3) === 0)) {
      const next = limitOf(id)
      const held = r(3) === 0
      drafts[id] = { texts: Object.fromEntries(limitFields.map((f) => [f.key, f.read(next)])), held }
      if (!held) expected.set(id, next)
    }
    const items = state(all).value
    const batch = draftBatch<Limit>({
      tasks: items,
      limits: plan.limits,
      empty: (taskId) => ({ taskId, due: null, days: null }),
      fields: limitFields,
      drafts: plan.drafts,
      saveDrafts: plan.keep,
      commit: plan.commit,
    })
    const { resultOf } = rollUp({ items, metric: state(together(limitChecks(TODAY))).value })
    const cells = (limits: typeof plan.limits) =>
      mergeCells({
        first: compareLimits({ items, limits, checksOf: resultOf }).fullCells,
        second: compareDecided<Limit>({ items, limits, rules: limitRules }).cellsOf,
      }).cellsOf
    const before = cells(plan.limits)
    const { changes } = cellChanges({ rows: items, before, after: cells(batch.nextLimits) })
    const texts = () => new Map(all.flatMap((t) => before.getState()(t.id).map((c) => [`${t.id} ${c.label}`, c.text])))

    const promised = texts()
    for (const c of changes.getState()) {
      expect(promised.get(`${c.id} ${c.label}`) ?? null).toBe(c.before)
      if (c.after === null) promised.delete(`${c.id} ${c.label}`)
      else promised.set(`${c.id} ${c.label}`, c.after)
    }
    shown += changes.getState().length
    batch.confirm()
    expect(texts()).toEqual(promised)
    expect(changes.getState()).toEqual([])
    expect(batch.entries.getState().every((e) => !e.included)).toBe(true)
    expect(plan.limits.getState()).toHaveLength(expected.size)
    expect(new Map(plan.limits.getState().map((l) => [l.taskId, l]))).toEqual(expected)

    // 上から順にたどる別の書き方で、食い違いを数え直す
    const nearest = <K extends 'due' | 'days'>(id: string, key: K): NonNullable<Limit[K]>[] =>
      uppers.filter((t) => t.parentId === id).flatMap((t) => {
        const own = expected.get(t.id)?.[key]
        return own === null || own === undefined ? nearest(t.id, key) : [own]
      })
    for (const { id } of uppers) {
      const { due = null, days = null } = expected.get(id) ?? {}
      const labels = [
        ...(due !== null && nearest(id, 'due').some((d) => d > due) ? ['期限の順番'] : []),
        ...(days !== null && nearest(id, 'days').reduce((a, b) => a + b, 0) > days ? ['人日の配分'] : []),
      ]
      found += labels.length
      const shownLabels = before.getState()(id).map((c) => c.label)
      expect(shownLabels.filter((l) => l === '期限の順番' || l === '人日の配分')).toEqual(labels)
    }
  }
  expect(Math.min(shown, found)).toBeGreaterThan(60)
})

test('依存関係の図が、組み立てからできる', () => {
  expect(assemble(example, exampleLimits, memory()).diagram()).toContain('-->|commit|')
})
```

守りを1つずつ外した37通りのうち、36通りでテストが失敗しました。残りの1通りは、読み取れない下書きの、使われない途中の値を変えるだけで、動作は同じでした。

## ほかの方式との違い

| | [010 トランザクション](../010-transactions/README.md) | [028 複数選択](../028-multi-select/README.md) | [039 下書き](../039-draft-and-preview/README.md) | 042 この案 |
| --- | --- | --- | --- | --- |
| 1回で変えるもの | 1つの操作の中の更新 | 選んだカードの状態 | 1つの枝の決めた値 | 別々の時に入力した、複数の枝の決めた値 |
| 正しくない組み合わせ | 更新を断る | （扱わない） | 見つけない | 確定する前に知らせ、止めない |
| 影響を知るとき | 更新した後 | 更新した後 | 確定する前。1つの枝の分 | 確定する前。合わせた分 |
| 保存に失敗したとき | （扱わない） | （扱わない） | 画面だけが先に進む | どちらも変わらない |

## 弱い点とオーナーの指摘

弱い点：

- **外し忘れは防げない。** 前に入力した関係のない下書きも、はじめから対象に入っている。一覧には出るが、気づかなければ一緒に確定する。
- **食い違いがあっても確定できる。** 前からある食い違いを少しずつ直せるように、止めないことにした。止めたいときに、この組み立てのままでは止められない。
- **11,000件を超えると、入力が遅れる。** 1文字に約38ミリ秒かかる。
- **対象から外した下書きを元の文字に戻すと、外した印も消える。** 打ち直しの途中で元の文字を通ると、対象に戻る。
- **039 の保存データを引き継がない。** 決めた値を保存するキーと形を変えた。使っているアプリに入れるには、017 のような変換が要る。
- **ほかのタブで変えた決めた値は受け取らない。** 後から保存したタブが、決めた値と下書きの全部を上書きする。1つのキーにまとめた分、下書きも消える。次の題（A-045）にした。
- **確定した後に、前の値へ戻せない。** 039 からの弱い点。
- **下書きの一覧と表が伸びると、ボードが下にずれる。** 下書きが何十件もあるときの見え方は、試していない。
- **読み上げは試していない。Firefox と Safari でも動かしていない。**

オーナーの指摘：まだありません。
