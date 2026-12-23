# 031 並び順をタスクごとの小数で持ち、列の中で入れかえる

## 狙い

カードの並び順をタスクごとの小数（`rank`）として store に持ち、表示に使う順番は派生状態として計算するアーキテクチャです。

- **構成**：025 の依存性注入とドラッグに、非UI のパーツを2つ足す。`tree-order` は `rank` の順に木を並べ、`place-card` は `rank` を更新する。UI には、カードの間に落とせるようにする `DropSlot` を足す
- **状態の持ち方**：タスクが、同じ親の中での順番を表す `rank` を持つ。保存する配列の順番は変えない。並べた配列は派生状態で、保存しない
- **データフロー**：`↑` `↓` のボタンかドロップ → `place` → 動かしたタスクの `rank` を、前後の中間の値にする → `tree-order` が並べ直す → 件数・サマリー・ボードの派生状態 → Props
- **依存の向き**：パーツどうしは import しない。件数・サマリー・ボードのパーツは、001 のまま、保存した配列の代わりに、並べ終わった配列を引数で受け取る
- **トレードオフ**：1枚の入れかえで変わるタスクは1件で済み、001 と 025 のパーツは `Board` しか直さない。一方、同じ場所へ続けて入れると小数を使い切り、そのときは同じ親の子を全部振り直す。1件の更新ごとに、全件を並べ直す計算も増える

## 全体の形

```mermaid
flowchart LR
  T[("タスクの store<br/>配列の順番は変えない")]
  O["tree-order<br/>rank の順に並べた配列"]
  D["count-below / branch-rows /<br/>status-columns（001 のまま）"]
  B["サマリーとボード"]
  S["DropSlot<br/>カードの前後に落とす"]
  P["place-card<br/>前後の中間の rank を作る"]
  M["move-branch（001 のまま）"]
  T -->|items| O
  O -->|items| D
  D -->|Props| B
  B -->|"Slot で囲む"| S
  B -->|"↑ ↓"| P
  S -->|"onPlace(id, side, target)"| P
  B -->|"列を変える"| M
  P -->|"1件の rank"| T
  M -->|status| T
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. `rank` を比べるのは、同じ親を持つタスクの間だけ。親が違うタスクの `rank` には、意味のある大小がない。
3. 順番を決めるのは `rank` だけで、保存する配列の順番は変えない。このため「親は子より前に並ぶ」という 001 の前提は、保存した配列でも並べた配列でも崩れない。
4. 動かす先は「どのカードのすぐ前か、すぐ後か」で表す。列の中の何番目かは使わない。同じ親の下には、別の列のカードも混ざって並んでいるため。
5. `rank` は列ごとに分けず、タスクに1つだけ持つ。上位のタスクの列は下の作業から決まる派生状態なので、列ごとの順番を保存すると、下の作業が動くたびに直すことになる。

## 共通ライブラリ

2ファイル、115行です。**001 のままで、足したものはありません。**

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

15個です。11個は 025 のまま、`Board` を直し、3個を足しました。

| パーツ | Props・引数 | 変更 |
| --- | --- | --- |
| `saved-value` `move-branch` `count-below` `branch-rows` `status-columns` | 001 と同じ | なし |
| `BranchList` `VirtualList` `TwoPanes` | 019 と同じ | なし |
| `drag-session` `Draggable` `DropZone` | 025 と同じ | なし |
| `Board` 列とカード | 025 の Props と、`onPlace` `Slot` | `↑` `↓` のボタンを足し、カードを `Slot` で囲む（025 から +25 −1） |
| `tree-order` 木を `rank` の順に並べる | `items` | 新規（21行） |
| `place-card` カードの前後へ動かす | `items` `save` | 新規（31行） |
| `DropSlot` カードの前後に落とせるようにする | `id` `group` `from` `dragged` `onPlace` `children` | 新規（42行） |

行数は、字下げだけの変更を除いた数です。

### 足したパーツ

**`parts/tree-order.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; rank: number }

export const treeOrder = <T extends Item>({ items }: { items: Value<T[]> }) => {
  /** 親のすぐ後に子が続き、同じ親の子は rank の小さい順に並ぶ。 */
  const ordered = derive([items], (all) => {
    const children = Map.groupBy(all, (t) => t.parentId)
    for (const siblings of children.values()) siblings.sort((a, b) => a.rank - b.rank)
    const found: T[] = []
    const visit = (parentId: string | null) => {
      for (const t of children.get(parentId) ?? []) {
        found.push(t)
        visit(t.id)
      }
    }
    visit(null)
    return found
  })
  return { ordered }
}
```

並べた配列は、親のすぐ後に子孫が続きます。`branch-rows` は受け取った配列の順に行を作るので、上位のタスクを入れかえると、サマリーでも子ごと動きます。

**`parts/place-card.ts`**

```ts
import type { Value } from '../library/value'

type Item = { id: string; parentId: string | null; rank: number }
type Needs<T extends Item> = { items: Value<T[]>; save: (next: T[]) => void }

export const placeCard = <T extends Item>({ items, save }: Needs<T>) => {
  /** id のカードを、同じ親を持つ target のすぐ前か、すぐ後へ動かす。 */
  const place = (id: string, side: 'before' | 'after', target: string) => {
    const all = items.getState()
    const card = all.find((t) => t.id === id)
    if (!card) return
    const siblings = all.filter((t) => t.parentId === card.parentId).sort((a, b) => a.rank - b.rank)
    const others = siblings.filter((t) => t !== card)
    const found = others.findIndex((t) => t.id === target)
    if (found < 0) return
    const at = side === 'before' ? found : found + 1
    if (siblings[at] === card) return // もうそこにある

    const above = others[at - 1]?.rank ?? -Infinity
    const below = others[at]?.rank ?? Infinity
    const rank = above === -Infinity ? below - 1 : below === Infinity ? above + 1 : (above + below) / 2
    if (above < rank && rank < below) {
      save(all.map((t) => (t === card ? { ...t, rank } : t)))
      return
    }
    // 間の小数がもうない（または同じ rank が並んでいる）ので、同じ親の子を 0 から振り直す
    const ranks = new Map(others.toSpliced(at, 0, card).map((t, i) => [t.id, i]))
    save(all.map((t) => (ranks.has(t.id) ? { ...t, rank: ranks.get(t.id)! } : t)))
  }
  return { place }
}
```

- **ふつうは1件だけが変わります。** 前後の `rank` が 1 と 2 なら、1.5 にします。先頭なら1を引き、末尾なら1を足します。
- **中間の小数がなくなったら、同じ親の子を 0 から振り直します。** `rank` が重なっているときも、同じ処理で直ります。

**`parts/DropSlot.tsx`**

```tsx
import { useState, type ReactNode } from 'react'

type Side = 'before' | 'after'
type Props = {
  id: string
  group: string
  from: string
  dragged: { id: string; group: string; from: string } | null
  onPlace: (id: string, side: Side, target: string) => void
  children: ReactNode
}

export const DropSlot = ({ id, group, from, dragged, onPlace, children }: Props) => {
  const [side, setSide] = useState<Side | null>(null)
  // 受け取るのは、同じボードの同じ列にある、ほかのカードだけ
  const accepts = dragged !== null && dragged.group === group && dragged.from === from && dragged.id !== id
  const line = accepts && side !== null ? `0 ${side === 'before' ? -3 : 3}px #4a7dff` : 'none'
  return (
    <div
      style={{ boxShadow: line }}
      onDragOver={(e) => {
        if (!accepts) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        const box = e.currentTarget.getBoundingClientRect()
        setSide(e.clientY < box.top + box.height / 2 ? 'before' : 'after')
      }}
      onDragLeave={(e) => {
        const inside = e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)
        if (!inside) setSide(null)
      }}
      onDrop={(e) => {
        if (!accepts || side === null) return
        e.preventDefault()
        setSide(null)
        onPlace(dragged.id, side, id)
      }}
    >
      {children}
    </div>
  )
}
```

- **025 の `DropZone` とは、受け取る条件が重ならない。** `DropSlot` が受け取るのは同じ列のカード、`DropZone` が受け取るのは別の列のカードだけです。受け取らないほうは何もせず、イベントがバブリングするので、`DropZone` は直していません。
- **つかんだカードの ID は、025 の `drag-session` の store から Props で受け取ります。** 025 では使っていなかった `id` が、ここで要ります。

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
  /** 同じ列のカード target の、すぐ前かすぐ後へ動かす。 */
  onPlace: (cardId: string, side: 'before' | 'after', target: string) => void
  /** 上位のカードの中に出すもの。渡さなければ何も出ない。 */
  Inside?: ComponentType<{ rootId: string }>
  /** カードを並べるコンポーネント。どのカードを描画するかは、ここで決まる。 */
  List: ComponentType<{ ids: string[]; children: (index: number) => ReactNode }>
  /** カードを囲み、同じ列のカードをその前後に落とせるようにするコンポーネント。 */
  Slot: ComponentType<{ id: string; group: string; from: string; children: ReactNode }>
  /** カードを囲み、つかめるようにするコンポーネント。 */
  Grab: ComponentType<{ id: string; group: string; from: string; children: ReactNode }>
  /** 列を囲み、カードを落とせるようにするコンポーネント。 */
  Drop: ComponentType<{ group: string; to: Id; children: ReactNode }>
}

export const Board = <Id extends string>({ rootId, columnsOf, onMove, onPlace, Inside, List, Slot, Grab, Drop }: Props<Id>) => {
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
                const above = column.cards[index - 1]
                const below = column.cards[index + 1]
                return (
                  <Slot id={card.id} group={rootId} from={column.id}>
                    <Grab id={card.id} group={rootId} from={column.id}>
                      <article aria-label={card.title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
                        {card.title} {card.note}
                        <div>
                          <button
                            aria-label={`${card.title}を上へ`}
                            aria-disabled={!above}
                            style={{ opacity: above ? 1 : 0.3 }}
                            onClick={() => above && onPlace(card.id, 'before', above.id)}
                          >
                            ↑
                          </button>
                          <button
                            aria-label={`${card.title}を下へ`}
                            aria-disabled={!below}
                            style={{ opacity: below ? 1 : 0.3 }}
                            onClick={() => below && onPlace(card.id, 'after', below.id)}
                          >
                            ↓
                          </button>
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
                  </Slot>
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

端のカードのボタンは、`disabled` ではなく `aria-disabled` にしました。`disabled` にすると、キーボードで端まで動かしたときに、フォーカスを受け取れない要素になるためです。

### 025 のままのパーツ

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

025 との違いは、3個のパーツをつなぎ、`count-below`・`branch-rows`・`status-columns` の `items` に、保存した配列の代わりに `ordered` を渡したことです。`move-branch` と `place-card` は、保存した配列を読んで書きます。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { Draggable } from './parts/Draggable'
import { dragSession } from './parts/drag-session'
import { DropSlot } from './parts/DropSlot'
import { DropZone } from './parts/DropZone'
import { moveBranch } from './parts/move-branch'
import { placeCard } from './parts/place-card'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { treeOrder } from './parts/tree-order'
import { TwoPanes } from './parts/TwoPanes'
import { VirtualList } from './parts/VirtualList'

/** rank は、同じ親を持つタスクの中での順番。小さいほうが上。 */
export type Task = { id: string; parentId: string | null; rank: number; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

export const assemble = (first: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { place } = app.use('順番を変える', placeCard<Task>, { items: tasks.value, save: tasks.set })
  const { dragged, start, end, dropOn } = app.use('ドラッグの状態', dragSession<Status>, { move })
  const { ordered } = app.use('木の順番', treeOrder<Task>, { items: tasks.value })
  const { counts } = app.use('下の件数', countBelow, { items: ordered })
  const { rows } = app.use('枝の行', branchRows, { items: ordered, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: ordered, counts })

  // UI。つかむ側（Grab）と落とす側（Slot と Drop）は、互いを知らない
  const Rows = app.show('行の一覧', VirtualList, { estimate: 22, overscan: 300 })
  const Cards = app.show('カードの一覧', VirtualList, { estimate: 64, overscan: 300 })
  const Grab = app.show('つかむ', Draggable, { onStart: start, onEnd: end })
  const Slot = app.show('間に落とす', DropSlot, { dragged, onPlace: place })
  const Drop = app.show('落とす', DropZone<Status>, { dragged, onDrop: dropOn })
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set, List: Rows })
  const Inside = app.show('内側のボード', Board<Status>, {
    columnsOf,
    onMove: move,
    onPlace: place,
    List: Cards,
    Slot,
    Grab,
    Drop,
  })
  const Outside = app.show('外側のボード', Board<Status>, {
    columnsOf,
    onMove: move,
    onPlace: place,
    rootId: picked.value,
    Inside,
    List: Cards,
    Slot,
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
  p4["順番を変える"]
  p5["ドラッグの状態"]
  p6["木の順番"]
  p7["下の件数"]
  p8["枝の行"]
  p9["状態の列"]
  p10["行の一覧"]
  p11["カードの一覧"]
  p12["つかむ"]
  p13["間に落とす"]
  p14["落とす"]
  p15["サマリー"]
  p16["内側のボード"]
  p17["外側のボード"]
  p18["画面"]
  p1 -->|items| p3
  p1 -->|save| p3
  p1 -->|items| p4
  p1 -->|save| p4
  p3 -->|move| p5
  p1 -->|items| p6
  p6 -->|items| p7
  p6 -->|items| p8
  p7 -->|counts| p8
  p6 -->|items| p9
  p7 -->|counts| p9
  p5 -->|onStart| p12
  p5 -->|onEnd| p12
  p5 -->|dragged| p13
  p4 -->|onPlace| p13
  p5 -->|dragged| p14
  p5 -->|onDrop| p14
  p8 -->|rows| p15
  p2 -->|pickedId| p15
  p2 -->|onPick| p15
  p10 -->|List| p15
  p9 -->|columnsOf| p16
  p3 -->|onMove| p16
  p4 -->|onPlace| p16
  p11 -->|List| p16
  p13 -->|Slot| p16
  p12 -->|Grab| p16
  p14 -->|Drop| p16
  p9 -->|columnsOf| p17
  p3 -->|onMove| p17
  p4 -->|onPlace| p17
  p2 -->|rootId| p17
  p16 -->|Inside| p17
  p11 -->|List| p17
  p13 -->|Slot| p17
  p12 -->|Grab| p17
  p14 -->|Drop| p17
  p15 -->|Left| p18
  p17 -->|Right| p18
```

**`main.tsx`** 001 と同じ

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 001 と同じ例のデータに、配列の番号を `rank` として付けたもの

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
  return { id, parentId: above[depth - 1] ?? null, rank: i, title, status: status ?? 'todo' }
})
```

## 確かめたこと

検証したのは、並び順をタスクの項目として持てば、これまでのパーツを直さずに、列の中での入れかえを足せるかです。結果は、**足せました。直したのは `Board` だけで、件数・サマリー・列・移動・ドラッグのパーツは1文字も直していません**。

`node scripts/try-approach.mjs approaches/031-fractional-order /tmp/try` で、このファイルのコードを取り出し、型の確認・下の13のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **順番も件数も崩れない。** 80件の木を10個作り、不規則な入れかえと移動を200回ずつ行った。木の順番・件数とも、別に計算した結果と一致し、保存した配列の順番は変わらなかった。
- **別の列へ動かして戻すと、元の順番に戻る。** `rank` は、列を動かしても変わらないため。
- **小数を使い切っても続けられる。** `rank` が 1 と 2 のカードの間に入れ続けると、52回で小数を使い切った。1,000回続けても振り直しは1回で、振り直した後の 0 と 1 の間には、1,000回以上入れられた。先頭と末尾へ動かし続ける形では、1,000回で1度も振り直さなかった。
- **`rank` のない、001 の保存データも読める。** 配列の順に並び、最初に入れかえたときに、その親の子の全部に `rank` が付く。

次は Chromium（1,280×800、ヘッドレス）で、Playwright のマウスとキーボードで動かした結果です。作った例は1,102件（上位242件）と11,020件（上位2,424件）です。

- **落とす位置を間違えない。** 11件の例と1,102件で、不規則に選んだカードを不規則な位置へ150回ずつ落とした。300回とも、画面の要素から別に計算した正しい state と一致した。そのうち入れかえが145回（外側のボード76回、内側69回）、列の移動が38回、何も起きないのが正しい位置が117回だった。
- **キーボードで続けて動かせる。** `↑` `↓` を Enter で100回押し（3つの例の合計）、フォーカスは一度も失われなかった。
- **速さは、列の移動と同じくらい。** クリックからレイアウトまでの中央値は、1,102件で入れかえが2.9ミリ秒、列の移動が3.0ミリ秒。11,020件では12.6ミリ秒と14.4ミリ秒だった。

### 並び順の持ち方を比べる

`place-card` と `tree-order` だけを替え、4つの持ち方を同じ操作で動かしました。どれも最後の順番は同じになりました。同じ列の中の不規則な入れかえで、値は1回あたりの平均、かっこ内は最大です。保存の量は、023 の `saved-chunks`（256件ずつ）で書いた文字数です。時間は Node.js での中央値です。最後の行は、12枚の列での1,000回の組み合わせを計算したものです。

| | 配列の順番をそのまま使う | 番号を振り直す | 小数の中間（この案） | fractional indexing（文字列） |
| --- | --- | --- | --- | --- |
| 1,102件で、変わるタスク | 15.1件（1,003件） | 2.8件（7件） | 1件（1件） | 1件（1件） |
| 1つの親に500件で、変わるタスク | 165件（495件） | 165件（495件） | 1件（1件） | 1件（1件） |
| 1,102件で、保存の量 | 16.1KB | 18.0KB | 17.5KB | 17.9KB |
| 1つの親に500件で、保存の量 | 22.5KB | 34.6KB | 17.9KB | 18.1KB |
| 11,020件で、入れかえと派生状態の計算 | 5.0ミリ秒 | 7.3ミリ秒 | 5.9ミリ秒 | 7.1ミリ秒 |
| 同じ場所へ1,000回入れたとき | 毎回、全部の子の位置が変わる | 毎回、全部の子の番号が変わる | 0〜1回の振り直し | 16文字までに抑えると12回の振り直し。抑えないと約200文字 |
| 別々のカードを2人が同時に入れかえ、タスクごとに合わせたとき、両方が反映された割合 | 比べられない（順番がタスクの値にない） | 59% | 98% | 98% |

配列の「変わるタスク」は、配列の中の位置が変わった件数です。

- **時間の差は、ほとんどが測定のばらつき。** 番号・小数・文字列は同じように並べ直すので、差が出る理由がない。並べ直しのない配列だけが、少し速いとみられる。
- **この例の大きさなら、保存の量と速さは、選ぶ理由にならない。** 兄弟が20件くらいまでなら、どの持ち方でも、書き直すチャンクは平均でほぼ1つだった。差が出るのは、1つの親に何百件も並ぶときと、タスクごとに変更を送り合うとき。
- **1つのタブだけで使い、タスクごとの保存もしないなら、配列の順番をそのまま使う形でも足りる。** `rank` の項目も並べ直しも要らない。ただし、子孫をまとめて動かす必要がある。カード1件だけを動かすと、上位のタスクどうしの入れかえ300回のうち、サマリーの並びが203回、件数が142回、間違った結果になった。
- **小数と文字列は、確かめた範囲で結果が同じだった。** 小数は共通ライブラリに何も足さずに書けるので、こちらを選んだ。文字列は、間の値を作る関数と等間隔に振る関数（合わせて36行）が要る。長さを抑えなければ振り直しが要らないので、同時に編集する人が多く、振り直しを避けたいときに向く見込み。

作りながら分かったこと：

- **「列の何番目へ」では、行き先が決まらない。** 同じ列で隣り合う2枚の間に、別の列のカードが並んでいることがある。どのカードのすぐ前か後かを渡すと、1つに決まった。
- **下へ動かしたカードも、フォーカスを失わなかった。** DOM の中で要素を動かすとフォーカスは外れるはずだが、100回とも、押したボタンに残っていた。React が、コミットの前後でフォーカスを戻しているとみられる。

**`app.test.tsx`**

```tsx
import { cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { state } from './library/value'
import { Board } from './parts/Board'
import { countBelow } from './parts/count-below'
import { DropSlot } from './parts/DropSlot'
import { moveBranch } from './parts/move-branch'
import { placeCard } from './parts/place-card'
import { statusColumns } from './parts/status-columns'
import { treeOrder } from './parts/tree-order'

// jsdom にはレイアウトがない。どの要素も、上端を 0、下端を 800 とする
beforeEach(() => {
  const observer = class {
    observe = () => {}
    disconnect = () => {}
  }
  vi.stubGlobal('ResizeObserver', observer)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 0, 800))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const card = (title: string) => screen.getByRole('article', { name: title })
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => card(title).closest('section')?.ariaLabel
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
/** サマリーの行の名前を、上から順に返す。 */
const summary = () =>
  within(screen.getByRole('navigation')).getAllByRole('button').map((b) => b.textContent!.split(' ')[0])
/** そのカードと同じ列にあるカードの名前を、上から順に返す。内側のボードのカードは含まない。 */
const sameColumn = (title: string) => {
  const section = card(title).closest('section')!
  return within(section).getAllByRole('article').filter((a) => a.closest('section') === section).map((a) => a.ariaLabel)
}

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(15)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('上位のカードを動かすと、下の作業が動き、サマリーの件数も変わる', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  press('古いデータの移行を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
})

test('ボタンで上位のカードを入れかえると、サマリーは子ごと入れかわり、読み込み直しても残る', () => {
  const storage = memory()
  const { Screen } = assemble(example, storage)
  render(<Screen />)
  press('受注の受付を終わったへ')
  press('古いデータの移行を終わったへ')
  expect(sameColumn('古いデータの移行')).toEqual(['受注の受付', '古いデータの移行'])
  press('古いデータの移行を上へ')
  const after = ['受注システムの入れ替え', '古いデータの移行', '受注の受付', '入力の確認']
  expect(sameColumn('古いデータの移行')).toEqual(['古いデータの移行', '受注の受付'])
  expect(summary()).toEqual(after)
  press('取引先の移行を下へ') // 内側のボード
  expect(sameColumn('取引先の移行')).toEqual(['受注の移行', '取引先の移行'])
  cleanup()
  const again = assemble(example, storage)
  render(<again.Screen />)
  expect(summary()).toEqual(after)
  expect(sameColumn('取引先の移行')).toEqual(['受注の移行', '取引先の移行'])
})

test('列の端のカードのボタンは、押しても何も変えない', () => {
  const storage = memory()
  const { Screen } = assemble(example, storage)
  render(<Screen />)
  const up = screen.getByRole('button', { name: '取引先の移行を上へ' })
  expect(up.ariaDisabled).toBe('true')
  fireEvent.click(up)
  expect(storage.getItem('tasks')).toBeNull()
})

test('rank のない前の案の保存データも、配列の順に並び、入れかえたところから rank が付く', () => {
  const storage = memory()
  storage.setItem('tasks', JSON.stringify(example.map(({ rank: _, ...old }) => old)))
  const { Screen } = assemble(example, storage)
  render(<Screen />)
  expect(summary()).toEqual(['受注システムの入れ替え', '受注の受付', '入力の確認', '古いデータの移行'])
  press('受注の受付を終わったへ')
  press('古いデータの移行を終わったへ')
  press('受注の受付を下へ')
  expect(summary()).toEqual(['受注システムの入れ替え', '古いデータの移行', '受注の受付', '入力の確認'])
})

const dataTransfer = { setData: () => {} }
const grab = (title: string) => fireEvent.dragStart(card(title).parentElement!, { dataTransfer })
/** jsdom には DragEvent がないので、clientY は自分で付ける。 */
const over = (to: Element, clientY: number) => {
  const event = createEvent.dragOver(to, { dataTransfer })
  Object.defineProperty(event, 'clientY', { value: clientY })
  return !fireEvent(to, event)
}

test('カードの上半分に落とすとその前、下半分に落とすとその後に入る', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  grab('古いデータの移行')
  expect(over(card('利用者への案内'), 700)).toBe(true)
  fireEvent.drop(card('利用者への案内'), { dataTransfer })
  expect(sameColumn('利用者への案内')).toEqual(['利用者への案内', '古いデータの移行'])
  fireEvent.dragEnd(card('古いデータの移行').parentElement!)
  grab('古いデータの移行')
  expect(over(card('利用者への案内'), 100)).toBe(true)
  fireEvent.drop(card('利用者への案内'), { dataTransfer })
  expect(sameColumn('利用者への案内')).toEqual(['古いデータの移行', '利用者への案内'])
})

test('別の列のカードに落とすと、順番ではなく列が変わる。ほかのボードのカードと自分には落とせない', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  grab('古いデータの移行')
  expect(over(card('古いデータの移行'), 100)).toBe(false)
  expect(over(card('取引先の移行'), 100)).toBe(false)
  expect(over(card('受注の受付'), 100)).toBe(true) // 025 の DropZone が受け取る
  fireEvent.drop(card('受注の受付'), { dataTransfer })
  expect(sameColumn('受注の受付')).toEqual(['受注の受付', '古いデータの移行'])
})

let seed = 1
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n

/** 深さも件数もばらばらの木。 */
const makeTree = (count: number) =>
  Array.from({ length: count }, (_, i): Task => ({
    id: `n${i}`,
    parentId: i === 0 ? null : `n${random(Math.min(i, 12))}`,
    rank: i,
    title: `作業${i}`,
    status: (['todo', 'doing', 'done'] as const)[random(3)]!,
  }))
const parts = (first: Task[]) => {
  const { value: items, set } = state(first)
  const { ordered } = treeOrder({ items })
  const { counts } = countBelow({ items: ordered })
  const { columnsOf } = statusColumns({ items: ordered, counts })
  return { items, ordered, counts, columnsOf, ...placeCard({ items, save: set }), ...moveBranch({ items, save: set }) }
}
const childrenOf = (all: Task[], parentId: string | null) => all.filter((t) => t.parentId === parentId).map((t) => t.id)

test('入れかえと移動を繰り返しても、木の順番・件数・親子の前後が正しい', () => {
  for (let round = 0; round < 10; round++) {
    const first = makeTree(80)
    const app = parts(first)
    const model = new Map([null, ...first.map((t) => t.id)].map((id) => [id, childrenOf(first, id)]))
    for (let step = 0; step < 200; step++) {
      const before = app.items.getState()
      const picked = before[random(80)]!
      if (random(4) === 0) {
        app.move(picked.id, (['todo', 'doing', 'done'] as const)[random(3)]!)
        continue
      }
      const siblings = model.get(picked.parentId)!
      const target = siblings[random(siblings.length)]!
      const side = random(2) ? 'before' : 'after'
      app.place(picked.id, side, target)
      if (target !== picked.id) {
        const others = siblings.filter((id) => id !== picked.id)
        model.set(picked.parentId, others.toSpliced(others.indexOf(target) + (side === 'before' ? 0 : 1), 0, picked.id))
      }
      const now = app.items.getState()
      expect(now.filter((t, i) => t !== before[i]).length).toBeLessThanOrEqual(1)
    }
    const walk = (id: string | null): string[] => model.get(id)!.flatMap((child) => [child, ...walk(child)])
    expect(app.ordered.getState().map((t) => t.id)).toEqual(walk(null))
    // 保存する配列の順番は変わらない。move-branch の前提（親は子より前）も、そのまま
    expect(app.items.getState().map((t) => t.id)).toEqual(first.map((t) => t.id))
    const all = app.ordered.getState()
    const below = (id: string): Task[] => all.filter((t) => t.parentId === id).flatMap((t) => (childrenOf(all, t.id).length ? below(t.id) : [t]))
    for (const t of all.filter((t) => childrenOf(all, t.id).length)) {
      expect(app.counts.getState().get(t.id)!.done).toBe(below(t.id).filter((x) => x.status === 'done').length)
    }
  }
})

/** 1つの親の下に、作業だけが並ぶ木。rank は 1 から。 */
const flat = (statuses: Task['status'][]): Task[] => [
  { id: 'root', parentId: null, rank: 0, title: '枝', status: 'todo' },
  ...statuses.map((status, i) => ({ id: `c${i}`, parentId: 'root', rank: i + 1, title: `作業${i}`, status })),
]

test('別の列へ動かして戻すと、元の順番に戻る', () => {
  const { columnsOf, move } = parts(flat(['todo', 'todo', 'todo']))
  const todo = () => columnsOf.getState()('root')[0]!.cards.map((c) => c.id)
  move('c1', 'done')
  expect(todo()).toEqual(['c0', 'c2'])
  move('c1', 'todo')
  expect(todo()).toEqual(['c0', 'c1', 'c2'])
})

test('間に別の列のカードがあっても、落とした相手のすぐ隣に入る', () => {
  const { items, ordered, place } = parts(flat(['todo', 'done', 'done', 'todo', 'todo']))
  const ids = () => ordered.getState().slice(1).map((t) => t.id)
  place('c4', 'before', 'c3')
  expect(ids()).toEqual(['c0', 'c1', 'c2', 'c4', 'c3'])
  place('c4', 'after', 'c0')
  expect(ids()).toEqual(['c0', 'c4', 'c1', 'c2', 'c3'])
  // もうそこにあるときは、何も変えない
  const before = items.getState()
  place('c4', 'before', 'c1')
  expect(items.getState()).toBe(before)
})

test('小数を使い切ると、同じ親の子だけを振り直して続ける', () => {
  const app = parts([...flat(['todo', 'todo', 'todo', 'todo']), { id: 'x', parentId: 'c0', rank: 9, title: '孫', status: 'todo' }])
  let spreads = 0
  for (let i = 0; i < 1000; i++) {
    const before = app.items.getState()
    const last = app.ordered.getState().at(-1)!
    app.place(last.id, 'after', 'c0')
    expect(app.ordered.getState().map((t) => t.id).slice(0, 4)).toEqual(['root', 'c0', 'x', last.id])
    if (app.items.getState().filter((t, n) => t !== before[n]).length > 1) spreads++
  }
  expect(spreads).toBe(1)
  expect(app.items.getState().find((t) => t.id === 'x')!.rank).toBe(9)
})

test('同じ rank が並んでいても、間に入れられる', () => {
  const same = flat(['todo', 'todo', 'todo']).map((t) => ({ ...t, rank: 1 }))
  const { ordered, place } = parts(same)
  expect(ordered.getState().map((t) => t.id)).toEqual(['root', 'c0', 'c1', 'c2'])
  place('c2', 'after', 'c0')
  expect(ordered.getState().map((t) => t.id)).toEqual(['root', 'c0', 'c2', 'c1'])
})

type Box = { children: ReactNode }
const Wrap = ({ children }: Box) => children

test('つなぎ間違いは、型エラーになる', () => {
  const app = createApp()
  const { value: items, set: save } = state(example)
  // @ts-expect-error rank のないタスクは並べられない
  void (() => app.use('木の順番', treeOrder, { items: state([{ id: 'a', parentId: null }]).value }))
  // @ts-expect-error 保存する関数を渡し忘れた
  void (() => app.use('順番', placeCard<Task>, { items }))
  const { place } = app.use('順番を変える', placeCard<Task>, { items, save })
  // @ts-expect-error 列の移動の関数を、順番の関数の代わりに渡した
  void (() => app.show('間に落とす', DropSlot, { dragged: null, onPlace: (id: string, to: 'done') => void [id, to] }))
  // @ts-expect-error 間に落とすコンポーネントを渡し忘れた
  void (() => <Board rootId="r" columnsOf={() => []} onMove={() => {}} onPlace={place} List={() => null} Grab={Wrap} Drop={Wrap} />)
})
```

守りを1つずつ外すと、テストが失敗することも確かめました。親子を無視して並べる・上下半分を逆にする・列を見ない・ボードを見ない・自分を除かない・振り直さない・いつも振り直す・親を見ずに並べる・前後を取り違える・同じ位置でも保存する・サマリーを保存した配列から作る・ボードを保存した配列から作る、の12通りです。025 のままのパーツだけを確かめるテスト（`VirtualList` の範囲の計算、ドラッグの中止など）は、025 に載せたので、ここでは省きました。

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [025 ドラッグ＆ドロップ](../025-drag-and-drop/README.md) | [029 branded type](../029-branded-types/README.md) | 031 この案 |
| --- | --- | --- | --- | --- |
| カードの順番 | 配列の順に固定 | 配列の順に固定 | 配列の順に固定 | `rank` で決め、入れかえられる |
| 「親は子より前」を守るもの | 書く人の注意 | 001 と同じ | 並べ直す関数と型 | `tree-order` が、いつもその順で作る |
| ドロップで変わるもの | （ドラッグはない） | 列 | （ドラッグはない） | 同じ列なら順番、別の列なら列 |

## 弱い点とオーナーの指摘

弱い点：

- **別の列の好きな位置へは、1回で落とせない。** 別の列に落とすと、`rank` で決まる位置に入る。列を変えてから、もう一度並べかえる。
- **上位のタスクの入れかえは、同じ親の下だけ。** 別の親へは移せない。違う枝にあるタスクの間で「どちらを先に着手するか」も表せない。
- **順番に、着手の順以外の意味がない。** 前のタスクが終わらないと始められない、という依存関係は表していない。
- **`↑` `↓` は1枚ずつしか動かない。** 長い列の端から端へは、ドラッグするか、何度も押すことになる。
- **2人が同時に同じ場所へ入れると、`rank` が重なる。** 重なったカードは配列の順に並び、次にその間へ入れたときに振り直す。表の98%は、1回ずつの入れかえを合わせた計算で、実際の複数のタブでは試していない。
- **親が見つからないタスクは、画面から消える。** `tree-order` は、根からたどれるタスクだけを並べる。保存データが壊れることに備えるなら、017 の検証と組み合わせる。
- **並びかえた結果を、スクリーンリーダーに知らせていない。** ボタンは押せるが、何番目になったかは伝わらない。
- **Firefox と Safari、タッチ操作では動かしていない。**

オーナーの指摘：まだありません。
