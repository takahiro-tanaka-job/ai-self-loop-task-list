# 025 カードをドラッグ＆ドロップで動かす

## 狙い

つかんでいるカードを Zustand の store に置き、つかむコンポーネントと落とすコンポーネントに Props で渡して、互いを知らないままドラッグ＆ドロップを組み立てるアーキテクチャです。

- **構成**：019 の依存性注入と `VirtualList` に、カードを囲む `Draggable`、列を囲む `DropZone`、状態を持つ `drag-session` を足す。`Board` は、この2つのコンポーネントを `Grab` と `Drop` という Props で受け取る。マウスの動きは、ブラウザーの HTML Drag and Drop API に任せる
- **状態の持ち方**：つかんでいるカードの ID・ボード・列だけを store に持つ。ポインターが上にあるかは、`DropZone` のローカル state。どちらも保存しない。タスクと派生状態は 001 と同じ
- **データフロー**：`dragstart` → コールバック → `drag-session` の store → Props → `DropZone` が落とせるかを決める → `drop` → コールバック → 001 と同じ `move`
- **依存の向き**：パーツどうしは import しない。`Draggable` と `DropZone` は、`Board` が渡す文字列（ボードの ID と列の ID）を比べるだけで、タスクも相手も知らない
- **トレードオフ**：入れ子のボードでも落とす列を正しく決められ、カードの中身は再レンダリングされない。一方、つかんだときの画像や端でのスクロールはブラウザー任せで、同じボードの別の列にしか落とせない

## 全体の形

```mermaid
flowchart LR
  D["Draggable<br/>カードを囲む"] -->|"onStart({ id, group, from })<br/>onEnd()"| S["drag-session<br/>つかんでいるカードの store"]
  S -->|"dragged"| Z["DropZone<br/>列を囲む"]
  Z -->|"onDrop(to)"| S
  S -->|"move(id, to)"| M["move-branch<br/>001 のまま"]
  M --> T["タスクの store"]
  T -->|"派生状態"| B["Board"]
  B -->|"Grab で囲む"| D
  B -->|"Drop で囲む"| Z
```

決まりは4つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. `DropZone` が受け取るのは、同じボード（`group`）の、いまと違う列（`from !== to`）のカードだけ。
3. 受け取れない `DropZone` は、何もしない。イベントはそのまま外側へバブリングし、受け取れる `DropZone` が処理する。
4. ドラッグが終わったら、落としても中止しても、store を `null` に戻す。

2と3で、入れ子のボードが解決します。外側のカードを、ほかのカードの中にある内側の列の上で放しても、内側の `DropZone` は `group` が違うので見送り、その外側の列が受け取ります。逆に、内側のカードを外側の列で放しても、何も起きません。動かせるのは `status` だけで、親は変えないためです。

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

12個です。8個は 001 と 019 のまま、`Board` を直し、3個を足しました。

| パーツ | Props・引数 | 変更 |
| --- | --- | --- |
| `saved-value` `move-branch` `count-below` `branch-rows` `status-columns` | 001 と同じ | なし |
| `BranchList` `VirtualList` `TwoPanes` | 019 と同じ | なし |
| `Board` 列とカード | `rootId` `columnsOf` `onMove` `Inside` `List` `Grab` `Drop` | カードと列を `Grab` と `Drop` で囲む（019 から +10 −2） |
| `drag-session` つかんでいるカードを持つ | `move` | 新規 |
| `Draggable` つかめるようにする | `id` `group` `from` `onStart` `onEnd` `children` | 新規 |
| `DropZone` 落とせるようにする | `group` `to` `dragged` `onDrop` `children` | 新規 |

行数は、字下げだけの変更を除いた数です。

### 足したパーツ

**`parts/drag-session.ts`**

```ts
import { state } from '../library/value'

/** つかんでいるカード。group はカードのあるボード、from はカードのある列。 */
type Dragged = { id: string; group: string; from: string }
type Needs<To> = { move: (id: string, to: To) => void }

export const dragSession = <To>({ move }: Needs<To>) => {
  const { value: dragged, set } = state<Dragged | null>(null)
  const start = (card: Dragged) => set(card)
  const end = () => set(null)
  const dropOn = (to: To) => {
    const card = dragged.getState()
    end()
    if (card) move(card.id, to)
  }
  return { dragged, start, end, dropOn }
}
```

**`parts/Draggable.tsx`**

```tsx
import type { ReactNode } from 'react'

type Props = {
  id: string
  group: string
  from: string
  onStart: (card: { id: string; group: string; from: string }) => void
  onEnd: () => void
  children: ReactNode
}

export const Draggable = ({ id, group, from, onStart, onEnd, children }: Props) => {
  return (
    <div
      draggable
      tabIndex={-1}
      style={{ cursor: 'grab' }}
      onDragStart={(e) => {
        // 内側の Draggable や、選択した文字のドラッグも、ここまでバブリングする
        if (e.target !== e.currentTarget) return
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', id)
        // 途中で DOM から外れると、React の onDragEnd には届かない
        e.currentTarget.addEventListener('dragend', onEnd, { once: true })
        onStart({ id, group, from })
      }}
    >
      {children}
    </div>
  )
}
```

- **`tabIndex={-1}` は、つかんだカードを DOM に残すためです。** マウスで押すとフォーカスが入り、019 の `VirtualList` は、フォーカスのある項目を画面の外に出ても描画し続けます。`VirtualList` は直していません。
- **ボタンは、そのまま残しています。** キーボードでの操作は、これまでと同じボタンで行います。

**`parts/DropZone.tsx`**

```tsx
import { useState, type ReactNode } from 'react'

type Props<To extends string> = {
  group: string
  to: To
  dragged: { group: string; from: string } | null
  onDrop: (to: To) => void
  children: ReactNode
}

export const DropZone = <To extends string>({ group, to, dragged, onDrop, children }: Props<To>) => {
  const [over, setOver] = useState(false)
  const accepts = dragged !== null && dragged.group === group && dragged.from !== to
  return (
    <div
      // ドラッグ中だけ、短い列も下まで伸ばす。伸びた列は scroll anchoring の基準にしない
      style={
        accepts
          ? { alignSelf: 'stretch', overflowAnchor: 'none', background: over ? '#b8d0ff' : '#e3ecff', outline: '2px solid #4a7dff' }
          : {}
      }
      onDragOver={(e) => {
        // 受け取らないときは何もせず、外側の DropZone に任せる
        if (!accepts) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setOver(true)
      }}
      onDragLeave={(e) => {
        const inside = e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)
        if (!inside) setOver(false)
      }}
      onDrop={(e) => {
        if (!accepts) return
        e.preventDefault()
        setOver(false)
        onDrop(to)
      }}
    >
      {children}
    </div>
  )
}
```

- **列の色が変わるのは `DropZone` だけです。** 中の列とカードは `children` で受け取った同じ React 要素なので、React が再レンダリングを飛ばします。

### 直したパーツ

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
  /** カードを囲み、つかめるようにするコンポーネント。 */
  Grab: ComponentType<{ id: string; group: string; from: string; children: ReactNode }>
  /** 列を囲み、カードを落とせるようにするコンポーネント。 */
  Drop: ComponentType<{ group: string; to: Id; children: ReactNode }>
}

export const Board = <Id extends string>({ rootId, columnsOf, onMove, Inside, List, Grab, Drop }: Props<Id>) => {
  const columns = columnsOf(rootId)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8, alignItems: 'start' }}>
      {columns.map((column) => (
        <Drop key={column.id} group={rootId} to={column.id}>
          <section aria-label={column.label} style={{ background: '#eef1f5', padding: 8 }}>
            <h3 style={{ margin: 0, fontSize: 13 }}>
              {column.label} {column.cards.length}
            </h3>
            <List ids={column.cards.map((card) => card.id)}>
              {(index) => {
                const card = column.cards[index]!
                return (
                  <Grab id={card.id} group={rootId} from={column.id}>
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
                  </Grab>
                )
              }}
            </List>
          </section>
        </Drop>
      ))}
    </div>
  )
}
```

### 019 のままのパーツ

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

`assemble.ts` は、019 から比べるための引数を外し、3個のパーツをつなぎました。`Grab` と `Drop` は、store とつながったコンポーネントで、外側と内側のボードに同じものを渡します。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { Draggable } from './parts/Draggable'
import { dragSession } from './parts/drag-session'
import { DropZone } from './parts/DropZone'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'
import { VirtualList } from './parts/VirtualList'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

export const assemble = (first: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { dragged, start, end, dropOn } = app.use('ドラッグの状態', dragSession<Status>, { move })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // UI。つかむ側（Grab）と落とす側（Drop）は、互いを知らない
  const Rows = app.show('行の一覧', VirtualList, { estimate: 22, overscan: 300 })
  const Cards = app.show('カードの一覧', VirtualList, { estimate: 64, overscan: 300 })
  const Grab = app.show('つかむ', Draggable, { onStart: start, onEnd: end })
  const Drop = app.show('落とす', DropZone<Status>, { dragged, onDrop: dropOn })
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set, List: Rows })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move, List: Cards, Grab, Drop })
  const Outside = app.show('外側のボード', Board<Status>, {
    columnsOf,
    onMove: move,
    rootId: picked.value,
    Inside,
    List: Cards,
    Grab,
    Drop,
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
  p4["ドラッグの状態"]
  p5["下の件数"]
  p6["枝の行"]
  p7["状態の列"]
  p8["行の一覧"]
  p9["カードの一覧"]
  p10["つかむ"]
  p11["落とす"]
  p12["サマリー"]
  p13["内側のボード"]
  p14["外側のボード"]
  p15["画面"]
  p1 -->|items| p3
  p1 -->|save| p3
  p3 -->|move| p4
  p1 -->|items| p5
  p1 -->|items| p6
  p5 -->|counts| p6
  p1 -->|items| p7
  p5 -->|counts| p7
  p4 -->|onStart| p10
  p4 -->|onEnd| p10
  p4 -->|dragged| p11
  p4 -->|onDrop| p11
  p6 -->|rows| p12
  p2 -->|pickedId| p12
  p2 -->|onPick| p12
  p8 -->|List| p12
  p7 -->|columnsOf| p13
  p3 -->|onMove| p13
  p9 -->|List| p13
  p10 -->|Grab| p13
  p11 -->|Drop| p13
  p7 -->|columnsOf| p14
  p3 -->|onMove| p14
  p2 -->|rootId| p14
  p13 -->|Inside| p14
  p9 -->|List| p14
  p10 -->|Grab| p14
  p11 -->|Drop| p14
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

検証したのは、カードと列が互いを知らないまま、入れ子のボードでドラッグ＆ドロップを作れるかです。結果は、**作れました。変えたのは `Board` の12行と組み立てだけで、状態・集計・移動のパーツと `VirtualList` は、1文字も直していません**。

`node scripts/try-approach.mjs approaches/025-drag-and-drop /tmp/try` で、このファイルのコードを取り出し、型の確認・下の19のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

次は Chromium（1,280×800、ヘッドレス）で、Playwright のマウス操作で動かした結果です。

- **落とす列を間違えない。** 11件の例と、作った例（888件、上位300件）で、不規則に選んだカードを不規則な位置へ150回ずつ落とした。300回とも、別に計算した正しい state と一致した。そのうち列が変わるのは71回で、残りは、いまの列やボードの外など、動かないのが正しい位置。
- **いちばん内側の列に落とす形では、足りない。** その71回のうち56回は、ポインターのすぐ下にあるのが、ほかのボードの内側の列だった。上位のカードは中にボードを持って大きいので、外側の列のほとんどを内側の列が覆っている。
- **つかんだカードが画面の外へ出ても続けられる。** 作った例（8,878件、上位3,000件）で、ドラッグしたまま15,000px 先へスクロールし、落とす・Esc・ボードの外で放す、を合わせて24回試した。半分は、途中でわざとフォーカスを外し、つかんだ要素を DOM から消した。24回とも正しい結果になり、途中の状態も残らなかった。
- **カードは再レンダリングされない。** ドラッグを始めたときと終わったときは、マウント中の `DropZone` 42個だけがレンダリングされた。別の列に入ったときは1個、同じ列の中で20回動かしたときは0個。`Board`・`VirtualList`・`Draggable` は0個だった。カードを押したときには、フォーカスを記録する `VirtualList` 1個と、その項目5個がレンダリングされる。
- **速い。** 上位3,000件で、イベントからレイアウトまでの中央値は、始めるときが約5ミリ秒、同じ列の上を動く間が約0.2ミリ秒、落としたときが約27ミリ秒。ボタンのクリックは約21ミリ秒だった。
- **ボタンとキーボードも使える。** Enter とクリックで、これまでと同じように動いた。
- **React Compiler が効く。** 6つの UI のパーツと `VirtualList` の `Item` が、全部変換された。

### 作り方を比べる

`Board` と `move-branch` は同じまま、つかむ・落とすパーツだけを替えて、3通り作りました。

| | HTML Drag and Drop ＋ store（この案） | `dataTransfer` だけ | Pointer Events ＋ store |
| --- | --- | --- | --- |
| 足したコード | 91行 | 54行 | 144行 |
| 同じ乱数で選んだ300回の操作で、列が変わった数 | 71 | 15 | 71 |
| 落とせる列を、つかんだときに示す | できる | できない。上に来るまで分からない | できる |
| 短い列にも落とせる | ドラッグ中だけ下まで伸ばす | 列のあるところだけ | ドラッグ中だけ下まで伸ばす |
| つかんだ要素が DOM から消えたときの中止 | 要素に直接付けたリスナーで届く | 持つ状態がない | `window` のイベントなので届く |
| つかんだときの画像・Esc・端でのスクロール | ブラウザーが行う | ブラウザーが行う | 自分で書く（54行） |
| 始めたときのレンダリング | `DropZone` 42個 | 0個 | `DropZone` 42個と、運ぶカード1個 |

- **`dataTransfer` だけの形が15回なのは、列を伸ばせないため。** 間違った列へ動いたことはなかった。この形では、ドラッグが始まったことをほかのコンポーネントが知らず、カードの少ない列は、見出しの高さしかない。また、`dragover` の間は値を読めないので、ボードと列の ID を MIME タイプの名前に入れる必要があった。
- **Pointer Events の形も、動きは同じだった。** 運ぶカードの見た目を自由に変えられるが、クリックとの区別・中止・端でのスクロールを自分で書く。カードに `touch-action: none` が要り、タッチではカードの上からスクロールできなくなる見込み。
- HTML Drag and Drop API ＋ store と Pointer Events ＋ store は、確かめた範囲で動きが同じなので、短いほうの HTML Drag and Drop API を選びました。`drag-session` と `DropZone` の考え方は、Pointer Events でもそのまま使えました。

作りながら分かったこと：

- **列を伸ばすと、スクロールの位置がずれた。** ドラッグ中に上へ100回スクロールすると、22回、カードが最大2,073px ずれた。伸ばした空の列が scroll anchoring の基準に選ばれたとみられる。019 と同じ原因で、伸ばした列に `overflowAnchor: 'none'` を付けると1回になった。ドラッグしていないときも1回あり、同じ回数。
- **React の `onDragEnd` では、中止が届かないことがある。** React はイベントをルートで受け取るので、つかんだ要素が DOM から外れていると、`dragend` がルートまでバブリングしない。フォーカスを外して要素を消すと、列が光ったままになった。つかんだ要素に直接リスナーを付けると直った。
- **「いまの列」を除かないと、放しただけでデータが変わる。** 上位のカードを自分の「進行中」の列に落とすと、`move` が呼ばれ、下の「これから」の作業まで「進行中」になる。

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
import { Draggable } from './parts/Draggable'
import { DropZone } from './parts/DropZone'
import { dragSession } from './parts/drag-session'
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
  expect(Object.keys(files)).toHaveLength(12)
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
const Wrap = ({ children }: { children: ReactNode }) => children
const All = ({ ids, children }: ListProps) => ids.map((_, i) => children(i))

test('UI のパーツは、共通ライブラリなしで props を渡すだけで確かめられる', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {}) // All は key を付けない
  const onMove = vi.fn()
  const card = { id: 'x', title: '作業', note: '', upper: false }
  const columns = [
    { id: 'left' as const, label: '左', cards: [card] },
    { id: 'right' as const, label: '右', cards: [] },
  ]
  render(<Board rootId="r" columnsOf={() => columns} onMove={onMove} List={All} Grab={Wrap} Drop={Wrap} />)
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

const card = (title: string) => screen.getByRole('article', { name: title })
const column = (inside: HTMLElement, name: string) => within(inside).getAllByRole('region', { name })[0]!
const dataTransfer = { setData: () => {} }
/** カードをつかむ。つかめるのは、カードを囲む要素。 */
const grab = (title: string) => fireEvent.dragStart(card(title).parentElement!, { dataTransfer })
/** 落とせる場所なら、dragover の既定の動作が止まる。 */
const canDrop = (to: Element) => !fireEvent.dragOver(to, { dataTransfer })
const drop = (to: Element) => {
  if (canDrop(to)) fireEvent.drop(to, { dataTransfer })
  else fireEvent.dragEnd(document.querySelector('[draggable]')!)
}

test('上位のカードを隣の列へ落とすと、下の作業が動き、サマリーの件数も変わる', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  grab('古いデータの移行')
  drop(card('受注の受付').closest('section')!)
  expect(columnOf('古いデータの移行')).toBe('進行中')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  grab('古いデータの移行')
  drop(screen.getAllByRole('region', { name: '終わった' }).at(-1)!)
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
})

test('ほかのカードの内側の列の上で放しても、つかんだカードのボードの列へ落ちる', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  // 「受注の受付」は外側の「進行中」にあり、その中に内側の「終わった」がある
  const inner = column(card('受注の受付'), '終わった')
  grab('利用者への案内')
  drop(inner)
  expect(columnOf('利用者への案内')).toBe('進行中')
  expect(within(card('受注の受付')).queryByRole('article', { name: '利用者への案内' })).toBeNull()
})

test('ほかのボードの列と、いまの列には落とせない', () => {
  const storage = memory()
  const { Screen } = assemble(example, storage)
  render(<Screen />)
  grab('取引先の移行')
  expect(canDrop(column(card('受注の受付'), '進行中'))).toBe(false)
  expect(canDrop(card('受注の受付'))).toBe(false)
  expect(canDrop(column(card('古いデータの移行'), 'これから'))).toBe(false)
  expect(canDrop(column(card('古いデータの移行'), '進行中'))).toBe(true)
  expect(storage.getItem('tasks')).toBeNull()
})

test('中止すると落とせなくなる。つかんだ要素が DOM から外れていても、中止が届く', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  const to = column(card('古いデータの移行'), '進行中')
  const from = card('取引先の移行').parentElement!
  grab('取引先の移行')
  expect(canDrop(to)).toBe(true)
  from.remove()
  fireEvent.dragEnd(from)
  expect(canDrop(to)).toBe(false)
})

test('カードの外から来たドラッグと、カードの中の文字のドラッグは受け取らない', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  const to = column(card('古いデータの移行'), '進行中')
  expect(canDrop(to)).toBe(false)
  fireEvent.dragStart(card('取引先の移行'), { dataTransfer }) // 囲む要素ではなく、中の要素
  expect(canDrop(to)).toBe(false)
})

test('ドラッグの状態は、DOM なしで確かめられる', () => {
  const move = vi.fn()
  const { dragged, start, end, dropOn } = dragSession<'done'>({ move })
  start({ id: 'a', group: 'r', from: 'todo' })
  dropOn('done')
  expect(move).toHaveBeenCalledWith('a', 'done')
  expect(dragged.getState()).toBeNull()
  start({ id: 'b', group: 'r', from: 'todo' })
  end()
  dropOn('done')
  expect(move).toHaveBeenCalledTimes(1)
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
  const Open = app.show('ボード', Board<string>, { columnsOf: () => [], List: All, Grab: Wrap, Drop: Wrap })
  // @ts-expect-error カードを並べるコンポーネントを渡し忘れた
  void (() => <Board rootId="r" columnsOf={() => []} onMove={() => {}} />)
  // @ts-expect-error 列の種類が違うコールバックは渡せない
  void (() => app.show('落とす', DropZone<string>, { dragged: null, onDrop: (to: 'done') => void to }))
  // @ts-expect-error つかんだときのコールバックを渡し忘れた
  void (() => <Draggable id="a" group="r" from="todo" onEnd={() => {}}>{null}</Draggable>)
  // @ts-expect-error 残した Props（onMove）を渡していない
  void (<Open rootId="r" />)
})

test('依存関係の図が、組み立てからできる', () => {
  const text = assemble(example, memory()).diagram()
  expect(text).toContain('-->|Inside|')
})
```

テストは、守りを1つずつ外すと失敗することも確かめました。`group` を見ない・`from` を見ない・内側の要素のドラッグを無視しない・`dragend` を React で受け取る・受け取れないときにバブリングを止める、の5通りです。

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [019 list virtualization](../019-virtual-list/README.md) | [022 行き先の state](../022-reveal-requests/README.md) | 025 この案 |
| --- | --- | --- | --- | --- |
| カードの動かし方 | ボタン | ボタン | ボタン | ドラッグとボタン |
| パーツにまたがる状態 | 選んだ枝だけ | 選んだ枝だけ | 着くまで残る行き先 | ドラッグしている間だけの、つかんだカード |
| `Board` が知っていること | 列とカード | 並べるコンポーネント | 019 と同じ | 並べる・つかむ・落とすコンポーネント |

同じことは dnd kit や Pragmatic drag and drop のようなライブラリでもできます。技術スタックを変えないため、使う分だけを書きました。`Grab` と `Drop` の Props に合わせて包めば、差し替えられる見込みです。

## 弱い点とオーナーの指摘

弱い点：

- **ほかのボードの列には落とせない。** 親を変える操作は扱っていない。放しても何も起きず、理由も出ない。
- **列の中の順番は変えられない。** 列に落とせるだけで、カードとカードの間には落とせない。タスクに順番の項目がないため。
- **マウスで落とした後、フォーカスが失われる。** 動いたカードは別の列でマウントし直される。019 のボタンと同じで、022 の行き先と組み合わせれば移せる見込み。
- **スクリーンリーダーには、ドラッグできることも、落とした結果も伝えていない。** ボタンが代わりになる。
- **つかんだときの画像が大きい見込み。** `Draggable` は内側のボードごと囲むので、上位のカードでは画像も大きくなる。ヘッドレスのブラウザーでは画像を見られず、確かめていない。
- **ドラッグ中のスクロールは、コードから動かして確かめた。** ホイールや、画面の端での自動スクロールが、実際のマウスでどう動くかは見ていない。
- **タッチでは動かしていない。** HTML Drag and Drop API は、iOS の Safari では15から、Android の Chrome でも使えるが、Android の Firefox では使えない（[Can I use](https://caniuse.com/dragndrop)）。使えなくても、ボタンで動かせる。
- **Firefox と Safari では動かしていない。** つかんだカードを DOM に残す仕組みは、マウスで押すとフォーカスが入ることに頼っている。フォーカスが入らなくても、落とすことと中止はできる見込み。
- **つかんでいる間にほかからタスクが変わる場合は、試していない。** 別のタブからの更新などで、つかんだカードの列が変わっても、`from` はつかんだときのまま。

オーナーの指摘：まだありません。
