# 024 使うときに、パーツのまとまりを import() で読み込む

## 狙い

最初に出さないビューを、非UI のパーツと UI のパーツをつないだまとまりごと `import()` で後から読み込む、コード分割（code splitting）のアーキテクチャです。

- **構成**：001 の依存性注入のまま、後から使うパーツだけをつなぐ小さい組み立て（`assemble-table.ts`）を別のファイルに分ける。共通ライブラリの `later` が、それを読み込むコンポーネントを作る
- **状態の持ち方**：タスクと選んだ枝は 001 と同じ Zustand の store。読み込みの状態（待ち・失敗・完了）も、`later` が作る store で持つ。派生状態の一部は、読み込んだ後に作られる
- **データフロー**：ビューを開くか、手が空く → `import()` → 後から読み込んだ組み立てに、動いている store とアクションを渡す → 表示。その後は 001 と同じ単方向
- **依存の向き**：パーツどうしは import しない。パーツは、自分が後から読み込まれることを知らない。最初のファイルは、後から読み込む側を `import()` でだけ参照する
- **トレードオフ**：重いパーツを足しても、最初の画面が遅くならない。一方、公開し直すと古いファイルが消えるので、読み込みの失敗を扱う必要がある。小さいパーツでは、読み込む量がかえって増える

## 全体の形

```mermaid
flowchart LR
  subgraph F1["最初に読み込むファイル"]
    S[("store<br/>タスク・選んだ枝")] --> B["サマリーとボード"]
    L["later<br/>待ち・失敗・完了"]
    L -->|"待ち・失敗"| N["LoadNotice"]
    V["newer-version<br/>新しい版の確認"] -->|outdated| N
    L -->|失敗| V
  end
  subgraph F2["後から読み込むファイル（assemble-table.ts）"]
    R["table-rows"] -->|rows| T["TaskTable"]
  end
  L -.->|"import()"| F2
  S -->|"build で渡す"| R
```

| 起きること | 画面 | 直し方 |
| --- | --- | --- |
| 読み込み中 | ビューの場所だけ「読み込んでいます…」 | 待つ |
| 通信できない、サーバーのエラー | ビューの場所だけ「やり直す」 | その場でもう一度 `import()` する |
| 新しい版が公開され、古いファイルが消えた | ビューの場所だけ「読み込み直す」 | ページを読み込み直す。何度やり直しても、古いファイルは戻らない |

決まりは4つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. 後から読み込む単位は、パーツ1個ではなく、つなぎ終わったまとまりにする。非UI のパーツも、読み込んだ後にいつもどおり同期で `use` できる。
3. 最初のファイルから、後から読み込むファイルを静的に import しない。1か所でもあると、最初のファイルに入ってしまう。テストで確かめる。
4. 最初の画面を出したら、手が空いたときに残りも読み込んでおく。失敗しても画面には出さず、開いたときにもう一度読み込む。

## 共通ライブラリ

3ファイル、合わせて166行です。`value.ts` と `app.ts` は 001 のままで、`later.ts`（51行）を足しました。

**`library/later.ts`** モジュールを後から読み込むコンポーネントを作る（この案で足したもの）

```ts
import { createElement, useEffect, type ComponentType } from 'react'
import { useStore } from 'zustand'
import { state } from './value'

type Needs<Module, Props> = {
  load: () => Promise<Module>
  /** 読み込んだモジュールから、コンポーネントを作る。1回だけ呼ぶ。 */
  build: (module: Module) => ComponentType<Props>
  /** 読み込み中と、失敗したときに描画する。 */
  Fallback: ComponentType<{ status: 'waiting' | 'failed'; onRetry: () => void }>
  onFail: () => void
}
type Loaded<Props> = { status: 'idle' | 'waiting' | 'failed' } | { status: 'ready'; View: ComponentType<Props> }

/** モジュールを後から読み込むコンポーネントを作る。描画されたときか、load を呼んだときに読み込む。 */
export const later = <Module, Props extends object>({ load, build, Fallback, onFail }: Needs<Module, Props>) => {
  const { value, set } = state<Loaded<Props>>({ status: 'idle' })

  const buildOnce = (module: Module): ComponentType<Props> => {
    try {
      return build(module)
    } catch (error) {
      // 組み立ての間違いは、読み込みの失敗と区別して、描画中の例外にする
      return () => {
        throw error
      }
    }
  }
  const start = async () => {
    const { status } = value.getState()
    if (status === 'waiting' || status === 'ready') return
    set({ status: 'waiting' })
    try {
      const module = await load()
      set({ status: 'ready', View: buildOnce(module) })
    } catch {
      set({ status: 'failed' })
      onFail()
    }
  }

  // View の中に書くと、React Compiler が View の外へ移し、start を参照できなくなる
  const startOnMount = () => void start()
  const View = (props: Props) => {
    const now = useStore(value)
    useEffect(startOnMount, [])
    if (now.status === 'ready') return createElement(now.View, props)
    return createElement(Fallback, { status: now.status === 'failed' ? 'failed' : 'waiting', onRetry: start })
  }
  return { View, load: start }
}
```

- **`load` と `build` を分ける。** `load` は失敗したらやり直す。`build` は、パーツを登録するので1回だけ呼ぶ。`build` の例外は組み立ての間違いなので、「やり直す」は出さず、描画中の例外にする。
- **型は `import()` から推論される。** `build` の引数はモジュールの型になり、中で呼ぶ `assembleTable` の引数も、静的に import したときと同じく確認される。
- **`React.lazy` は使わない。** 失敗を覚えていて、やり直せないため（「確かめたこと」）。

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

13個です。**8個は 001 のコードを1文字も直していません。** 足した5個のうち、`table-rows` と `TaskTable` が後から読み込むものです。

| パーツ | 種類 | 引数（UI は Props） | 戻り値 |
| --- | --- | --- | --- |
| `table-rows` | 派生状態（**後から読み込む**） | `items` `counts` `rootId` | `rows` |
| `TaskTable` | UI（**後から読み込む**） | `rows` `onMove` | |
| `ViewTabs` | UI（ビューの切り替え） | `views` `shownId` `onShow` | |
| `LoadNotice` | UI（読み込み中と失敗） | `status` `onRetry` `outdated` `onReload` | |
| `newer-version` | 状態（新しい版の確認） | `entry` `fetchPage` | `outdated` `check` |
| `saved-value` `move-branch` `count-below` `branch-rows` `status-columns` `BranchList` `Board` `TwoPanes` | 001 と同じ | | |

### 後から読み込むパーツ

コードを見ても、後から読み込まれることは分かりません。

**`parts/table-rows.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }
type Needs = { items: Value<Item[]>; counts: Value<Map<string, Count>>; rootId: Value<string> }

/** 選んだ枝の中のタスクを、階層の順に全部並べる。 */
export const tableRows = ({ items, counts, rootId }: Needs) => {
  const rows = derive([items, counts, rootId], (all, byId, root) => {
    const depth = new Map([[root, -1]])
    // 親は子より前に並んでいる
    return all.flatMap((t) => {
      const above = t.parentId === null ? undefined : depth.get(t.parentId)
      if (above === undefined) return []
      depth.set(t.id, above + 1)
      const { todo, doing, done } = byId.get(t.id)!
      const total = todo + doing + done
      const status = done === total ? 'done' : todo === total ? 'todo' : 'doing'
      return [{ id: t.id, title: t.title, depth: above + 1, done, total, status } as const]
    })
  })
  return { rows }
}
```

**`parts/TaskTable.tsx`**

```tsx
type Status = 'todo' | 'doing' | 'done'
type Row = { id: string; title: string; depth: number; done: number; total: number; status: Status }
type Props = { rows: Row[]; onMove: (id: string, to: Status) => void }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

export const TaskTable = ({ rows, onMove }: Props) => {
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead>
        <tr style={{ textAlign: 'left', background: '#eef1f5' }}>
          <th>タスク</th>
          <th>終わった件数</th>
          <th>状態</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <td style={{ paddingLeft: 8 + row.depth * 16 }}>{row.title}</td>
            <td>
              {row.done} / {row.total}
            </td>
            <td>
              <select
                aria-label={`${row.title}の状態`}
                value={row.status}
                onChange={(e) => onMove(row.id, e.target.value as Status)}
              >
                {Object.entries(LABELS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
```

### 足したパーツ

**`parts/ViewTabs.tsx`**

```tsx
import type { ComponentType } from 'react'

type Props = {
  views: { id: string; label: string; View: ComponentType }[]
  shownId: string
  onShow: (id: string) => void
}

export const ViewTabs = ({ views, shownId, onShow }: Props) => {
  const shown = views.find((v) => v.id === shownId) ?? views[0]
  return (
    <div>
      <div role="tablist" style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
        {views.map((v) => (
          <button key={v.id} role="tab" aria-selected={v === shown} onClick={() => onShow(v.id)}>
            {v.label}
          </button>
        ))}
      </div>
      {shown && <shown.View />}
    </div>
  )
}
```

**`parts/LoadNotice.tsx`**

```tsx
type Props = {
  status: 'waiting' | 'failed'
  onRetry: () => void
  /** 開いた後に、新しい版が公開されている。 */
  outdated: boolean
  onReload: () => void
}

export const LoadNotice = ({ status, onRetry, outdated, onReload }: Props) => {
  if (status === 'waiting') return <p role="status">読み込んでいます…</p>
  return (
    <div role="alert" style={{ border: '1px dashed #a11', padding: 8 }}>
      {outdated ? 'アプリが新しくなりました。続きを開くには、ページを読み込み直してください。' : '読み込めませんでした。'}{' '}
      {outdated ? <button onClick={onReload}>読み込み直す</button> : <button onClick={onRetry}>やり直す</button>}
    </div>
  )
}
```

**`parts/newer-version.ts`**

```ts
import { state } from '../library/value'

type Needs = {
  /** いま動いている最初の JavaScript のファイル名。 */
  entry: string
  /** 公開されている index.html の中身を取ってくる。 */
  fetchPage: () => Promise<string>
}

/** 公開されている index.html が別のファイルを指していれば、新しい版が出ている。 */
export const newerVersion = ({ entry, fetchPage }: Needs) => {
  const { value, set } = state(false)
  const check = async () => {
    try {
      set(!(await fetchPage()).includes(entry))
    } catch {
      // 通信できなければ分からないので、変えない
    }
  }
  return { outdated: value, check }
}
```

Vite は、最初の JavaScript のファイル名に内容のハッシュを付けます。公開されている `index.html` に、いま動いているファイル名がなければ、新しい版が出ています。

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

`assemble.ts` は、001 から3行を消し、31行を書きました。このうち後から読み込むためのものは、`later` と、`LoadNotice`・`newer-version` をつなぐ行です。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { later } from './library/later'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { LoadNotice } from './parts/LoadNotice'
import { moveBranch } from './parts/move-branch'
import { newerVersion } from './parts/newer-version'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'
import { ViewTabs } from './parts/ViewTabs'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']
type Page = { entry: string; fetchPage: () => Promise<string>; reload: () => void }

export const assemble = (
  first: Task[],
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  { reload, ...page }: Page,
  loadTable = () => import('./assemble-table'),
) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })
  const shown = app.use('選んだビューの保存', savedValue<string>, { key: 'view', first: 'board', storage })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })
  const { outdated, check } = app.use('新しい版の確認', newerVersion, page)

  // UI。同じ Board を、外側と内側の2か所で使う
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move })
  const Outside = app.show('外側のボード', Board<Status>, { columnsOf, onMove: move, rootId: picked.value, Inside })

  // 後から読み込むビュー
  const Fallback = app.show('読み込みの知らせ', LoadNotice, { outdated, onReload: reload })
  const table = later({
    load: loadTable,
    build: ({ assembleTable }) =>
      assembleTable(app, { items: tasks.value, counts, rootId: picked.value, onMove: move }),
    Fallback,
    onFail: check,
  })

  const views = [
    { id: 'board', label: 'ボード', View: Outside },
    { id: 'table', label: '一覧', View: table.View },
  ]
  const Main = app.show('ビューの切り替え', ViewTabs, { views, shownId: shown.value, onShow: shown.set })
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right: Main })

  return { Screen, loadRest: table.load, diagram: app.diagram }
}
```

**`assemble-table.ts`** 後から読み込むまとまり。`app` の型だけを `import type` で使うので、最初のファイルとの循環する import は残らない

```ts
import type { createApp } from './library/app'
import { tableRows } from './parts/table-rows'
import { TaskTable } from './parts/TaskTable'

type Needs = Parameters<typeof tableRows>[0] & { onMove: Parameters<typeof TaskTable>[0]['onMove'] }

/** 後から読み込むまとまり。非UI のパーツと UI のパーツを、いつもどおりつなぐ。 */
export const assembleTable = (app: ReturnType<typeof createApp>, { onMove, ...needs }: Needs) => {
  const { rows } = app.use('一覧の行', tableRows, needs)
  return app.show('一覧', TaskTable, { rows, onMove })
}
```

`diagram()` に出るのは、その時点でつながっているパーツだけです。一覧を読み込むと、「一覧の行」と「一覧」が増えます。ビューは配列にまとめて渡すので、ボードと一覧から「ビューの切り替え」への矢印は出ません。

動かすための残りのファイルです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen, loadRest } = assemble(example, localStorage, {
  entry: document.querySelector<HTMLScriptElement>('script[type=module][src]')!.src.split('/').at(-1)!,
  fetchPage: async () => {
    const response = await fetch(location.href, { cache: 'no-store' })
    if (!response.ok) throw new Error(`index.html を取れない: ${response.status}`)
    return response.text()
  },
  reload: () => location.reload(),
})
createRoot(document.getElementById('root')!).render(<Screen />)
// 最初の画面を出した後、手が空いたら残りを読み込む。古いファイルが消える前に、手元にそろえておく
requestIdleCallback(() => void loadRest())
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

検証したのは、パーツを直さずに後から読み込め、読み込めないときも残りが動き続けるかです。結果は、**どちらもできました。ただし、この例の大きさでは最初の画面は速くならず、読み込む量は少し増えました**。

`node scripts/try-approach.mjs approaches/024-lazy-parts /tmp/try` で、このファイルのコードを取り出し、型の確認・下の13のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。画面は Chromium 159 で動かしました。

### 読み込む量

gzip 後の JavaScript の大きさです。

| | 最初に読み込む | 一覧を開くときに足す | 合計 |
| --- | --- | --- | --- |
| 全部を静的に import | 72.4 KB | 0 | 72.4 KB |
| **この案** | 73.5 KB | 0.95 KB | 74.5 KB |

- **この例では、分けるほうが損だった。** 後から読み込む一覧は 0.95 KB しかなく、読み込みと失敗の処理のほうが大きい。

### パーツを大きくしたとき

一覧のパーツに、使わないと消えないようにしたダミーのコードを足して測りました。「最初の画面」は First Contentful Paint、「開く」は、押してから一覧が描画されるまでの中央値です。「遅い環境」は、CPU を4倍スロットリングし、通信を毎秒200 KB・往復150ミリ秒にしました。速い環境は11回、遅い環境は5回測りました。単位はミリ秒です。

| 後から読み込む大きさ（gzip） | 形 | 最初の画面（速い） | 開く（速い） | 最初の画面（遅い） | 開く（遅い） |
| --- | --- | --- | --- | --- | --- |
| 0.95 KB | 静的 | 108 | 21 | 992 | 106 |
| | この案 | 108 | 34 | 1,004 | 282 |
| 14 KB | 静的 | 112 | 21 | 1,064 | 101 |
| | この案 | 116 | 34 | 996 | 349 |
| 52 KB | 静的 | 128 | 23 | 1,304 | 122 |
| | この案 | 108 | 46 | 1,052 | 567 |
| 254 KB | 静的 | 188 | 22 | 2,316 | 118 |
| | この案 | 108 | 115 | 1,036 | 1,647 |
| | **この案 ＋ 先に読み込んだ後** | 108 | 24 | 1,024 | 118 |

- **最初の画面は、後から読み込む大きさに関係なく同じだった。** 差がはっきり出たのは、52 KB（遅い環境で約0.25秒）から。14 KB 以下では、測るたびの揺れと区別できない。
- **「この案」の「開く」は、先に読み込まずに押した場合。** 開いてから先に読み込む時間があれば、静的に import したときと変わらない。

### 読み込みに失敗したとき

Chromium で、一覧のファイルだけを失敗させてから元に戻し、「やり直す」を押しました。

| 失敗のしかた | この案 | `React.lazy` と Error Boundary |
| --- | --- | --- |
| 503 | 読み込めた | 読み込めない |
| 404 | 読み込めた | 読み込めない |
| 接続が切れる | 読み込めた | 読み込めない |
| オフライン | 読み込めた | （試していない） |

- **`React.lazy` は、やり直しても通信しなかった。** 失敗した Promise を覚えているので、Error Boundary を元に戻しても同じ例外になる。やり直すには、`lazy()` を呼び直して別のコンポーネントを作る必要がある。
- **失敗している間も、サマリーとボードは動いた。** 選んだ枝も、動かした結果も残った。

### 開いたまま、新しい版が公開されたとき

古い版を開いたまま、サーバーのファイルを新しい版に入れかえ、古いファイルを消しました。

- **一覧を開くと「アプリが新しくなりました」と出た。** そのままボードに戻って上位のタスクを動かせた。読み込み直すと、新しい版で一覧が開き、動かした結果も残っていた。
- **先に読み込んであれば、公開の後でも一覧が開いた。** 新しい通信は起きなかった。
- **一覧を直していない公開でも、一覧の古いファイルは消える。** サマリーの表示を1文字変えただけで、一覧のファイル名も変わった。一覧のファイルが、最初のファイルをハッシュ付きの名前で import しているため。

### そのほか

- **パーツを直さずに、後から読み込めた。** 001 の8個のパーツと共通ライブラリの2ファイルは、1文字も変えていない。
- **つなぎ間違いは、型エラーになる。** 引数の渡し忘れ・型の違い・読み込むファイルにない関数の3つを確かめた。
- **テストが、間違いを見つける。** 読み込み中の重複の確認・新しい版の確認・`build` の例外の扱いを1つずつ外すか、一覧を静的に import すると、どれもテストが失敗した。
- **読み込み中に動かしたタスクも、読み込んだ後の一覧に正しく出た。**

作りながら分かったこと：

- **関数の中で作ったコンポーネントでは、React Compiler 1.0.0 が動かないコードを出すことがある。** `later` の中の `View` に `useEffect(() => void start(), [])` と書くと、コンパイラーがこのアロー関数をファイルの一番外へ移し、`start` を参照できなくなった（`start is not defined`）。型の確認とビルドは通り、動かして初めて分かる。渡す関数を `View` の外で作ると直った。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import { assembleTable } from './assemble-table'
import { example } from './example'
import { createApp } from './library/app'
import { later } from './library/later'
import { state } from './library/value'
import { newerVersion } from './parts/newer-version'

afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const published = (entry = 'index-1.js') => ({
  entry: 'index-1.js',
  fetchPage: async () => `<script type="module" src="/assets/${entry}"></script>`,
  reload: vi.fn(),
})
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const show = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const loadTable = async () => ({ assembleTable })
/** はじめの count 回だけ失敗する読み込み。 */
const failing = (count: number) => {
  const load = vi.fn(loadTable)
  for (let i = 0; i < count; i += 1) load.mockRejectedValueOnce(new TypeError('読み込めない'))
  return load
}

const files = import.meta.glob<string>(['./**/*.{ts,tsx}', '!./app.test.tsx'], {
  query: '?raw',
  import: 'default',
  eager: true,
})

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const parts = Object.entries(files).filter(([file]) => file.startsWith('./parts/'))
  const imports = parts.flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(parts).toHaveLength(13)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('最初に読み込むファイルに、一覧のパーツが混ざっていない', () => {
  const reached = new Set<string>()
  const follow = (file: string) => {
    if (reached.has(file)) return
    reached.add(file)
    // import type はビルドで消え、import() は別のファイルになるので、たどらない
    for (const [, path] of files[file]!.matchAll(/^import (?!type )[^\n]*from '(\.[^']+)'/gm)) {
      const base = new URL(path!, `http://x/${file}`).pathname
      follow([`.${base}.ts`, `.${base}.tsx`].find((f) => f in files)!)
    }
  }
  follow('./main.tsx')
  const rest = Object.keys(files).filter((file) => !reached.has(file))
  expect(rest.sort()).toEqual(['./assemble-table.ts', './parts/TaskTable.tsx', './parts/table-rows.ts'])
})

test('上位のカードを動かすと、下の作業が動き、サマリーの件数も変わる', () => {
  const { Screen } = assemble(example, memory(), published())
  render(<Screen />)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  press('古いデータの移行を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
})

test('一覧は、開いたときに読み込み、読み込み中に動かした結果も反映する', async () => {
  const { promise, resolve } = Promise.withResolvers<Awaited<ReturnType<typeof loadTable>>>()
  const load = vi.fn(() => promise)
  const { Screen } = assemble(example, memory(), published(), load)
  render(<Screen />)
  expect(load).not.toHaveBeenCalled()
  show('一覧')
  expect(screen.getByRole('status').textContent).toBe('読み込んでいます…')
  show('ボード')
  press('古いデータの移行を終わったへ')
  show('一覧')
  resolve({ assembleTable })
  const upper = await screen.findByLabelText<HTMLSelectElement>('古いデータの移行の状態')
  expect(upper.value).toBe('done')
  expect(load).toHaveBeenCalledTimes(1)
  fireEvent.change(upper, { target: { value: 'todo' } })
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 0 / 2')
  fireEvent.click(branch(/^入力の確認/))
  expect(screen.getAllByRole('combobox')).toHaveLength(3)
})

test('本物の import() でも、選んだビューを開き直せる', async () => {
  const storage = memory()
  const first = assemble(example, storage, published())
  render(<first.Screen />)
  show('一覧')
  await screen.findByRole('table')
  cleanup()
  const second = assemble(example, storage, published())
  render(<second.Screen />)
  expect(await screen.findByRole('table')).toBeTruthy()
})

test('読み込みに失敗しても、ほかのパーツは動き続け、やり直せる', async () => {
  const load = failing(2)
  const { Screen } = assemble(example, memory(), published(), load)
  render(<Screen />)
  show('一覧')
  expect((await screen.findByRole('alert')).textContent).toContain('読み込めませんでした')
  fireEvent.click(branch(/^古いデータの移行/))
  expect(branch(/^古いデータの移行/).getAttribute('aria-pressed')).toBe('true')
  press('やり直す')
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  await screen.findByRole('alert')
  press('やり直す')
  expect(await screen.findByLabelText('取引先の移行の状態')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('新しい版が公開されていたら、やり直しではなく、ページの読み込み直しを促す', async () => {
  const page = published('index-2.js')
  const { Screen } = assemble(example, memory(), page, failing(9))
  render(<Screen />)
  show('一覧')
  fireEvent.click(await screen.findByRole('button', { name: '読み込み直す' }))
  expect(page.reload).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'やり直す' })).toBeNull()
})

test('先に読み込むのに失敗しても画面には出さず、開いたときにもう一度読み込む', async () => {
  const load = failing(1)
  const { Screen, loadRest } = assemble(example, memory(), published(), load)
  render(<Screen />)
  await loadRest()
  expect(screen.queryByRole('alert')).toBeNull()
  show('一覧')
  expect(await screen.findByRole('table')).toBeTruthy()
  await loadRest()
  expect(load).toHaveBeenCalledTimes(2)
})

test('新しい版の確認に失敗したら、新しい版とはみなさない', async () => {
  const offline = newerVersion({ entry: 'index-1.js', fetchPage: () => Promise.reject(new TypeError('通信できない')) })
  await offline.check()
  expect(offline.outdated.getState()).toBe(false)
})

test('Strict Mode でも、読み込みと組み立ては1回だけ', async () => {
  const build = vi.fn(({ View }: { View: () => string }) => View)
  const load = vi.fn(async () => ({ View: () => '中身' }))
  const { View } = later({ load, build, Fallback: () => null, onFail: () => {} })
  render(<View />, { wrapper: StrictMode })
  expect(await screen.findByText('中身')).toBeTruthy()
  expect([load.mock.calls.length, build.mock.calls.length]).toEqual([1, 1])
})

test('読み込んだ後の組み立ての間違いは、読み込みの失敗ではなく、描画中の例外になる', async () => {
  const onFail = vi.fn()
  const build = (): (() => null) => {
    throw new Error('組み立ての間違い')
  }
  const { View, load } = later({ load: async () => ({}), build, Fallback: () => null, onFail })
  await load()
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(() => render(<View />)).toThrow('組み立ての間違い')
  quiet.mockRestore()
  expect(onFail).not.toHaveBeenCalled()
})

test('つなぎ間違いは、後から読み込むパーツでも型エラーになる', () => {
  const app = createApp()
  const items = state(example).value
  const counts = state(new Map([['t1', { todo: 1, doing: 0, done: 0 }]])).value
  const rootId = state('t1').value
  const load = () => import('./assemble-table')
  const rest = { load, Fallback: () => null, onFail: () => {} }
  // @ts-expect-error 選んだ枝（rootId）を渡していない
  void (() => later({ ...rest, build: (m) => m.assembleTable(app, { items, counts, onMove: () => {} }) }))
  // @ts-expect-error 件数の引数に、タスクの一覧は渡せない
  void (() => later({ ...rest, build: (m) => m.assembleTable(app, { items, counts: items, rootId, onMove: () => {} }) }))
  // @ts-expect-error 読み込むファイルにない関数
  void (() => later({ ...rest, build: (m) => m.assembleChart(app) }))
})

test('依存関係の図に、読み込んだ後は一覧のパーツも出る', async () => {
  const { diagram, loadRest } = assemble(example, memory(), published(), loadTable)
  expect(diagram()).not.toContain('一覧の行')
  await loadRest()
  expect(diagram()).toContain('一覧の行')
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [014 例外の区切り](../014-error-isolation/README.md) | [016 部分読み込み](../016-partial-loading/README.md) | 024 この案 |
| --- | --- | --- | --- | --- |
| 後から読み込むもの | なし | なし | 枝のタスク（データ） | ビューのパーツ（コード） |
| 失敗を受け止める範囲 | なし | 例外を出したパーツ | 読み込みを頼んだ枝 | 読み込むまとまり |
| つなぐ時期 | 開いたとき | 開いたとき | 開いたとき | 後から使う分は、読み込んだとき |
| 001 のパーツ | — | `Board` を分ける | UI のパーツはそのまま | そのまま使える |

Vite には、`import()` の失敗を知らせる `vite:preloadError` イベントがあり、そこでページを読み込み直す方法が使えます。この案は、通信の失敗と新しい版の公開を分け、いつ読み込み直すかを利用者に任せる形です。

**使うとよい場合**：グラフやエディターのような重いライブラリを使うビューがあり、最初の画面では出さないとき。測った範囲では、gzip 後で50 KB ほどからが目安です。それより小さければ、静的に import するほうが簡単で、失敗もしません。

## 弱い点とオーナーの指摘

弱い点：

- **例のアプリでは、得をしない。** 読み込む量のほとんどは React で、パーツを分けても減らない。効果は、ダミーのコードで大きくして測ったもの。
- **返事が来ないままだと、「読み込んでいます…」が続く。** 時間切れの処理がなく、途中でやめてやり直すこともできない。
- **公開するたびに、まだ読み込んでいないタブは一覧を開けなくなる。** 先に読み込んで減らしているだけで、なくしてはいない。なくすには、公開するときに前の版のファイルも残す。
- **新しい版の公開に気づくのは、読み込みに失敗したときだけ。** 先に読み込んであると、古い版のまま使い続ける。保存データの形が変わる場合は、021 の仕組みが要る。
- **後から読み込んだ中だけを、また分けて読み込む形は試していない。**
- **組み立てが2つのファイルに分かれる。** 後から読み込む側の Props は、`assemble-table.ts` も見ないと追えない。
- **ボードと一覧が「ビューの切り替え」につながっていることは、依存関係の図に出ない。** 配列にまとめて渡した値はたどれず、`later` が作るコンポーネントも登録していないため。
- **1つ足すたびに、`load` と `build` を書く必要がある。** ビューが増えると、`assemble.ts` の繰り返しも増える。
- **確かめたのは Chromium だけ。** `import()` の失敗を覚えるかどうかはブラウザーで違うおそれがあり、Safari と Firefox では「やり直す」を試していない。本物の GitHub Pages でも試していない。`main.tsx` の `requestIdleCallback` がないブラウザーへの対応も入れていない。

オーナーの指摘：まだありません。
