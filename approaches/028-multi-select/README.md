# 028 カードの選択を store で持ち、カードごとに自分の分だけを購読する

## 狙い

選んだカードの ID を Zustand の store に集め、カードを囲むコンポーネントが自分の ID の分だけを購読して、階層をまたぐ何枚ものカードをまとめて動かすアーキテクチャです。

- **構成**：019 の依存性注入と `VirtualList` に、選択を持つ `pick-cards`、カードを囲む `PickBox`、選んだカードの一覧と操作を出す `PickBar` を足す。`Board` は、カードを囲むコンポーネントを `Frame` という Props で受け取るだけ
- **状態の持ち方**：選んだ ID の `Set` を1つの store に持ち、保存はしない。選択の中に親子は残さず、上位を選ぶと子孫の分は消す。各カードの表示（選んだ・上位と一緒に動く・選んでいない）は派生状態
- **データフロー**：チェックボックス → `onToggle(id, range)` → 選択の store → 結果が変わった `PickBox` だけが再レンダリング。まとめて動かすときは、選んだ ID の配列を `move(ids, to)` に渡し、タスクの store を1回だけ更新する
- **依存の向き**：パーツどうしは import しない。カードは自分の ID しか知らず、範囲に入るカードと親子関係は、`pick-cards` が引数の `neighborsOf` と `parentOf` で調べる
- **トレードオフ**：1枚を選んでもほかのカードは再レンダリングされず、画面から消えたカードの選択も残る。一方、共通ライブラリに ID ごとに購読する仕組みが要り、範囲で選べるのは同じ列の中だけ

## 全体の形

```mermaid
flowchart LR
  F["PickBox<br/>カードを囲む"] -->|"onToggle(id, range)"| S["pick-cards<br/>選んだ ID の store"]
  S -->|"valueOf(id)<br/>each が id ごとに購読"| F
  L["card-lookup"] -->|"parentOf<br/>neighborsOf"| S
  S -->|"picked"| R["picked-rows"]
  R -->|"rows"| P["PickBar<br/>一覧と操作"]
  P -->|"onMove(to)<br/>onRemove(id)"| S
  S -->|"move(ids, to)"| M["move-branches"]
  M --> T["タスクの store"]
  T -->|"派生状態"| L
  T -->|"派生状態"| B["Board"]
  B -->|"Frame で囲む"| F
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. 選択の中に、親子の関係にある ID を同時に残さない。上位を選ぶと、子孫はチェック済みの操作できない状態になり、上位と一緒に動く。
3. Shift を押して選ぶと、最後に選んだカード（起点）から、同じボードの同じ列のカードをまとめて選ぶ。起点が別の列にあれば、その1枚だけを選ぶ。続けて Shift で選び直すと、範囲が伸び縮みする。
4. 枝を替えても、カードが描画されなくなっても、動かした後も、選択は消えない。消えるのは、外したときと、ページを読み込み直したとき。
5. カードのボタンは、これまでと同じように、そのカードだけを動かす。まとめて動かすのは `PickBar` のボタンだけ。

2があるので、二重に動くことはありません。001 の「進行中へ」は、済んだ作業を残します。上位と、その下の済んだ作業の両方を選んで1枚ずつ動かすと、済んだ作業まで「進行中」に戻ってしまいます。

## 共通ライブラリ

3ファイル、136行です。`value.ts` と `app.ts` は 001 のままで、`each.ts`（21行）を足しました。

**`library/each.ts`** ID ごとに購読するコンポーネントを作る（この案で足したもの）

```ts
import { createElement, useMemo, type ComponentType } from 'react'
import { useStore } from 'zustand'
import type { Value } from './value'

type Each<Props extends { id: string; value: unknown }> = Omit<Props, 'value'> & {
  valueOf: (id: string) => Value<Props['value']>
}

/** 自分の id の値だけを購読し、value として View に渡すコンポーネントを作る。ほかの id の値が変わっても、再レンダリングされない。 */
export const each = <Props extends { id: string; value: unknown }>(
  View: ComponentType<Props>,
): ComponentType<Each<Props>> => {
  const Each = ({ valueOf, ...rest }: Each<Props>) => {
    const { id } = rest
    // レンダリングのたびに購読し直さない
    const own = useMemo(() => valueOf(id), [valueOf, id])
    const value = useStore(own)
    return createElement(View, { ...rest, value } as unknown as Props)
  }
  return Each
}
```

- **`app.show` だけでは足りなかった。** `app.show` は、渡した `Value` をそのパーツの全部のインスタンスに同じように配る。カードごとに違う値は渡せない。`valueOf` は `Value` ではなく関数なので、`app.show` はそのまま Props に渡し、購読は `each` が行う。
- **`useMemo` が要る。** React Compiler は、関数の中で作ったコンポーネントを変換しなかった。`useMemo` がないと、レンダリングのたびに購読し直す。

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

15個です。7個は、001 か 019 のコードを1文字も直していません。

| パーツ | 種類 | 引数（UI は Props） |
| --- | --- | --- |
| `pick-cards` | 状態と操作（選択、**足した**） | `parentOf` `neighborsOf` `move` |
| `card-lookup` | 派生状態（親と、同じ列のカード、**足した**） | `items` `columnsOf` |
| `picked-rows` | 派生状態（選んだカードの一覧、**足した**） | `items` `counts` `picked` |
| `move-branches` | 操作（**001 の `move-branch` を、複数の ID を受け取るように書き直した**） | `items` `save` |
| `PickBox` | UI（カードを囲む、**足した**） | `id` `title` `value` `onToggle` `children` |
| `PickBar` | UI（一覧と操作、**足した**） | `rows` `targets` `onMove` `onRemove` `onClear` `List` |
| `WithFooter` | レイアウト（下に固定する、**足した**） | `Main` `Footer` |
| `Board` | UI（**019 から、字下げを除いて6行直した**） | 019 の Props と `Frame` |
| `VirtualList` `BranchList` `TwoPanes` | 019 と同じ | |
| `saved-value` `count-below` `branch-rows` `status-columns` | 001 と同じ | |

### 選択のパーツ

**`parts/pick-cards.ts`**

```ts
import { derive, state, type Value } from '../library/value'

/** on は選んだもの、under は上位が選ばれていて一緒に動くもの。 */
type Mark = 'on' | 'under' | 'off'
type Needs<To extends string> = {
  parentOf: Value<(id: string) => string | null>
  neighborsOf: Value<(id: string) => string[]>
  move: (ids: string[], to: To) => void
}

export const pickCards = <To extends string>({ parentOf, neighborsOf, move }: Needs<To>) => {
  const { value: picked, set } = state<ReadonlySet<string>>(new Set())
  /** 範囲の起点。before は、起点を選んだ直後の選択。 */
  let anchor: { id: string; before: ReadonlySet<string> } | null = null

  const markIn = (ids: ReadonlySet<string>, id: string): Mark => {
    if (ids.has(id)) return 'on'
    if (ids.size === 0) return 'off'
    const up = parentOf.getState()
    for (let above = up(id); above !== null; above = up(above)) if (ids.has(above)) return 'under'
    return 'off'
  }
  /** 上位が選ばれているものを除く。選択の中に親子は残らない。 */
  const outermost = (ids: ReadonlySet<string>) => {
    const up = parentOf.getState()
    return new Set([...ids].filter((id) => markIn(ids, up(id) ?? '') === 'off'))
  }

  const toggle = (id: string, range: boolean) => {
    const near = range && anchor ? neighborsOf.getState()(id) : []
    const from = anchor ? near.indexOf(anchor.id) : -1
    if (anchor && from >= 0) {
      // 起点を選んだ直後に戻してから、範囲を起点と同じ状態にする。選び直すと、範囲が伸び縮みする
      const to = near.indexOf(id)
      const next = new Set(anchor.before)
      for (const each of near.slice(Math.min(from, to), Math.max(from, to) + 1)) {
        if (anchor.before.has(anchor.id)) next.add(each)
        else next.delete(each)
      }
      set(outermost(next))
      return
    }
    const next = new Set(picked.getState())
    if (!next.delete(id)) next.add(id)
    set(outermost(next))
    anchor = { id, before: picked.getState() }
  }
  const remove = (id: string) => {
    anchor = null
    set(new Set([...picked.getState()].filter((each) => each !== id)))
  }
  const clear = () => {
    anchor = null
    set(new Set())
  }
  const movePicked = (to: To) => move([...picked.getState()], to)

  /** 1枚のカードの状態。選択が変わるたびに計算し直し、結果が変わったカードだけに伝わる。 */
  const markOf = (id: string): Value<Mark> => derive([picked], (ids) => markIn(ids, id))

  return { picked, markOf, toggle, remove, clear, movePicked }
}
```

このパーツは、タスクも列も知りません。範囲の起点は表示に使わないので、store ではなくクロージャーの変数で持ちます。

**`parts/card-lookup.ts`** 画面の DOM ではなく、データから並びを調べる

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null }
type Needs = {
  items: Value<Item[]>
  columnsOf: Value<(rootId: string) => { cards: { id: string }[] }[]>
}

export const cardLookup = ({ items, columnsOf }: Needs) => {
  const parentOf = derive([items], (all) => {
    const parents = new Map(all.map((t) => [t.id, t.parentId]))
    return (id: string) => parents.get(id) ?? null
  })
  /** 同じボードの同じ列に並ぶカードの ID を、上から順に返す。自分も含む。 */
  const neighborsOf = derive([parentOf, columnsOf], (up, columns) => (id: string) => {
    const boardId = up(id)
    const lists = boardId === null ? [] : columns(boardId).map((column) => column.cards.map((card) => card.id))
    return lists.find((ids) => ids.includes(id)) ?? []
  })
  return { parentOf, neighborsOf }
}
```

DOM を調べないので、`VirtualList` が描画していないカードも範囲に入ります。

**`parts/picked-rows.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }
type Needs = { items: Value<Item[]>; counts: Value<Map<string, Count>>; picked: Value<ReadonlySet<string>> }

export const pickedRows = ({ items, counts, picked }: Needs) => {
  const byId = derive([items], (all) => new Map(all.map((t) => [t.id, t])))
  /** 選んだタスクの、上位からの道筋と、下にある作業の件数。 */
  const pickedList = derive([byId, counts, picked], (tasks, below, ids) =>
    [...ids].flatMap((id) => {
      const task = tasks.get(id)
      if (!task) return []
      const path: string[] = []
      for (let up = tasks.get(task.parentId ?? ''); up; up = tasks.get(up.parentId ?? '')) path.unshift(up.title)
      const { todo, doing, done } = below.get(id)!
      return [{ id, title: task.title, path: path.join(' / '), works: todo + doing + done }]
    }),
  )
  return { pickedList }
}
```

**`parts/move-branches.ts`**

```ts
import type { Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }
type Needs<T extends Item> = { items: Value<T[]>; save: (next: T[]) => void }

export const moveBranches = <T extends Item>({ items, save }: Needs<T>) => {
  /** ids のそれぞれの枝を動かす。ids の中に親子があれば、いちばん上だけを動かす。 */
  const move = (ids: string[], to: Status) => {
    const all = items.getState()
    const parents = new Set(all.map((t) => t.parentId))
    const wanted = new Set(ids)
    // 動かすタスクの ID → その枝のいちばん上の ID。親は子より前に並んでいる
    const topOf = new Map<string, string>()
    const unfinished = new Set<string>()
    for (const t of all) {
      const top = (t.parentId !== null && topOf.get(t.parentId)) || (wanted.has(t.id) ? t.id : undefined)
      if (top === undefined) continue
      topOf.set(t.id, top)
      if (!parents.has(t.id) && t.status !== 'done') unfinished.add(top)
    }
    // 上位を「進行中」にしても、済んだ作業は戻さない
    const stays = (t: T, top: string) => to === 'doing' && t.status === 'done' && unfinished.has(top)
    save(
      all.map((t) => {
        const top = topOf.get(t.id)
        return top === undefined || parents.has(t.id) || stays(t, top) ? t : { ...t, status: to }
      }),
    )
  }
  return { move }
}
```

### UI のパーツ

**`parts/PickBox.tsx`**

```tsx
import type { ReactNode } from 'react'

type Props = {
  id: string
  title: string
  value: 'on' | 'under' | 'off'
  onToggle: (id: string, range: boolean) => void
  children: ReactNode
}

export const PickBox = ({ id, title, value, onToggle, children }: Props) => {
  return (
    <div style={{ margin: '6px 0', outline: value === 'on' ? '2px solid #1f5fbf' : 'none' }}>
      <input
        type="checkbox"
        aria-label={`${title}を選ぶ`}
        title={value === 'under' ? '上位のタスクと一緒に動く' : undefined}
        checked={value !== 'off'}
        disabled={value === 'under'}
        // クリックでも、スペースキーでも click になり、Shift を押していたかが分かる
        onClick={(e) => onToggle(id, e.shiftKey)}
        onChange={() => {}}
        style={{ float: 'right', margin: 6 }}
      />
      {children}
    </div>
  )
}
```

**`parts/PickBar.tsx`**

```tsx
import type { ComponentType, ReactNode } from 'react'

type Row = { id: string; title: string; path: string; works: number }
type Props<To extends string> = {
  rows: Row[]
  targets: { id: To; label: string }[]
  onMove: (to: To) => void
  onRemove: (id: string) => void
  onClear: () => void
  List: ComponentType<{ ids: string[]; children: (index: number) => ReactNode }>
}

export const PickBar = <To extends string>({ rows, targets, onMove, onRemove, onClear, List }: Props<To>) => {
  const works = rows.reduce((sum, row) => sum + row.works, 0)
  const none = rows.length === 0
  return (
    <section aria-label="選んだカード" style={{ borderTop: '1px solid #aab4c2', padding: 8 }}>
      <span role="status">{none ? '選んだカードはない' : `${rows.length}枚（作業 ${works}件）を選んでいる`}</span>{' '}
      {targets.map((to) => (
        <button key={to.id} disabled={none} onClick={() => onMove(to.id)}>
          まとめて{to.label}へ
        </button>
      ))}
      <button disabled={none} onClick={onClear}>
        全部外す
      </button>
      <div style={{ maxHeight: 120, overflow: 'auto' }}>
        <List ids={rows.map((row) => row.id)}>
          {(index) => {
            const row = rows[index]!
            return (
              <div>
                <button aria-label={`${row.title}を外す`} onClick={() => onRemove(row.id)}>
                  ×
                </button>{' '}
                {row.title} <small>{row.path}</small>
              </div>
            )
          }}
        </List>
      </div>
    </section>
  )
}
```

**`parts/WithFooter.tsx`**

```tsx
import type { ComponentType } from 'react'

export const WithFooter = ({ Main, Footer }: { Main: ComponentType; Footer: ComponentType }) => {
  return (
    <div style={{ display: 'grid', gridTemplateRows: 'minmax(0, 1fr) auto', height: '100%' }}>
      <div style={{ overflow: 'auto' }}>
        <Main />
      </div>
      <Footer />
    </div>
  )
}
```

**`parts/Board.tsx`** 019 に `Frame` を足した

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
  /** カードを並べるコンポーネント。どのカードを描画するかは、ここで決まる。 */
  List: ComponentType<{ ids: string[]; children: (index: number) => ReactNode }>
  /** カードを囲むコンポーネント。 */
  Frame: ComponentType<{ id: string; title: string; children: ReactNode }>
}

export const Board = <Id extends string>({ rootId, columnsOf, onMove, Inside, List, Frame }: Props<Id>) => {
  const columns = columnsOf(rootId)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8, alignItems: 'start' }}>
      {columns.map((column) => (
        <section key={column.id} aria-label={column.label} style={{ background: '#eef1f5', padding: 8 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>
            {column.label} {column.cards.length}
          </h3>
          <List ids={column.cards.map((card) => card.id)}>
            {(index) => {
              const card = column.cards[index]!
              return (
                <Frame id={card.id} title={card.title}>
                  <article aria-label={card.title} style={{ background: '#fff', padding: 6 }}>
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
                </Frame>
              )
            }}
          </List>
        </section>
      ))}
    </div>
  )
}
```

### 019 と同じパーツ

**`parts/VirtualList.tsx`**

```tsx
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

type Props = {
  ids: string[]
  /** まだ描画していない項目の高さの見積もり（px）。描画した項目は、測った高さを使う。 */
  estimate: number
  /** 見えている範囲の前後に、余分に描画しておく高さ（px）。 */
  overscan: number
  children: (index: number) => ReactNode
}

type Layout = { ids: string[]; sizes: Map<string, number>; estimate: number; top: number; bottom: number; keep: string | null }
/** 描画する項目と、その直前に空けておく高さ。 */
type Slot = { index: number; gap: number }

/** top から bottom までに重なる項目と、keep とその前後の項目を選ぶ。残りは高さだけにする。 */
export const pickSlots = ({ ids, sizes, estimate, top, bottom, keep }: Layout): { slots: Slot[]; rest: number } => {
  const kept = keep === null ? -1 : ids.indexOf(keep)
  const slots: Slot[] = []
  let start = 0
  let gap = 0
  ids.forEach((id, index) => {
    const size = sizes.get(id) ?? estimate
    const visible = start < bottom && start + size > top
    if (visible || (kept >= 0 && Math.abs(index - kept) <= 1)) {
      slots.push({ index, gap })
      gap = 0
    } else gap += size
    start += size
  })
  return { slots, rest: gap }
}

type ItemProps = {
  id: string
  index: number
  count: number
  children: (index: number) => ReactNode
  onSize: (id: string, size: number) => void
  onFocused: (id: string) => void
}

const Item = ({ id, index, count, children, onSize, onFocused }: ItemProps) => {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => onSize(id, entry!.borderBoxSize[0]!.blockSize))
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [id, onSize])
  return (
    <div
      ref={box}
      role="listitem"
      aria-setsize={count}
      aria-posinset={index + 1}
      style={{ display: 'flow-root' }}
      onFocus={() => onFocused(id)}
    >
      {children(index)}
    </div>
  )
}

/** 見えている項目だけを描画する。スクロールするのは、祖先の要素でもページ全体でもよい。 */
export const VirtualList = ({ ids, estimate, overscan, children }: Props) => {
  const list = useRef<HTMLDivElement>(null)
  const [sizes, setSizes] = useState(new Map<string, number>())
  const [top, setTop] = useState(0)
  const [bottom, setBottom] = useState(0)
  const [keep, setKeep] = useState<string | null>(null)

  const onSize = (id: string, size: number) =>
    setSizes((now) => (now.get(id) === size ? now : new Map(now).set(id, size)))

  useLayoutEffect(() => {
    const own = list.current!
    const chain: Element[] = []
    for (let e: Element | null = own; e; e = e.parentElement) chain.push(e)
    const clips = chain.slice(1).filter((e) => /auto|scroll|hidden/.test(getComputedStyle(e).overflowY))
    const look = () => {
      const start = own.getBoundingClientRect().top
      const boxes = clips.map((e) => e.getBoundingClientRect())
      const from = Math.max(0, ...boxes.map((b) => b.top)) - start
      const to = Math.min(innerHeight, ...boxes.map((b) => b.bottom)) - start
      // overscan の倍数にそろえ、少しのスクロールでは再レンダリングしない
      setTop((Math.floor(from / overscan) - 1) * overscan)
      setBottom((Math.ceil(to / overscan) + 1) * overscan)
    }
    look()
    // 祖先のどれかの大きさが変わると、この一覧の位置も変わる
    const observer = new ResizeObserver(look)
    chain.forEach((e) => observer.observe(e))
    document.addEventListener('scroll', look, { capture: true, passive: true })
    window.addEventListener('resize', look)
    return () => {
      observer.disconnect()
      document.removeEventListener('scroll', look, { capture: true })
      window.removeEventListener('resize', look)
    }
  }, [overscan])

  const { slots, rest } = pickSlots({ ids, sizes, estimate, top, bottom, keep })
  return (
    <div
      ref={list}
      role="list"
      onBlur={(e) => {
        // ここで隣の項目を消すと、Tab の移動先がなくなる。ウィンドウの切り替えでは、フォーカスのある要素は変わらない
        const stays = [e.relatedTarget, document.activeElement].some((to) => e.currentTarget.contains(to))
        if (!stays) setKeep(null)
      }}
    >
      {slots.flatMap(({ index, gap }) => {
        const id = ids[index]!
        const item = (
          <Item key={id} id={id} index={index} count={ids.length} onSize={onSize} onFocused={setKeep}>
            {children}
          </Item>
        )
        return gap > 0 ? [<div key={`gap ${id}`} style={{ height: gap }} />, item] : [item]
      })}
      <div style={{ height: rest }} />
    </div>
  )
}
```

**`parts/BranchList.tsx`**

```tsx
import type { ComponentType, ReactNode } from 'react'

type Row = { id: string; title: string; depth: number; done: number; total: number }
type Props = {
  rows: Row[]
  pickedId: string
  onPick: (id: string) => void
  /** 行を並べるコンポーネント。どの行を描画するかは、ここで決まる。 */
  List: ComponentType<{ ids: string[]; children: (index: number) => ReactNode }>
}

export const BranchList = ({ rows, pickedId, onPick, List }: Props) => {
  return (
    <nav aria-label="上位のタスク">
      <List ids={rows.map((row) => row.id)}>
        {(index) => {
          const row = rows[index]!
          return (
            <button
              aria-pressed={row.id === pickedId}
              onClick={() => onPick(row.id)}
              style={{ display: 'block', width: '100%', textAlign: 'left', paddingLeft: 8 + row.depth * 16 }}
            >
              {row.title} {row.done} / {row.total}
            </button>
          )
        }}
      </List>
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
      <div style={{ height: '100vh', overflow: 'auto' }}>
        <Left />
      </div>
      <div style={{ height: '100vh', overflow: 'auto' }}>
        <Right />
      </div>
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

## 組み立て

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { each } from './library/each'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { cardLookup } from './parts/card-lookup'
import { countBelow } from './parts/count-below'
import { moveBranches } from './parts/move-branches'
import { PickBar } from './parts/PickBar'
import { PickBox } from './parts/PickBox'
import { pickCards } from './parts/pick-cards'
import { pickedRows } from './parts/picked-rows'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'
import { VirtualList } from './parts/VirtualList'
import { WithFooter } from './parts/WithFooter'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

const TARGETS: { id: Status; label: string }[] = [
  { id: 'todo', label: 'これから' },
  { id: 'doing', label: '進行中' },
  { id: 'done', label: '終わった' },
]

export const assemble = (first: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const branch = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranches<Task>, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // カードの選択。パーツの間を通るのは ID だけ
  const { parentOf, neighborsOf } = app.use('カードの位置', cardLookup, { items: tasks.value, columnsOf })
  const cards = app.use('カードの選択', pickCards<Status>, { parentOf, neighborsOf, move })
  const { pickedList } = app.use('選んだカードの行', pickedRows, { items: tasks.value, counts, picked: cards.picked })

  // UI。Board は、カードを囲むコンポーネント（Frame）が何をするかを知らない
  const Rows = app.show('行の一覧', VirtualList, { estimate: 22, overscan: 300 })
  const Cards = app.show('カードの一覧', VirtualList, { estimate: 64, overscan: 300 })
  const Frame = app.show('選べる枠', each(PickBox), { valueOf: cards.markOf, onToggle: cards.toggle })
  const onMove = (id: string, to: Status) => move([id], to)
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: branch.value, onPick: branch.set, List: Rows })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove, List: Cards, Frame })
  const Outside = app.show('外側のボード', Board<Status>, {
    columnsOf,
    onMove,
    rootId: branch.value,
    Inside,
    List: Cards,
    Frame,
  })
  const Bar = app.show('まとめて動かす', PickBar<Status>, {
    rows: pickedList,
    targets: TARGETS,
    onMove: cards.movePicked,
    onRemove: cards.remove,
    onClear: cards.clear,
    List: Rows,
  })
  const Work = app.show('ボードと操作', WithFooter, { Main: Outside, Footer: Bar })
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right: Work })

  return { Screen, diagram: app.diagram }
}
```

`PickBar` の `List` には、サマリーと同じ `VirtualList` を渡しています。何百枚を選んでも、一覧は見えている分だけを描画します。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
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

検証したのは、カードがほかのカードを知らないまま、階層をまたいで選び、まとめて動かせるかです。結果は、**できました。`Board` は6行、`move-branch` は書き直しになりましたが、状態・集計・サマリーのパーツは1文字も直していません**。

`node scripts/try-approach.mjs approaches/028-multi-select /tmp/try` で、このファイルのコードを取り出し、型の確認・下の11のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

次は Chromium（1,280×800、ヘッドレス）で動かした結果です。

### 選択の渡し方を比べる

選択の決まりは同じまま、カードへの渡し方だけを替えて3通り作りました。時間は、チェックボックスのクリックからレイアウトまでの、21回の中央値です。

| | `Board` に選択を渡す | `PickBox` に選択の全部を渡す | `PickBox` が自分の分だけを購読する（この案） |
| --- | --- | --- | --- |
| 1枚を選んだときの `PickBox` のレンダリング（カード37枚） | 37個 | 37個 | 1個 |
| `Board` のレンダリング | 8個 | 0個 | 0個 |
| 時間：12,012件、`VirtualList` でカード37枚 | 3.3ミリ秒 | 1.8ミリ秒 | 1.6ミリ秒 |
| 同じ例で、CPU を4倍スロットリング | 14.6ミリ秒 | 8.8ミリ秒 | 6.2ミリ秒 |
| 時間：3,051件、553枚を全部描画 | 16.5ミリ秒 | 7.3ミリ秒 | 1.7ミリ秒 |
| 共通ライブラリに足すもの | なし | なし | `each.ts`（21行） |
| `Board` が選択を知っているか | 知っている | 知らない | 知らない |

- **差が大きいのは、カードを全部描画するとき。** `VirtualList` があれば、`PickBox` に全部を渡す形とほとんど変わらない。カードが少ないアプリなら、`each.ts` を足さずに、真ん中の形で足りる。
- **上位を選ぶと、描画されている子孫の `PickBox` もレンダリングされる。** 表示が「一緒に動く」に変わるため。`PickBar` と、その一覧も毎回レンダリングされる。

### 選択と範囲

- **不規則な500回の操作で、選択・表示・保存データが、別に計算した正しい結果と全部一致した。** 1,011件の例で、マウスのクリック181回、スペースキー91回（どちらも、およそ半分で Shift を押した）、スクロール、枝の切り替え、一覧から外す、まとめて動かす34回を混ぜた。範囲で選ばれたのは67回。500回のうち457回は、選んだカードのどれかが描画されていない状態だった。
- **Shift + スペースキーでも範囲を選べる。** チェックボックスでスペースキーを押すと `click` になり、`shiftKey` も入っている。キーボード用のコードは書いていない。
- **Shift を押してクリックしても、ページの文字は選択されなかった。**

### まとめて動かす

- **1枚ずつ動かした結果と同じになる。** 不規則な木と選び方の3,000通りで、001 の `move-branch` の計算を1枚ずつ当てはめた結果と一致した（下のテスト）。
- **store の更新も保存も1回で済む。** 12,012件の例で、141枚を動かしてレイアウトが終わるまでの中央値は、まとめて動かすと28ミリ秒、1枚ずつ `move` を呼ぶと2,099ミリ秒だった。1枚ずつでは、保存と集計も141回になる。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { each } from './library/each'
import { derive, state } from './library/value'
import { moveBranches } from './parts/move-branches'
import { PickBox } from './parts/PickBox'
import { pickCards } from './parts/pick-cards'

// jsdom にはレイアウトがない。どの要素も、上端を -scrolled、下端を 800 とし、高さは見積もりのまま使う
let scrolled = 0
beforeEach(() => {
  scrolled = 0
  const observer = class {
    observe = () => {}
    disconnect = () => {}
  }
  vi.stubGlobal('ResizeObserver', observer)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, -scrolled, 0, scrolled + 800))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const memory = () => {
  const kept = new Map<string, string>()
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: vi.fn((k: string, v: string) => void kept.set(k, v)),
  }
}
const open = (tasks = example, storage = memory()) => {
  const { Screen, diagram } = assemble(tasks, storage)
  render(<Screen />)
  return { storage, diagram }
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const box = (title: string) => screen.getByRole<HTMLInputElement>('checkbox', { name: `${title}を選ぶ` })
const pick = (title: string, shiftKey = false) => fireEvent.click(box(title), { shiftKey })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const status = () => screen.getByRole('status').textContent

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(15)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('階層の違うカードを選び、1回の保存でまとめて動かせる', () => {
  const { storage } = open()
  pick('利用者への案内')
  pick('取引先の移行')
  expect(status()).toBe('2枚（作業 2件）を選んでいる')
  press('まとめて終わったへ')
  expect(columnOf('利用者への案内')).toBe('終わった')
  expect(columnOf('取引先の移行')).toBe('終わった')
  expect(columnOf('古いデータの移行')).toBe('進行中')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(storage.setItem).toHaveBeenCalledTimes(1)
})

test('上位を選ぶと、下のカードは一緒に動くものになり、別に選んだ分は数えない', () => {
  open()
  pick('取引先の移行')
  pick('古いデータの移行')
  expect(status()).toBe('1枚（作業 2件）を選んでいる')
  expect([box('取引先の移行').checked, box('取引先の移行').disabled]).toEqual([true, true])
  expect(box('利用者への案内').checked).toBe(false)
  pick('古いデータの移行')
  expect([box('取引先の移行').checked, box('取引先の移行').disabled]).toEqual([false, false])
})

test('枝を替えても選択が残り、画面にないカードも、名前を見て1件ずつ外せる', () => {
  open()
  pick('取引先の移行')
  pick('利用者への案内')
  fireEvent.click(branch(/^受注の受付/))
  expect(screen.queryByRole('article', { name: '取引先の移行' })).toBeNull()
  const bar = within(screen.getByRole('region', { name: '選んだカード' }))
  expect(bar.getByText('受注システムの入れ替え / 古いデータの移行')).toBeTruthy()
  press('取引先の移行を外す')
  press('まとめて終わったへ')
  fireEvent.click(branch(/^受注システムの入れ替え/))
  expect(columnOf('取引先の移行')).toBe('これから')
  expect(columnOf('利用者への案内')).toBe('終わった')
})

const flat: Task[] = [
  { id: 'root', parentId: null, title: '枝', status: 'todo' },
  ...Array.from({ length: 200 }, (_, i): Task => ({ id: `w${i}`, parentId: 'root', title: `作業${i}`, status: 'todo' })),
]

test('Shift を押して選ぶと、描画していないカードも含めて範囲を選び、選び直すと伸び縮みする', () => {
  open(flat)
  pick('作業1')
  scrolled = 190 * 64
  fireEvent.scroll(document)
  expect(screen.queryByRole('article', { name: '作業100' })).toBeNull()
  pick('作業190', true)
  expect(status()).toBe('190枚（作業 190件）を選んでいる')
  pick('作業188', true)
  expect(status()).toBe('188枚（作業 188件）を選んでいる')
  // 外したカードを起点にすると、範囲を外す
  pick('作業185')
  pick('作業187', true)
  expect(status()).toBe('185枚（作業 185件）を選んでいる')
})

test('違う列のカードを Shift で選ぶと、その1枚だけを足す', () => {
  open()
  pick('利用者への案内')
  pick('受注の受付', true)
  expect(status()).toBe('2枚（作業 5件）を選んでいる')
})

test('まとめて動かした結果は、001 の move-branch で1枚ずつ動かした結果と同じ', () => {
  type Item = { id: string; parentId: string | null; status: Task['status'] }
  const STATUSES = ['todo', 'doing', 'done'] as const
  // 001 の move-branch の中身
  const moveOne = (all: Item[], id: string, to: Task['status']) => {
    const parents = new Set(all.map((t) => t.parentId))
    const inside = new Set([id])
    for (const t of all) if (t.parentId !== null && inside.has(t.parentId)) inside.add(t.id)
    const leaves = all.filter((t) => inside.has(t.id) && !parents.has(t.id))
    const keepDone = to === 'doing' && leaves.some((t) => t.status !== 'done')
    const moving = new Set(leaves.filter((t) => !(keepDone && t.status === 'done')).map((t) => t.id))
    return all.map((t) => (moving.has(t.id) ? { ...t, status: to } : t))
  }
  let seed = 1
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  let nested = 0
  for (let round = 0; round < 3000; round++) {
    const all = Array.from({ length: 1 + random(25) }, (_, i): Item => {
      return { id: `t${i}`, parentId: i === 0 ? null : `t${random(i)}`, status: STATUSES[random(3)]! }
    })
    const up = new Map(all.map((t) => [t.id, t.parentId]))
    const items = state(all)
    const save = vi.fn(items.set)
    const { move } = moveBranches({ items: items.value, save })
    const cards = pickCards({ parentOf: state((id: string) => up.get(id) ?? null).value, neighborsOf: state(() => []).value, move })
    const wanted = new Set<string>()
    const above = (id: string): string[] => {
      const parent = up.get(id)
      return parent ? [parent, ...above(parent)] : []
    }
    for (let i = random(8); i >= 0; i--) {
      const id = `t${random(all.length)}`
      if (wanted.has(id) || above(id).some((x) => cards.picked.getState().has(x))) continue
      wanted.add(id)
      cards.toggle(id, false)
    }
    const tops = [...wanted].filter((id) => !above(id).some((x) => wanted.has(x)))
    if (tops.length < wanted.size) nested++
    expect([...cards.picked.getState()].sort()).toEqual([...tops].sort())
    const to = STATUSES[random(3)]!
    cards.movePicked(to)
    expect(save).toHaveBeenCalledTimes(1)
    const expected = tops.reduce((now, id) => moveOne(now, id, to), all)
    expect(items.value.getState()).toEqual(expected)
    // 親子を両方渡しても、いちばん上だけを動かす
    items.set(all)
    move([...wanted], to)
    expect(items.value.getState()).toEqual(expected)
  }
  expect(nested).toBeGreaterThan(300)
})

test('each は、自分の id の値が変わったコンポーネントだけを再レンダリングする', () => {
  const picked = state<string[]>([])
  const seen: string[] = []
  const View = ({ id, value }: { id: string; value: boolean }) => {
    seen.push(`${id} ${value}`)
    return null
  }
  const values = new Map(['a', 'b', 'c'].map((id) => [id, derive([picked.value], (ids) => ids.includes(id))]))
  const One = each(View)
  render(['a', 'b', 'c'].map((id) => <One key={id} id={id} valueOf={(x) => values.get(x)!} />))
  seen.length = 0
  act(() => picked.set(['b']))
  expect(seen).toEqual(['b true'])
})

test('枠のパーツは、共通ライブラリなしで Props を渡すだけで確かめられる', () => {
  const onToggle = vi.fn()
  render(<PickBox id="x" title="作業" value="off" onToggle={onToggle}>中身</PickBox>)
  pick('作業', true)
  expect(onToggle).toHaveBeenCalledWith('x', true)
})

test('つなぎ間違いは、型エラーになる', () => {
  const app = createApp()
  const Frame = ({ children }: { children: ReactNode }) => children
  const numbers = (_: string) => state(1).value
  // @ts-expect-error value の型が違う
  void (() => app.show('枠', each(PickBox), { valueOf: numbers, onToggle: () => {} }))
  // @ts-expect-error valueOf を渡していない
  void (() => <>{[each(PickBox)].map((One) => <One key="a" id="a" title="a" onToggle={() => {}}><Frame>a</Frame></One>)}</>)
  // @ts-expect-error カードの並びを渡していない
  void (() => app.use('選択', pickCards, { parentOf: state(() => null).value, move: () => {} }))
})

test('依存関係の図に、選択とまとめて動かす操作のつながりが出る', () => {
  const { diagram } = open()
  expect(diagram()).toMatch(/-->\|valueOf\|/)
  expect(diagram()).toMatch(/-->\|onMove\|/)
})
```

テストは、守りを1つずつ外すと失敗することも確かめました。上位が選ばれているかを見ない・親子を同時に残す・範囲を起点の時点に戻さない・Shift を伝えない・済んだ作業を残さない・内側の ID を優先する、の6通りです。

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [003 signals](../003-shared-table/README.md) | [025 ドラッグ＆ドロップ](../025-drag-and-drop/README.md) | 028 この案 |
| --- | --- | --- | --- | --- |
| 1回の操作で動かすカード | 1枚 | 1枚 | 1枚 | 何枚でも |
| パーツにまたがる状態 | 選んだ枝だけ | 選んだ枝だけ | ドラッグしている間だけの、つかんだカード | 外すまで残る、選んだカードの ID |
| 購読の細かさ | パーツごと | フィールドごと | パーツごと | 選択だけ、カードごと |

001 の `app.show` でつなぐ形を保ったまま、必要なところだけを 003 のように細かく購読しています。025 の `Draggable` と `PickBox` は、どちらもカードを囲むコンポーネントなので、入れ子にすれば両方を使える見込みです。

**使うとよい場合**：カードをまとめて動かす操作のほか、1つの項目の状態だけがよく変わる一覧（編集中・未読など）。

## 弱い点とオーナーの指摘

弱い点：

- **範囲で選べるのは、同じ列の中だけ。** 別の列や別の階層まで続けて選ぶことはできず、起点が別の列にあることも画面には出ない。
- **まとめて動かした後に、元に戻せない。** 選択は残るので動かし直せるが、動かす前の列がカードごとに違うと戻らない。009 の取り消しと組み合わせる必要がある。
- **選択が残るので、前に選んだ分も一緒に動かすおそれがある。** 下の一覧に件数と名前は出るが、確認は求めない。
- **上位を選ぶと、その中の1枚だけを外せない。** 上位を外して、残りを選び直すことになる。
- **上位のカードには、中の作業が選ばれていることが出ない。** 分かるのは、中のボードを開いたときと、下の一覧だけ。
- **まとめて動かすボタンには、断られる場合の扱いがない。** 010 のような制約を入れると、一部だけが動かせないときにどうするかを決める必要がある。
- **`each` が渡せるのは、`value` という名前の Props 1つだけ。** ID ごとに購読する値を2つ渡すには、1つのオブジェクトにまとめるか、`each` を直す。
- **外したり動かしたりした後のフォーカスは扱っていない。** 一覧の「×」を押すと、そのボタンが消えてフォーカスが失われる。
- **Firefox と Safari、タッチでは動かしていない。** タッチには Shift がないので、範囲では選べない。

オーナーの指摘：まだありません。
