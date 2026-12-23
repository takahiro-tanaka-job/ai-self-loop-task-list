# 019 画面に見えている行とカードだけを描画する

## 狙い

見えている行とカードだけを DOM に置く list virtualization を1つのパーツにまとめ、サマリーとボードの両方に Props で渡すアーキテクチャです。

- **構成**：001 の依存性注入に、一覧を並べるパーツ `VirtualList` を足す。`BranchList` と `Board` は、行やカードの中身を render prop で渡し、並べる仕事を `List` という Props のコンポーネントに任せる
- **状態の持ち方**：タスクと派生状態は 001 と同じ store に、全件を持つ。見えている範囲・測った高さ・フォーカスのある項目は、`VirtualList` のローカル state に置く
- **データフロー**：001 と同じ単方向。それとは別に、スクロールと大きさの変化 → 見えている範囲 → 描画する項目、という流れが `VirtualList` の中だけで閉じる
- **依存の向き**：パーツどうしは import しない。`VirtualList` は項目の ID と件数しか知らず、`BranchList` と `Board` は、どの項目が描画されるかを知らない
- **トレードオフ**：上位のタスクが3,000件あっても、DOM の数は画面の大きさで決まり、開くのも動かすのも速い。一方、描画していない行はブラウザーのページ内検索で見つからず、スクロールバーの長さは見積もりになる

## 全体の形

```mermaid
flowchart LR
  subgraph S["サマリー"]
    BL["BranchList<br/>行の中身"]
  end
  subgraph B["ボード（外側と内側）"]
    BO["Board<br/>列とカードの中身"]
  end
  BL -->|"ids と render prop"| VL["VirtualList<br/>どれを描画するか"]
  BO -->|"ids と render prop"| VL
  E["スクロール・大きさの変化・フォーカス"] --> VL
  VL --> D["見えている項目だけの DOM<br/>＋ 残りの高さの空き"]
```

決まりは4つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. 一覧を並べるパーツは、`ids` と `children`（番号から中身を作る render prop）だけを受け取る。中身のことは何も知らない。
3. フォーカスのある項目と、その前後の1件は、画面の外に出ても DOM に残す。
4. 高さは決め打ちにしない。描画した項目は `ResizeObserver` で測り、まだ描画していない項目だけ見積もりを使う。

`VirtualList` は入れ子にできます。外側のカードの中にある内側のボードも、それぞれの列が、自分の見えている範囲だけを描画します。

## 共通ライブラリ

2ファイル、115行です。どちらも 001 のままで、足したものはありません。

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

10個です。非UI の5個は 001 のまま、UI の3個を直し、2個を足しました。

| パーツ | Props・引数 | 001 からの変更 |
| --- | --- | --- |
| `saved-value` `move-branch` `count-below` `branch-rows` `status-columns` | 001 と同じ | なし |
| `BranchList` 枝の一覧 | `rows` `pickedId` `onPick` `List` | `List` を足し、行を render prop にした（+17 −5） |
| `Board` 列とカード | `rootId` `columnsOf` `onMove` `Inside` `List` | `List` を足し、カードを render prop にした。列の高さをそろえるのをやめた（+13 −6） |
| `TwoPanes` 左右に並べる | `Left` `Right` | 左右を別々にスクロールさせる（+4） |
| `VirtualList` 見えている項目だけを並べる | `ids` `estimate` `overscan` `children` | 新規 |
| `CssList` 全部を並べ、`content-visibility` を付ける | `ids` `estimate` `children` | 新規。比べるために作った |

行数は、字下げだけの変更を除いた数です。

### 足したパーツ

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

- **範囲は 300px（`overscan`）の倍数にそろえます。** 同じ範囲の中のスクロールでは state が変わらず、再レンダリングも起きません。
- **`Item` を別のコンポーネントにしたのは、React Compiler のためです。** スクロールで範囲が変わっても、`children` と番号が同じ項目は、中身を作り直しません。
- **祖先の大きさも監視します。** 上のカードが伸びると、下にある一覧は、自分の大きさが変わらなくても位置がずれるためです。

**`parts/CssList.tsx`**

```tsx
import type { ReactNode } from 'react'

type Props = { ids: string[]; estimate: number; children: (index: number) => ReactNode }

/** 全部の項目を DOM に置き、画面の外のレイアウトと描画だけを、ブラウザーに省かせる。 */
export const CssList = ({ ids, estimate, children }: Props) => {
  return (
    <div role="list">
      {ids.map((id, index) => (
        <div
          key={id}
          role="listitem"
          style={{ display: 'flow-root', contentVisibility: 'auto', containIntrinsicBlockSize: `auto ${estimate}px` }}
        >
          {children(index)}
        </div>
      ))}
    </div>
  )
}
```

`VirtualList` と同じ Props で使えるので、組み立ての1か所を替えるだけで入れ替わります。

### 直したパーツ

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
  /** カードを並べるコンポーネント。どのカードを描画するかは、ここで決まる。 */
  List: ComponentType<{ ids: string[]; children: (index: number) => ReactNode }>
}

export const Board = <Id extends string>({ rootId, columnsOf, onMove, Inside, List }: Props<Id>) => {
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
                <article aria-label={card.title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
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
              )
            }}
          </List>
        </section>
      ))}
    </div>
  )
}
```

`alignItems: 'start'` は、スクロールの位置を保つために要ります（下の「確かめたこと」）。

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

## 組み立て

`VirtualList` を、行用とカード用の2通りに部分適用し、サマリー・外側のボード・内側のボードの3か所に渡します。

**`assemble.ts`**

```ts
import type { ComponentProps, ComponentType } from 'react'
import { createApp } from './library/app'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'
import { VirtualList } from './parts/VirtualList'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']
type ListPart = ComponentType<ComponentProps<typeof VirtualList>>

export const assemble = (first: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>, List: ListPart = VirtualList) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // UI。同じ一覧のパーツを、サマリーの行と、外側と内側のボードのカードの3か所で使う
  const Rows = app.show('行の一覧', List, { estimate: 22, overscan: 300 })
  const Cards = app.show('カードの一覧', List, { estimate: 64, overscan: 300 })
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set, List: Rows })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move, List: Cards })
  const Outside = app.show('外側のボード', Board<Status>, {
    columnsOf,
    onMove: move,
    rootId: picked.value,
    Inside,
    List: Cards,
  })
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right: Outside })

  return { Screen, diagram: app.diagram }
}
```

`diagram()` が、この組み立てから出した図です。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["選んだ枝の保存"]
  p3["枝を動かす"]
  p4["下の件数"]
  p5["枝の行"]
  p6["状態の列"]
  p7["行の一覧"]
  p8["カードの一覧"]
  p9["サマリー"]
  p10["内側のボード"]
  p11["外側のボード"]
  p12["画面"]
  p1 -->|items| p3
  p1 -->|save| p3
  p1 -->|items| p4
  p1 -->|items| p5
  p4 -->|counts| p5
  p1 -->|items| p6
  p4 -->|counts| p6
  p5 -->|rows| p9
  p2 -->|pickedId| p9
  p2 -->|onPick| p9
  p7 -->|List| p9
  p6 -->|columnsOf| p10
  p3 -->|onMove| p10
  p8 -->|List| p10
  p6 -->|columnsOf| p11
  p3 -->|onMove| p11
  p2 -->|rootId| p11
  p10 -->|Inside| p11
  p8 -->|List| p11
  p9 -->|Left| p12
  p11 -->|Right| p12
```

**`main.tsx`** 001 と同じ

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

検証したのは、virtualization を1つのパーツに閉じ込めて、サマリーと入れ子のボードの両方で使えるかです。結果は、**使えました。状態・集計・移動のパーツは、1文字も直していません**。

`node scripts/try-approach.mjs approaches/019-virtual-list /tmp/try` で、このファイルのコードを取り出し、型の確認・下の14のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

次は、作った例を Chromium（1,280×800）で動かした結果です。タスクは12,300件、そのうち上位が3,000件で、開いた枝の下には、外側と内側を合わせてカードが1,245枚あります。枝ごとに深さと件数が違い、名前の長さで行とカードの高さも変わります。

- **抜けがない。** サマリーとボードを上から下までスクロールすると、3,000行と1,245枚が全部、一度は描画された。
- **ふつうのスクロールでは、空白が見えない。** 100px ずつと700px ずつ、それぞれ60回スクロールして、直後の描画を毎回調べたところ、空白は一度も出なかった。CPU を4倍スロットリングしても同じだった。
- **遠くへ一気に飛ぶと、1回だけ空白が描画されることがある。** ボードで不規則に60回飛ぶと6回（スロットリングすると4回）あり、どれも次に調べたときには埋まっていた。サマリーでは出なかった。
- **フォーカスを失わない。** 行にフォーカスを置いたまま30,000px 先へスクロールしても残り、そこから Tab で次の行、Shift+Tab で前の行へ移った。Tab を250回続けて押しても、行を1つも飛ばさなかった。
- **React Compiler が効く。** 5つの UI のパーツが、`VirtualList` の中の `Item` も含めて、全部変換された。

### 速さを比べる

一覧のパーツだけを替えて比べました。「全部を描画」は、`ids` を `map` するだけのものです。単位はミリ秒で、案の順番を逆にして2回測り、2回の値を並べました。「開く」は `assemble` から次の描画の後まで（7回の中央値）、「動かす」は内側のカードを動かすクリックからレイアウトまで（30回の中央値）、「枝を選ぶ」はサマリーのクリックからレイアウトまで（20回の中央値）です。

| | DOM の要素 | 開く | 動かす | 枝を選ぶ |
| --- | --- | --- | --- | --- |
| 上位3,000件 `VirtualList` | 399 | 67.1 / 67.1 | 14.9 / 18.1 | 5.9 / 5.0 |
| 上位3,000件 `CssList` | 13,627 | 138.8 / 142.2 | 35.6 / 35.9 | 21.7 / 26.3 |
| 上位3,000件 全部を描画 | 13,627 | 272.5 / 265.9 | 36.8 / 33.1 | 30.4 / 27.3 |
| 上位300件 `VirtualList` | 396 | 55.8 / 58.6 | 4.0 / 4.8 | 5.0 / 5.4 |
| 上位300件 `CssList` | 2,792 | 67.3 / 70.0 | 8.6 / 7.5 | 6.8 / 7.5 |
| 上位300件 全部を描画 | 2,792 | 81.1 / 79.2 | 9.0 / 7.6 | 10.7 / 10.0 |

- 上位3,000件では、全部を描画するときと比べて、開く時間が約4分の1、動かす時間が約半分になった。
- `CssList` は、開く時間を約半分にしたが、動かす時間は変わらなかった。ブラウザーのレイアウトは省けても、React は全部の行を再レンダリングするため。
- 上位300件（全部で1,331件）では、全部を描画しても、動かす時間は10ミリ秒を超えなかった。**1,000件ほどなら、この案は要らない。**

### `content-visibility` とのほかの違い

| | `VirtualList` | `CssList` |
| --- | --- | --- |
| ページ内検索 | 描画していない行は見つからない | 見つかる |
| 上へスクロールしたときの位置のずれ（ボードで100回） | 0回 | 19回 |
| End キーを1回押したとき | 下の端まで約590px 足りない | 約450px 足りない |
| 直すコード | 一覧のパーツが125行 | 20行 |

ページ内検索は、検索の画面を自動では操作できないので、同じ働きの `window.find()` で確かめました。

作りながら分かったこと：

- **列の高さをそろえると、スクロールの位置がずれた。** 上へスクロールすると、見積もりが実際の高さに置きかわり、その差をブラウザーの scroll anchoring が打ち消す。ところが 001 の `Board` は、grid の既定値で、カードのない列も下まで伸びる。伸びた空の列が基準に選ばれたとみられ、100回のうち50回で、見えているカードが最大467px ずれた。`alignItems: 'start'` を足すと、0回になった。
- **フォーカスのある項目だけを残しても、足りなかった。** Tab の移動先がないと、画面に見えている別の行へ飛ぶ。前後の1件も残した。
- **`blur` で残すのをやめると、早すぎた。** 移動先にフォーカスが届く前に、移動先の行が消えた。`relatedTarget` が同じ一覧の中なら、そのまま残すようにした。どちらも、直す前のコードでテストが失敗することを確かめた。
- **render prop に ID ではなく番号を渡すと、`VirtualList` をジェネリックにせずに済んだ。** 行とカードの型が違っても、同じ `List` の型で渡せる。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { derive, state } from './library/value'
import { Board } from './parts/Board'
import { countBelow } from './parts/count-below'
import { CssList } from './parts/CssList'
import { pickSlots, VirtualList } from './parts/VirtualList'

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
const scrollTo = (top: number) => {
  scrolled = top
  fireEvent.scroll(document)
}

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(10)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('上位のカードを動かすと、下の作業が動き、サマリーの件数も変わる', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  fireEvent.click(screen.getByRole('button', { name: '古いデータの移行を終わったへ' }))
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
})

test('内側のボードで動かしても、外側のカードとサマリーが合う', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  fireEvent.click(screen.getByRole('button', { name: '取引先の移行を終わったへ' }))
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 2')
  expect(columnOf('古いデータの移行')).toBe('進行中')
})

test('選んだ枝にボードが絞られ、作り直しても残っている', () => {
  const storage = memory()
  const first = assemble(example, storage)
  render(<first.Screen />)
  fireEvent.click(branch(/^入力の確認/))
  fireEvent.click(screen.getByRole('button', { name: '与信の照合を進行中へ' }))
  cleanup()
  const second = assemble(example, storage)
  render(<second.Screen />)
  expect(branch(/^入力の確認/).getAttribute('aria-pressed')).toBe('true')
  expect(columnOf('与信の照合')).toBe('進行中')
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
})

test('計算のパーツは、値を1つ渡すだけで確かめられる', () => {
  const items = state([
    { id: 'a', parentId: null, status: 'todo' as const },
    { id: 'b', parentId: 'a', status: 'done' as const },
    { id: 'c', parentId: 'a', status: 'todo' as const },
  ])
  expect(countBelow({ items: items.value }).counts.getState().get('a')).toEqual({ todo: 1, doing: 0, done: 1 })
})

type ListProps = { ids: string[]; children: (index: number) => ReactNode }
const All = ({ ids, children }: ListProps) => ids.map((_, i) => children(i))

test('UI のパーツは、共通ライブラリなしで props を渡すだけで確かめられる', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {}) // All は key を付けない
  const onMove = vi.fn()
  const card = { id: 'x', title: '作業', note: '', upper: false }
  const columns = [
    { id: 'left' as const, label: '左', cards: [card] },
    { id: 'right' as const, label: '右', cards: [] },
  ]
  render(<Board rootId="r" columnsOf={() => columns} onMove={onMove} List={All} />)
  fireEvent.click(screen.getByRole('button', { name: '作業を右へ' }))
  expect(onMove).toHaveBeenCalledWith('x', 'right')
  error.mockRestore()
})

test('同じ元から分かれた2つの値をまた合わせても、食い違った途中の値は出ない', () => {
  const n = state(1)
  const double = derive([n.value], (x) => x * 2)
  const both = derive([n.value, double], (x, y) => [x, y])
  const seen: number[][] = []
  both.subscribe((now) => seen.push(now))
  n.set(2)
  expect(seen).toEqual([[2, 4]])
})

test('一覧のパーツを CssList に替えても、同じ操作ができる', () => {
  const { Screen } = assemble(example, memory(), CssList)
  render(<Screen />)
  fireEvent.click(screen.getByRole('button', { name: '古いデータの移行を終わったへ' }))
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
})

test('見えている範囲の項目を全部選び、描画しない分の高さを空ける', () => {
  let seed = 1
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  for (let round = 0; round < 3000; round++) {
    const ids = Array.from({ length: random(40) }, (_, i) => `i${i}`)
    const sizes = new Map(ids.filter(() => random(3) > 0).map((id) => [id, random(200)]))
    const top = random(4000) - 1000
    const bottom = top + random(900)
    const keep = random(2) ? `i${random(45)}` : null
    const { slots, rest } = pickSlots({ ids, sizes, estimate: 50, top, bottom, keep })
    const chosen = new Map(slots.map((slot) => [slot.index, slot.gap]))
    let start = 0
    let gap = 0
    ids.forEach((id, i) => {
      const size = sizes.get(id) ?? 50
      const near = keep !== null && ids.includes(keep) && Math.abs(i - ids.indexOf(keep)) <= 1
      expect(chosen.has(i)).toBe((start < bottom && start + size > top) || near)
      if (chosen.has(i)) {
        expect(chosen.get(i)).toBe(gap)
        gap = 0
      } else gap += size
      start += size
    })
    expect(rest).toBe(gap)
  }
})

const large: Task[] = [
  { id: 'root', parentId: null, title: '大きい枝', status: 'todo' },
  ...Array.from({ length: 500 }, (_, i): Task[] => [
    { id: `u${i}`, parentId: 'root', title: `上位${i}`, status: 'todo' },
    { id: `w${i}`, parentId: `u${i}`, title: `作業${i}`, status: 'todo' },
  ]).flat(),
]

test('サマリーとボードの両方で、見えている分だけを DOM に置き、端までスクロールできる', () => {
  const { Screen } = assemble(large, memory())
  render(<Screen />)
  const rows = () => within(screen.getByRole('navigation')).getAllByRole('button')
  expect(rows().length).toBeLessThan(60)
  expect(screen.getAllByRole('article').length).toBeLessThan(60)
  expect(screen.queryByRole('article', { name: '上位499' })).toBeNull()
  scrollTo(499 * 64)
  fireEvent.click(screen.getByRole('button', { name: '上位499を終わったへ' }))
  scrollTo(0)
  expect(rows()[0]!.textContent).toBe('大きい枝 1 / 500')
})

test('フォーカスのある行は、画面の外に出ても前後の行と一緒に残り、フォーカスが離れると消える', () => {
  render(
    <VirtualList ids={large.map((t) => t.id)} estimate={20} overscan={100}>
      {(index) => <button>{index}番</button>}
    </VirtualList>,
  )
  const names = () => screen.getAllByRole('button').map((b) => b.textContent)
  const row = screen.getByRole('button', { name: '4番' })
  act(() => row.focus())
  scrollTo(10000)
  expect(document.activeElement).toBe(row)
  expect(names().slice(0, 4)).toEqual(['3番', '4番', '5番', '495番'])
  // 隣に移るとき、focusout の時点で移動先を消さない
  const next = screen.getByRole('button', { name: '5番' })
  fireEvent.blur(row, { relatedTarget: next })
  expect(next.isConnected).toBe(true)
  act(() => next.focus())
  expect(names().slice(0, 4)).toEqual(['4番', '5番', '6番', '495番'])
  act(() => (document.activeElement as HTMLElement).blur())
  expect(names()[0]).toBe('495番')
})

test('支援技術に、描画していない分も含めた件数と位置を伝える', () => {
  const { Screen } = assemble(large, memory())
  render(<Screen />)
  const [, second] = within(screen.getByRole('navigation')).getAllByRole('listitem')
  expect([second!.ariaPosInSet, second!.ariaSetSize]).toEqual(['2', '501'])
})

test('つなぎ間違いは、型エラーになる', () => {
  const app = createApp()
  const words = state(['a'])
  // @ts-expect-error 作業の一覧の引数に、文字の一覧は渡せない
  void (() => app.use('件数', countBelow, { items: words.value }))
  // @ts-expect-error 必須の引数を渡していない
  void (() => app.use('件数', countBelow, {}))
  // @ts-expect-error コンポーネントにない Props
  void (() => app.show('ボード', Board<string>, { onMoved: () => {} }))
  const Open = app.show('ボード', Board<string>, { columnsOf: () => [], List: All })
  // @ts-expect-error カードを並べるコンポーネントを渡し忘れた
  void (() => <Board rootId="r" columnsOf={() => []} onMove={() => {}} />)
  // @ts-expect-error 残した Props（onMove）を渡していない
  void (<Open rootId="r" />)
})

test('依存関係の図が、組み立てからできる', () => {
  const text = assemble(example, memory()).diagram()
  expect(text).toContain('-->|Inside|')
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [003 signals](../003-shared-table/README.md) | [016 部分読み込み](../016-partial-loading/README.md) | 019 この案 |
| --- | --- | --- | --- | --- |
| 減らすもの | なし | 再レンダリングするコンポーネント | 読み込むタスク | DOM の要素と、描画するコンポーネント |
| 画面の外の行とカード | 全部を描画する | 全部を描画する | 開いた枝の分は、全部を描画する | 描画しない |
| 派生状態の計算 | 毎回、全件 | 変わった分だけ | 読み込んだ分だけ | 毎回、全件 |

減らすものが違うので、003 や 016 と組み合わせられる見込みです。UI のパーツが `List` を受け取るだけなので、状態の持ち方とはぶつかりません。

同じことは TanStack Virtual や react-window のようなライブラリでもできます。技術スタックを変えないため、使う分だけを書きました。`List` の Props に合わせたコンポーネントで包めば、差し替えられる見込みです。

## 弱い点とオーナーの指摘

弱い点：

- **ページ内検索で、描画していない行とカードが見つからない。** 名前で探す機能を、アプリの側に作る必要がある。→ A-022（#277）で、探した行までスクロールする方式を試す。
- **Safari 26 以前では、上へスクロールしたときに位置がずれる見込み。** scroll anchoring は Safari 27 から（[Can I use](https://caniuse.com/mdn-css_properties_overflow-anchor)）。Chromium で scroll anchoring を切ると、ボードで100回のうち50回、サマリーで33回ずれた。Safari では動かしていない。
- **スクロールバーの長さと位置が、スクロールするたびに少し変わる。** 内側にボードのあるカードは、見積もりの64px より何倍も高いため。End キーも1回では下の端に届かない。
- **列の背景が、カードのあるところまでしか伸びない。** 列の高さをそろえるのをやめたため。
- **派生状態は、全件を計算し続ける。** 上位3,000件で動かす時間の約15ミリ秒は、見えているカードの数が同じ上位300件より10ミリ秒ほど長い。DOM を減らしても、ここは減らない。→ A-020（#273）
- **スクロールの位置のずれを見落とす場合がある。** 上のカードが縮むのと同時に、別のカードが同じだけ伸びると、祖先の大きさが変わらず、間にある一覧は範囲を計算し直さない。次にスクロールすると直る。コードから分かることで、再現はしていない。
- **印刷すると、見えている分しか出ない見込み。** 確かめていない。
- **スクリーンリーダーでは動かしていない。** 件数と位置は `aria-setsize` と `aria-posinset` で伝えるが、描画していない見出しやボタンの一覧は出せない見込み。
- **jsdom にはレイアウトがないので、位置のずれや空白は単体テストで見つからない。** ブラウザーでのテストが別に要る。

オーナーの指摘：まだありません。
