# 014 例外を出したパーツだけを代わりの表示に置きかえ、残りを動かし続ける

## 狙い

パーツの例外を、共通ライブラリがつなぐときに付ける Error Boundary で受け止め、影響をそのパーツと、その値を使うパーツだけにとどめるアーキテクチャです。

- **構成**：001 と同じ、依存を引数で受け取る非UI のパーツと、Presentational コンポーネント。つなぐ関数 `show` が、UI のパーツを1つずつ Error Boundary で囲む。代わりの表示と、エラーの一覧もパーツ
- **状態の持ち方**：タスクと選んだ枝は 001 と同じ Zustand の store。起きた例外の一覧も store で持つ。派生状態は、計算の結果か例外のどちらかを保持する
- **データフロー**：001 と同じ単方向。派生状態の例外は、値の代わりに下流へ伝わり、それを使う UI の Error Boundary で止まる。コールバックの例外は、UI に戻らず、エラーの一覧に入る
- **依存の向き**：パーツどうしは import しない。パーツは Error Boundary も `try` も知らない。例外を扱うのは共通ライブラリだけ
- **トレードオフ**：1つのパーツの不具合で画面の全部が消えることがなくなり、原因のパーツの名前も出る。一方、多くのパーツが使う派生状態が壊れると、守れるのはエラーの表示だけ。細かく区切るには、UI のパーツも細かく分ける

## 全体の形

```mermaid
flowchart LR
  T[("tasks")] --> C["count-below"] --> R["branch-rows"]
  T --> R
  C --> S["status-columns"]
  R -->|"値 か 例外"| B1
  S -->|"値 か 例外"| B2
  subgraph B1["Error Boundary"]
    BL["BranchList"]
  end
  subgraph B2["Error Boundary"]
    subgraph BO["Board"]
      subgraph B3["Error Boundary（カードごと）"]
        CA["Card"]
      end
    end
  end
  CA -->|onMove| M["move-branch"] --> T
  B1 & B2 & B3 -->|描画中の例外| E[("faults")]
  M -.->|コールバックの例外| E
  E --> L["FaultList"]
```

例外は、起きる場所によって受け止め方が違います。

| 起きる場所 | 受け止めるところ | 画面 |
| --- | --- | --- |
| UI のパーツの描画中 | `show` が付けた Error Boundary | そのパーツだけが `Broken` に置きかわる |
| 派生状態を計算する純粋関数 | 例外を値と同じように保持し、使う UI の Error Boundary で投げる | その値を使うパーツだけが `Broken` に置きかわる |
| `show` に渡したコールバック（`onMove` など）と、その先のアクション・保存 | `show` がコールバックを包む `try` | 変わらない。エラーの一覧に出る |
| パーツの中のイベントハンドラー、非同期の処理 | `window` の `error` と `unhandledrejection` | 変わらない。エラーの一覧に出るが、どのパーツかは分からない |

決まりは4つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. 派生状態の計算に失敗したら、前の値を代わりに出さない。古い件数を正しい件数と間違えるため。
3. 例外には、最初に投げたパーツの名前を結び付ける。画面には、影響を受けたパーツと、原因のパーツの両方を出す。
4. `on` に大文字が続く名前の Props を、コールバックとみなす（`onMove`、`onPick`）。それ以外の関数は描画中に呼ばれるので、例外を Error Boundary に届ける。

## 共通ライブラリ

2ファイル、合わせて219行です。

**`library/value.ts`** 001 の `value.ts` を、計算の例外を保持するように変えたもの

```ts
import { createStore } from 'zustand/vanilla'

/** 読み取り専用の store。元の計算が失敗していれば、getState がその例外を投げる。 */
export type Value<T> = { getState: () => T; subscribe: (tell: () => void) => () => void }

/** 値と、それを書き換える関数を作る。購読する側の1つが例外を出しても、残りには知らせる。 */
export const state = <T>(first: T) => {
  const store = createStore<T>(() => first)
  const failed: unknown[] = []
  const value = {
    getState: store.getState,
    subscribe: (tell: (now: T) => void) =>
      store.subscribe((now) => {
        try {
          tell(now)
        } catch (error) {
          failed.push(error)
        }
      }),
  }
  const set = (next: T) => {
    store.setState(next, true)
    // 全部に知らせ終えてから、最初の例外を呼び出し元に返す
    const thrown = failed.splice(0)
    if (thrown.length > 0) throw thrown[0]
  }
  return { value, set }
}

export type Result<T> = { value: T } | { error: unknown }

const attempt = <T>(run: () => T): Result<T> => {
  try {
    return { value: run() }
  } catch (error) {
    return { error }
  }
}
const same = (a: Result<unknown>, b: Result<unknown>) =>
  'error' in a ? 'error' in b && Object.is(a.error, b.error) : 'value' in b && Object.is(a.value, b.value)

/** ほかの値から計算する。計算が失敗しても例外を投げず、失敗したことを値として返す。 */
export const settle = <From extends unknown[], T>(
  sources: { [I in keyof From]: Value<From[I]> },
  make: (...now: From) => T,
): Value<Result<T>> => {
  let last: { from: Result<unknown>[]; made: Result<T> } | undefined
  const getState = () => {
    const from = sources.map((s) => attempt<unknown>(s.getState))
    if (last?.from.every((v, i) => same(v, from[i]!))) return last.made
    const broken = from.find((v) => 'error' in v)
    const made = broken ?? attempt(() => make(...(from.map((v) => 'value' in v && v.value) as From)))
    last = { from, made: last && same(made, last.made) ? last.made : made }
    return last.made
  }
  return {
    getState,
    subscribe: (tell) => {
      let before = getState()
      const stops = sources.map((s) =>
        s.subscribe(() => {
          const now = getState()
          if (now === before) return
          before = now
          tell()
        }),
      )
      return () => stops.forEach((stop) => stop())
    },
  }
}

/** 派生状態。元の値が変わったときだけ再計算する。失敗していれば、読んだときに例外を投げる。 */
export const derive = <From extends unknown[], T>(
  sources: { [I in keyof From]: Value<From[I]> },
  make: (...now: From) => T,
): Value<T> => {
  const result = settle(sources, make)
  const getState = () => {
    const now = result.getState()
    if ('error' in now) throw now.error
    return now.value
  }
  return { getState, subscribe: result.subscribe }
}
```

- **例外も、値と同じようにキャッシュする。** 同じ入力なら計算し直さず、同じ例外を投げる。入力が変われば計算し直すので、原因のデータが直れば自動で元に戻る。
- **購読の通知の途中では、例外を投げない。** Zustand は、購読する側の1つが例外を投げると、残りに知らせない。001 で、保存に失敗すると画面が古いままになったのは、このため。

**`library/app.ts`** つなぐときに Error Boundary を付け、例外を記録する

```ts
import { Component, createElement, useSyncExternalStore, type ComponentType } from 'react'
import { derive, settle, state, type Result, type Value } from './value'

/** 起きた例外。source が例外を出したパーツ、part がその影響を受けたパーツ。 */
export type Fault = { id: string; part: string; source: string; message: string }
/** 例外を出したパーツの代わりに描画するコンポーネントの Props。 */
export type FallbackProps = { part: string; source: string; onRetry: () => void }

/** Props に渡せるのは、値そのものか、その型の Value。 */
type Wires<Props> = { [K in keyof Props]?: Props[K] | Value<Props[K]> }
/** コンポーネントにない Props を渡したら、型エラーにする。 */
type OnlyKnown<Props, W> = { [K in Exclude<keyof W, keyof Props>]: never }
type AnyFunction = (...args: unknown[]) => unknown

const isValue = (x: unknown): x is Value<unknown> =>
  typeof x === 'object' && x !== null && 'getState' in x && 'subscribe' in x
const isFunction = (x: unknown): x is AnyFunction => typeof x === 'function'

export const createApp = ({ Fallback }: { Fallback: ComponentType<FallbackProps> }) => {
  const faults = state<Fault[]>([])
  const sources = new WeakMap<Error, string>()

  /** 最初に例外を出したパーツの名前を、例外に結び付ける。 */
  const blame = (name: string, thrown: unknown) => {
    const error = thrown instanceof Error ? thrown : new Error(String(thrown))
    if (!sources.has(error)) sources.set(error, name)
    return error
  }
  const named =
    (name: string, run: AnyFunction): AnyFunction =>
    (...args) => {
      try {
        return run(...args)
      } catch (thrown) {
        throw blame(name, thrown)
      }
    }

  /** 例外を記録する。同じものは1件にまとめる。 */
  const report = (part: string, thrown: unknown) => {
    const error = blame(part, thrown)
    const source = sources.get(error)!
    const id = [part, source, error.message].join(' / ')
    const all = faults.value.getState()
    if (!all.some((f) => f.id === id)) faults.set([...all, { id, part, source, message: error.message }])
  }
  const guarded =
    (part: string, run: AnyFunction): AnyFunction =>
    (...args) => {
      try {
        run(...args)
      } catch (thrown) {
        console.error(thrown)
        report(part, thrown)
      }
    }

  type BoundaryProps = { part: string; View: ComponentType<object>; open: object; now: Result<object> }

  const Body = ({ View, open, now }: BoundaryProps) => {
    if ('error' in now) throw now.error
    return createElement(View, { ...open, ...now.value })
  }

  type BoundaryState = { failed?: { thrown: unknown } | undefined }

  /** React の Error Boundary は、クラスコンポーネントでしか書けない。 */
  class Boundary extends Component<BoundaryProps, BoundaryState> {
    static getDerivedStateFromError = (thrown: unknown): BoundaryState => ({ failed: { thrown } })
    state: BoundaryState = {}
    retry = () => this.setState({ failed: undefined })
    componentDidCatch = (thrown: unknown) => {
      const { part } = this.props
      const source = sources.get(blame(part, thrown))
      // 一覧を出すパーツが毎回違う例外を出しても、記録と描画を繰り返さない
      if (!faults.value.getState().some((f) => f.part === part && f.source === source)) report(part, thrown)
    }
    // 渡された値が変わったら、もう一度描画してみる
    componentDidUpdate = (before: BoundaryProps, { failed }: BoundaryState) => {
      const changed = before.open !== this.props.open || before.now !== this.props.now
      if (failed && this.state.failed && changed) this.retry()
    }
    render = () => {
      const { failed } = this.state
      const { part } = this.props
      if (!failed) return createElement(Body, this.props)
      return createElement(Fallback, { part, source: sources.get(blame(part, failed.thrown))!, onRetry: this.retry })
    }
  }

  return {
    faults: faults.value as Value<Fault[]>,
    dismiss: (id: string) => faults.set(faults.value.getState().filter((f) => f.id !== id)),
    report,

    /** 非UI のパーツを呼び出す。戻り値の関数と Value が例外を投げたら、このパーツの名前を結び付ける。 */
    use: <Needs extends object, Gives extends object>(
      name: string,
      part: (needs: Needs) => Gives,
      needs: NoInfer<Needs>,
    ): Gives => {
      const wrap = (given: unknown): unknown => {
        if (isFunction(given)) return named(name, given)
        if (!isValue(given)) return given
        const value = derive([given], (now) => (isFunction(now) ? named(name, now) : now))
        return { getState: named(name, value.getState), subscribe: given.subscribe }
      }
      return Object.fromEntries(Object.entries(part(needs)).map(([key, given]) => [key, wrap(given)])) as Gives
    },

    /** UI のパーツを、Error Boundary で囲んでつなぐ。渡さなかった Props は、使う側が渡す。 */
    show: <Props extends object, W extends Wires<Props>>(
      name: string,
      View: ComponentType<Props>,
      needs: W & OnlyKnown<Props, W>,
    ): ComponentType<Omit<Props, keyof W>> => {
      const ports = Object.keys(needs)
      const wired = settle(
        Object.entries(needs).map(([port, given]) => {
          if (isValue(given)) return given
          const fixed = /^on[A-Z]/.test(port) && isFunction(given) ? guarded(name, given) : given
          return { getState: () => fixed, subscribe: () => () => {} }
        }),
        (...now) => Object.fromEntries(ports.map((port, i) => [port, now[i]])),
      )
      const Connected = (open: Omit<Props, keyof W>) => {
        const now = useSyncExternalStore(wired.subscribe, wired.getState)
        return createElement(Boundary, { part: name, View: View as unknown as ComponentType<object>, open, now })
      }
      Connected.displayName = name
      return Connected
    },
  }
}
```

- **値を読むところも、Error Boundary の内側に置く。** 派生状態の例外は、`Connected` では投げずに結果のまま受け取り、内側の `Body` で投げる。`Connected` で投げると、もう1つ外の Error Boundary まで飛ぶ。
- **渡された値が変わったら、もう一度描画してみる。** まだ直っていなければ、また `Broken` になる。
- **つなぐ関数の使い方は 001 と同じ。** `use` と `show` の引数は変えていない。001 の `diagram`（依存関係の図）は、この案では使わないので外した。

## パーツ群

11個です。**7個は 001 のコードを1文字も直していません。** `Board` と `Card` は、001 の `Board` を2つに分けたものです。

| パーツ | 種類 | 引数（UI は Props） | 戻り値 |
| --- | --- | --- | --- |
| `saved-value` | 状態（001 と同じ） | `key` `first` `storage` | `value` `set` |
| `move-branch` | アクション（001 と同じ） | `items` `save` | `move` |
| `count-below` | 派生状態（001 と同じ） | `items` | `counts` |
| `branch-rows` | 派生状態（001 と同じ） | `items` `counts` | `rows` |
| `status-columns` | 派生状態（001 と同じ） | `items` `counts` | `columnsOf` |
| `BranchList` | UI（001 と同じ） | `rows` `pickedId` `onPick` | |
| `TwoPanes` | レイアウト（001 と同じ） | `Left` `Right` | |
| `Board` | UI（001 から分けた） | `rootId` `columnsOf` `Card` | |
| `Card` | UI（001 から分けた） | `card` `moves` `onMove` `Inside` | |
| `Broken` | UI（代わりの表示） | `part` `source` `onRetry` | |
| `FaultList` | UI（エラーの一覧） | `faults` `onDismiss` | |

### 分けたパーツ

**`parts/Board.tsx`**

```tsx
import type { ComponentType } from 'react'

type Item = { id: string }
type Column<Id extends string, C extends Item> = { id: Id; label: string; cards: C[] }
type Props<Id extends string, C extends Item> = {
  rootId: string
  columnsOf: (rootId: string) => Column<Id, C>[]
  /** カード1枚。moves は、動かせる先の列。 */
  Card: ComponentType<{ card: C; moves: { id: Id; label: string }[] }>
}

export const Board = <Id extends string, C extends Item>({ rootId, columnsOf, Card }: Props<Id, C>) => {
  const columns = columnsOf(rootId)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8 }}>
      {columns.map((column) => (
        <section key={column.id} aria-label={column.label} style={{ background: '#eef1f5', padding: 8 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>
            {column.label} {column.cards.length}
          </h3>
          {column.cards.map((card) => (
            <Card key={card.id} card={card} moves={columns.filter((to) => to.id !== column.id)} />
          ))}
        </section>
      ))}
    </div>
  )
}
```

**`parts/Card.tsx`**

```tsx
import type { ComponentType } from 'react'

type Props<Id extends string> = {
  card: { id: string; title: string; note: string; upper: boolean }
  moves: { id: Id; label: string }[]
  onMove: (cardId: string, to: Id) => void
  /** 上位のカードの中に出すもの。渡さなければ何も出ない。 */
  Inside?: ComponentType<{ rootId: string }>
}

export const Card = <Id extends string>({ card, moves, onMove, Inside }: Props<Id>) => {
  return (
    <article aria-label={card.title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
      {card.title} {card.note}
      <div>
        {moves.map((to) => (
          <button key={to.id} aria-label={`${card.title}を${to.label}へ`} onClick={() => onMove(card.id, to.id)}>
            {to.label}へ
          </button>
        ))}
      </div>
      {card.upper && Inside && <Inside rootId={card.id} />}
    </article>
  )
}
```

### 足したパーツ

**`parts/Broken.tsx`**

```tsx
type Props = { part: string; source: string; onRetry: () => void }

/** 例外を出したパーツの代わりに出す表示。 */
export const Broken = ({ part, source, onRetry }: Props) => {
  return (
    <div role="group" aria-label={`${part}のエラー`} style={{ border: '1px dashed #a11', margin: '6px 0', padding: 6 }}>
      「{part}」を表示できない{source !== part && `（原因：${source}）`} <button onClick={onRetry}>やり直す</button>
    </div>
  )
}
```

**`parts/FaultList.tsx`**

```tsx
type Props = {
  faults: { id: string; part: string; source: string; message: string }[]
  onDismiss: (id: string) => void
}

export const FaultList = ({ faults, onDismiss }: Props) => {
  return (
    <ul role="alert" style={{ margin: 0, paddingLeft: 20, color: '#a11' }}>
      {faults.map(({ id, part, source, message }) => (
        <li key={id}>
          「{source}」でエラー：{message}
          {part !== source && `（影響：${part}）`} <button onClick={() => onDismiss(id)}>閉じる</button>
        </li>
      ))}
    </ul>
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

Error Boundary のことは、`createApp` に代わりの表示を渡す1行にしか出てきません。

**`assemble.tsx`**

```tsx
import { createApp } from './library/app'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { Broken } from './parts/Broken'
import { Card } from './parts/Card'
import { countBelow } from './parts/count-below'
import { FaultList } from './parts/FaultList'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

/** 例外を出すパーツに差し替えて、動きを確かめられるようにする。 */
const normal = { BranchList, branchRows, Card: Card<Status>, countBelow, FaultList, moveBranch: moveBranch<Task> }
export type Parts = typeof normal

export const assemble = (
  first: Task[],
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  replaced: Partial<Parts> = {},
) => {
  const parts = { ...normal, ...replaced }
  const app = createApp({ Fallback: Broken })

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })

  // 計算と操作
  const { move } = app.use('枝を動かす', parts.moveBranch, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', parts.countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', parts.branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // UI。show を呼ぶたびに、Error Boundary が1つ付く
  const Summary = app.show('サマリー', parts.BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const InsideCard = app.show('内側のカード', parts.Card, { onMove: move })
  const Inside = app.show('内側のボード', Board<Status, CardData>, { columnsOf, Card: InsideCard })
  const OutsideCard = app.show('外側のカード', parts.Card, { onMove: move, Inside })
  const Outside = app.show('外側のボード', Board<Status, CardData>, { columnsOf, rootId: picked.value, Card: OutsideCard })
  const Panes = app.show('画面', TwoPanes, { Left: Summary, Right: Outside })
  const Faults = app.show('エラーの一覧', parts.FaultList, { faults: app.faults, onDismiss: app.dismiss })

  const Screen = () => (
    <>
      <Faults />
      <Panes />
    </>
  )
  return { Screen, report: app.report }
}
type CardData = Parameters<Parts['Card']>[0]['card']
```

ここから下は、動かすための残りのファイルです。

**`main.tsx`** `?broken` を付けて開くと、例外を出すパーツに差し替わる

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { brokenParts } from './broken-parts'
import { example } from './example'

const { Screen, report } = assemble(example, localStorage, location.search === '?broken' ? brokenParts : {})

// イベントハンドラーの中と非同期の例外は、Error Boundary に届かない。どのパーツかは分からない
window.addEventListener('error', (e) => report('不明なパーツ', e.error))
window.addEventListener('unhandledrejection', (e) => report('不明なパーツ', e.reason))

createRoot(document.getElementById('root')!).render(<Screen />)
```

**`broken-parts.tsx`** 決まったデータのときだけ例外を出すパーツ。本番では使わない

```tsx
import type { Parts } from './assemble'
import { branchRows } from './parts/branch-rows'
import { Card } from './parts/Card'
import { moveBranch } from './parts/move-branch'
import { derive } from './library/value'

/** 決まったデータのときだけ例外を出すパーツ。本物のパーツを包んで作る。 */
export const brokenParts: Partial<Parts> = {
  // 描画中の例外：「与信の照合」が進行中のとき
  Card: (props) => {
    const canStart = props.moves.some((to) => to.id === 'doing')
    if (props.card.title === '与信の照合' && !canStart) throw new Error('担当者が読めない')
    return <Card {...props} />
  },
  // 派生状態の例外：「受注の移行」が終わったとき
  branchRows: ({ items, counts }) => {
    const checked = derive([items], (all) => {
      const task = all.find((t) => t.title === '受注の移行') as { status?: string } | undefined
      if (task?.status === 'done') throw new Error('終わった日がない')
      return all
    })
    return branchRows({ items: checked, counts })
  },
  // コールバックの例外：「利用者への案内」を動かしたとき
  moveBranch: ({ items, save }) => {
    const { move } = moveBranch({ items, save })
    return {
      move: (id, to) => {
        if (items.getState().find((t) => t.id === id)?.title === '利用者への案内') throw new Error('動かす権限を読めない')
        move(id, to)
      },
    }
  },
}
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

検証したのは、パーツを直さずに、つなぐところだけで、例外の影響をそのパーツにとどめられるかです。結果は、**できました。ただし、多くのパーツが使う派生状態の例外では、サマリーもボードも表示できなくなります**。

`node scripts/try-approach.mjs approaches/014-error-isolation /tmp/try` で、このファイルのコードを取り出し、型の確認・下の14のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **001 では、カード1枚の例外で画面の全部が消えた。** 001 の `Board` に、「与信の照合」が進行中のときだけ例外を出す行を足して動かすと、`#root` の中が空になった。
- **共通ライブラリを差し替えるだけで、`Board` ごとに区切れた。** 同じ 001 で、`library/` をこの案のものに替え、`Broken` を足した。直したのは `assemble.ts` の +3 −2 だけで、サマリーは残った。カードごとに区切るには、`Board` から `Card` を分ける必要があった。
- **カード1枚の例外では、そのカードだけが置きかわる。** ほかのカードとサマリーの DOM は作り直されず、そのまま操作できた。
- **上位のタスクを動かして直せた。** 壊れたカードは操作できないが、その上位のカードを「終わった」へ動かすと、データが変わって元に戻った。
- **派生状態の例外は、使うパーツだけに及ぶ。** `branch-rows` の例外ではサマリーだけが置きかわり、原因として「枝の行」と出た。ボードは動かせて、データを戻すとサマリーも戻った。
- **コールバックと保存の例外では、画面が消えない。** `localStorage` の容量不足では、動かした結果が画面に出たまま、「タスクの保存」のエラーが出た。次に保存できたとき、その前の移動も一緒に保存された。
- **例外を出し続けても、描画は繰り返されない。** エラーの一覧を出すパーツが、描画のたびに違う例外を出すようにしても、10回未満で止まった。
- **不規則に動かしても、残りの画面は正しい。** カードの3割が、進行中のときだけ壊れるようにして、50通り・合わせて951回動かした。壊れたカードのほかは、例外が出ないときと同じ内容だった。
- **パーツは独立している。** 11個のパーツの import は、`react` と `library/value` だけだった。
- **Chromium でも動いた。** 描画・派生状態・コールバック・イベントハンドラー・非同期・本物の容量不足の6つと、壊れたままのリロードを確かめた。

### どの大きさで区切るか

作った2つの例を Chromium で動かしました。どちらも1,102件で、Aは一度に見えるカードが63枚（サマリー271行）、Bは1,101枚（サマリー30行）です。「動かす」は、内側のカードを動かすクリックからレイアウトまでの40回の中央値です（ミリ秒）。「1枚が壊れたまま」は、内側のカード1枚が例外を出し続ける間に、別のカードを動かした時間です。案の順番を逆にして2回測り、2回の値を並べました。

| 区切り | A 動かす | A 1枚が壊れたまま | B 動かす | B 1枚が壊れたまま | カード1枚の例外で消えるカード（A / B） |
| --- | --- | --- | --- | --- | --- |
| 001（区切りなし） | 3.7 / 3.1 | 動かせない | 7.7 / 7.9 | 動かせない | 全部 |
| 014 から Error Boundary を外す | 3.4 / 3.6 | 動かせない | 12.4 / 12.1 | 動かせない | 全部 |
| ボードごと | 3.8 / 3.7 | 7.0 / 6.8 | 12.7 / 12.1 | 16.8 / 17.9 | 8枚 / 37枚 |
| 列ごと | 3.7 / 3.8 | 8.7 / 8.6 | 13.1 / 13.1 | 18.9 / 17.7 | 2枚 / 14枚 |
| **カードごと（この案）** | 3.5 / 3.9 | 8.1 / 7.9 | 13.4 / 13.9 | 17.6 / 17.6 | 1枚 / 1枚 |

- **カードごとに区切るのがよい。** 消えるのが1枚で済み、1,101枚を並べても、Error Boundary のぶんは1〜2ミリ秒だった。
- 001 との差の多くは、Error Boundary ではなく、`Card` を `Board` から分けて1枚ずつつないだぶん。1,101枚で4ミリ秒ほど延びた。
- 1枚が壊れたままだと、動かすたびに4〜5ミリ秒延びる。壊れたパーツも、値が変わるたびに描画し直してみるため。
- 最初の表示（First Contentful Paint）は、どれもほとんど同じだった（Aは84〜100ミリ秒、Bは160〜188ミリ秒）。

作りながら分かったこと：

- 記録を「影響を受けたパーツと原因のパーツの組」で1件にまとめると、2つ目の別の例外が画面に出なかった。Chromium で動かして気づいた。例外の文も合わせて区別し、描画中の例外だけは組ごとに1件にした。
- 派生状態に入っている関数（`columnsOf`）は、`Board` の描画中に呼ばれるので、そのままでは `Board` が原因に見える。`use` が、`Value` の中の関数にも名前を付けるようにした。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Parts } from './assemble'
import { brokenParts } from './broken-parts'
import { example } from './example'
import { createApp } from './library/app'
import { derive, state } from './library/value'
import { Broken } from './parts/Broken'
import { Card } from './parts/Card'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { statusColumns } from './parts/status-columns'

// 受け止めた例外も、React が console.error に出す
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const open = (replaced: Partial<Parts> = {}, storage: Pick<Storage, 'getItem' | 'setItem'> = memory()) => {
  const app = assemble(example, storage, replaced)
  render(<app.Screen />)
  return app
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const broken = () => screen.queryAllByRole('group').map((g) => g.textContent)
/** 要素のすぐ下の文字だけを読む。 */
const textOf = (el: Element) => [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('').trim()
const notices = () => within(screen.getByRole('alert')).queryAllByRole('listitem').map((li) => li.textContent)

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(11)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('例外が出なければ、001 と同じように動き、リロードしても残る', () => {
  const storage = memory()
  open({}, storage)
  click('古いデータの移行を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  fireEvent.click(branch(/^入力の確認/))
  click('与信の照合を進行中へ')
  cleanup()
  open({}, storage)
  expect(columnOf('与信の照合')).toBe('進行中')
  expect(broken()).toEqual([])
  expect(notices()).toEqual([])
})

test('描画中の例外は、カード1枚で止まる。上位のタスクを動かすと、自動で元に戻る', () => {
  open(brokenParts)
  fireEvent.click(branch(/^受注の受付/))
  const summary = screen.getByRole('navigation')
  const other = screen.getByRole('article', { name: '在庫との照合' })
  click('与信の照合を進行中へ')
  expect(broken()).toEqual(['「内側のカード」を表示できない やり直す'])
  expect(notices()).toEqual(['「内側のカード」でエラー：担当者が読めない 閉じる'])
  // 残りのパーツの DOM は、作り直されていない
  expect(screen.getByRole('navigation')).toBe(summary)
  expect(screen.getByRole('article', { name: '在庫との照合' })).toBe(other)
  click('在庫との照合を終わったへ')
  expect(branch(/^受注の受付/).textContent).toBe('受注の受付 3 / 4')
  expect(broken()).toHaveLength(1)
  click('入力の確認を終わったへ')
  expect(broken()).toEqual([])
  expect(columnOf('与信の照合')).toBe('終わった')
  click('閉じる')
  expect(notices()).toEqual([])
})

test('派生状態の例外は、それを使うパーツだけに及び、原因のパーツの名前が出る', () => {
  open(brokenParts)
  click('受注の移行を終わったへ')
  expect(broken()).toEqual(['「サマリー」を表示できない（原因：枝の行） やり直す'])
  expect(notices()).toEqual(['「枝の行」でエラー：終わった日がない（影響：サマリー） 閉じる'])
  click('受注の移行を進行中へ')
  expect(broken()).toEqual([])
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 0 / 2')
})

test('多くのパーツが使う派生状態が壊れると、サマリーもボードも表示できない。エラーの一覧だけが残る', () => {
  open({
    countBelow: () => ({
      counts: derive([], () => {
        throw new Error('数えられない')
      }),
    }),
  })
  expect(broken()).toEqual([
    '「サマリー」を表示できない（原因：下の件数） やり直す',
    '「外側のボード」を表示できない（原因：下の件数） やり直す',
  ])
  expect(notices()).toHaveLength(2)
})

test('Value が関数のとき、その関数の例外も、作ったパーツが原因になる', () => {
  const app = createApp({ Fallback: Broken })
  const { of } = app.use(
    '計算',
    () => ({ of: state((_: string): string => { throw new Error('ない') }).value }),
    {},
  )
  const View = app.show('表示', ({ of }: { of: (id: string) => string }) => <p>{of('a')}</p>, { of })
  render(<View />)
  expect(broken()).toEqual(['「表示」を表示できない（原因：計算） やり直す'])
})

test('コールバックの例外では、画面もタスクも変わらない', () => {
  open(brokenParts)
  const before = screen.getByRole('navigation').textContent
  click('利用者への案内を終わったへ')
  expect(broken()).toEqual([])
  expect(screen.getByRole('navigation').textContent).toBe(before)
  expect(notices()).toEqual(['「枝を動かす」でエラー：動かす権限を読めない（影響：外側のカード） 閉じる'])
})

test('保存に失敗しても画面は変わり、次に成功したときに全部が保存される', () => {
  const storage = memory()
  const full = { on: true }
  const setItem = (key: string, text: string) => {
    if (full.on) throw new Error('容量不足')
    storage.setItem(key, text)
  }
  open({}, { getItem: storage.getItem, setItem })
  click('取引先の移行を終わったへ')
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 2')
  expect(notices()).toEqual(['「タスクの保存」でエラー：容量不足（影響：内側のカード） 閉じる'])
  full.on = false
  click('利用者への案内を終わったへ')
  cleanup()
  open({}, storage)
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 2')
})

test('イベントハンドラーの中の例外では、画面は消えない。window の error イベントから記録できる', () => {
  const { report } = open({
    BranchList: () => (
      <button
        onClick={() => {
          throw new Error('押せない')
        }}
      >
        壊れたボタン
      </button>
    ),
  })
  const listen = (e: ErrorEvent) => {
    e.preventDefault()
    act(() => report('不明なパーツ', e.error))
  }
  window.addEventListener('error', listen)
  click('壊れたボタン')
  act(() => report('不明なパーツ', new Error('別の例外')))
  window.removeEventListener('error', listen)
  expect(screen.getByRole('article', { name: '取引先の移行' })).toBeTruthy()
  expect(notices()).toEqual(['「不明なパーツ」でエラー：押せない 閉じる', '「不明なパーツ」でエラー：別の例外 閉じる'])
})

test('ボタンで、そのパーツだけをやり直せる。ほかのパーツの state は残る', () => {
  const app = createApp({ Fallback: Broken })
  const bad = { on: true }
  const Flaky = app.show(
    '左',
    () => {
      if (bad.on) throw new Error('いまは読めない')
      return <p>直った</p>
    },
    {},
  )
  const Counter = app.show(
    '右',
    () => {
      const [n, setN] = useState(0)
      return <button onClick={() => setN(n + 1)}>{n}回</button>
    },
    {},
  )
  render(
    <>
      <Flaky />
      <Counter />
    </>,
  )
  click('0回')
  click('やり直す')
  expect(broken()).toHaveLength(1)
  bad.on = false
  click('やり直す')
  expect(broken()).toEqual([])
  expect(screen.getByText('直った')).toBeTruthy()
  expect(screen.getByRole('button', { name: '1回' })).toBeTruthy()
})

test('エラーの一覧を出すパーツが、毎回違う例外を出しても、描画は繰り返されない', () => {
  const drawn = vi.fn()
  open({
    FaultList: () => {
      drawn()
      throw new Error(`${drawn.mock.calls.length}回目`)
    },
  })
  expect(broken()).toEqual(['「エラーの一覧」を表示できない やり直す'])
  expect(drawn.mock.calls.length).toBeLessThan(10)
  click('取引先の移行を終わったへ')
  expect(columnOf('古いデータの移行')).toBe('進行中')
})

test('購読する側の1つが例外を出しても、残りには知らせる', () => {
  const n = state(1)
  const seen = vi.fn()
  n.value.subscribe(() => {
    throw new Error('最初の購読')
  })
  derive([n.value], (x) => x * 2).subscribe(seen)
  expect(() => n.set(2)).toThrow('最初の購読')
  expect(seen).toHaveBeenCalledTimes(1)
})

test('不規則に動かしても、壊れたカードのほかは、例外が出ないときと同じ画面になる', () => {
  // 決まった順に「不規則な」数を出す
  const random = (seed: number) => () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const moves = ['todo', 'doing', 'done'] as const
  let moved = 0
  for (let seed = 1; seed <= 50; seed++) {
    const next = random(seed)
    const items = state(example)
    const { move } = moveBranch({ items: items.value, save: items.set })
    const bad = new Set(example.filter(() => next() < 0.3).map((t) => t.id))
    // 進行中の列にあるときだけ壊れる
    const Flaky: Parts['Card'] = (props) => {
      if (bad.has(props.card.id) && !props.moves.some((to) => to.id === 'doing')) throw new Error('壊れた')
      return <Card {...props} />
    }
    const { report: _, ...app } = assemble(example, memory(), { Card: Flaky })
    const { container } = render(<app.Screen />)
    for (let i = 0; i < 20; i++) {
      const buttons = screen.queryAllByRole('button', { name: /を.+へ$/ })
      // 外側のカードが全部壊れると、動かせるものがなくなる
      if (buttons.length === 0) break
      moved++
      const button = buttons[Math.floor(next() * buttons.length)]!
      const [title, label] = button.ariaLabel!.slice(0, -1).split(/を(?=[^を]+$)/)
      fireEvent.click(button)
      move(example.find((t) => t.title === title)!.id, moves[['これから', '進行中', '終わった'].indexOf(label!)]!)
      // 正しい画面から、壊れるカードを除いたものを作る
      const { counts } = countBelow({ items: items.value })
      const of = statusColumns({ items: items.value, counts }).columnsOf.getState()
      const expected = (rootId: string, depth: number): string[] =>
        of(rootId).flatMap((column) =>
          column.cards.flatMap((card) =>
            column.id === 'doing' && bad.has(card.id)
              ? ['壊れた']
              : [`${`${card.title} ${card.note}`.trim()} ${column.label}`, ...(depth < 2 && card.upper ? expected(card.id, depth + 1) : [])],
          ),
        )
      const shown = [...container.querySelectorAll('article, [role=group]')].map((el) =>
        el.tagName === 'ARTICLE' ? `${textOf(el)} ${el.closest('section')!.ariaLabel}` : '壊れた',
      )
      expect(shown).toEqual(expected('t1', 1))
    }
    cleanup()
  }
  expect(moved).toBeGreaterThan(500)
}, 60_000)

test('つなぎ間違いは、型エラーになる', () => {
  const app = createApp({ Fallback: Broken })
  // @ts-expect-error Fallback が、渡されない Props を必須にしている
  void (() => createApp({ Fallback: ({ code }: { code: number }) => <p>{code}</p> }))
  // @ts-expect-error コンポーネントにない Props
  void (() => app.show('カード', Card<string>, { onMoved: () => {} }))
  const Open = app.show('カード', Card<string>, { onMove: () => {} })
  // @ts-expect-error 残した Props（moves）を渡していない
  void (<Open card={{ id: 'a', title: '', note: '', upper: false }} />)
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [010 トランザクション](../010-transactions/README.md) | [013 楽観的更新](../013-optimistic-updates/README.md) | 014 この案 |
| --- | --- | --- | --- | --- |
| 描画中の例外 | 画面の全部が消える | 扱わない | 扱わない | そのパーツだけが置きかわる |
| 派生状態の例外 | 扱わない | 扱わない | 扱わない | 使うパーツだけが置きかわる |
| 更新の途中の例外 | 扱わない | state を変えずに、例外を投げる | 扱わない | エラーの一覧に出す。state を元に戻す仕組みはない |
| 保存の失敗 | 画面が古いまま残る | state も変わらない | 送り直すか、その更新を取り消す | 画面は変わり、エラーを出す |

001 に足す形なので、`use` / `show` のように1か所でつなぐ方式なら、同じ仕組みを入れられる見込みです。010 と組み合わせれば、途中まで更新して例外を出すアクションからも state を守れる見込みです。

React の公式の文書が紹介している `react-error-boundary` でも、UI を囲むことと、値が変わったときのやり直し（`resetKeys`）はできます。この案が共通ライブラリに書いたのは、パーツごとに自動で囲むことと、派生状態の例外が誰のものかを伝えることが必要だったためです。

## 弱い点とオーナーの指摘

弱い点：

- **多くのパーツが使う派生状態が壊れると、操作できるものが残らない。** `count-below` の例外では、サマリーもボードも置きかわる。原因が保存したデータなら、リロードしても同じになり、画面からは直せない。→ A-017（#267）で、読み込むときに検証する方式を試す。
- **組み立てている途中の例外は守れない。** 保存したデータが JSON として読めないと、最初の描画の前に止まり、何も表示されない。
- **どのタスクのカードが壊れたかが出ない。** 「内側のカード」とは出るが、タスクの名前は出ない。列の件数には、壊れたカードも入ったまま。
- **壊れたカードの中のボードも消える。** 上位のカードが壊れると、その中の作業は、サマリーから枝を選び直さないと動かせない。
- **「やり直す」が効くのは、原因がデータ以外のときだけ。** 派生状態の例外はキャッシュしているので、押しても同じ例外になる。データが変わったときのやり直しは自動で行う。やり直すと、そのパーツの `useState` は最初に戻る。
- **途中まで更新してから例外を出すアクションは、元に戻さない。** 例の `move-branch` は最後に1回だけ保存するので、途中の state は残らない。
- **コールバックかどうかを、`on` で始まる名前で決めている。** 違う名前で渡したコールバックの例外は、`window` の `error` にしか届かず、どのパーツか分からない。非同期の例外も同じ。
- **例外を出さない間違いは見つからない。** 件数の計算が間違っていても、そのまま表示する。
- **エラーの文は、開発者向けのまま出る。** 記録は画面に出すだけで、どこにも送らない。リロードすると消える。
- クラスコンポーネントが1つ残る。React に、関数コンポーネントで Error Boundary を書く方法がないため。

オーナーの指摘：まだない。
