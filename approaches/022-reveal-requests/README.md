# 022 スクロールとフォーカスの行き先を state に入れ、着いたら消す

## 狙い

「このカードまでスクロールしてフォーカスを移す」という1回だけの動作を、メソッドの呼び出しではなく、行き先を持つ state として Props で渡し、着いたコンポーネントがコールバックで消すアーキテクチャです。

- **構成**：001 の依存性注入と 019 の `VirtualList` に、行き先を持つ `go-to`、行き先を決める `show-task`、名前で探す `SearchBox` を足す。行き先を受け取るのは `VirtualList` だけ
- **状態の持ち方**：行き先は、外側から順に並べた ID の配列（`path`）で、Zustand の store に置く。着いたら `null` に戻し、保存はしない。タスクと派生状態は 001 と同じ
- **データフロー**：検索やカードの移動 → `show-task` が枝を選び、行き先を入れる → `VirtualList` がその項目を描画し、スクロールしてフォーカスを移す → `onReached` で行き先を消す
- **依存の向き**：パーツどうしは import しない。頼む側は、だれが動くかを知らない。`VirtualList` は、だれが頼んだかも、ID が何を指すかも知らない
- **トレードオフ**：別の枝・描画していないカード・後から表示されるボードにも届き、`BranchList` と `Board` は直さずに済む。一方、着くまで行き先が残るので、着かなかった行き先が後から効くことがある

## 全体の形

```mermaid
flowchart LR
  SB["SearchBox<br/>名前で探す"] -->|"onChoose(id)"| ST["show-task<br/>枝を選び、path を作る"]
  FM["follow-move<br/>キーボードで動かした後"] -->|"show(id)"| ST
  ST -->|"pick(枝)"| P["選んだ枝の store"]
  ST -->|"go(path)"| G["go-to<br/>行き先の store"]
  G -->|"request"| VL["VirtualList<br/>描画・スクロール・フォーカス"]
  VL -->|"onReached(request)"| G
```

決まりは4つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. 行き先は `{ path, focus }` というオブジェクトで、頼むたびに新しく作る。同じタスクを続けて頼んでも、参照が変わるので Effect がもう一度動く。
3. `path` の途中の項目は、描画するだけ。スクロールしてフォーカスを移すのは、最後の項目だけ。
4. 着いたら、受け取った行き先を `onReached` に渡して返す。いまの行き先と同じときだけ `null` にする。

`path` が `[受注システムの入れ替え, 古いデータの移行, 受注の移行]` なら、外側のボードの一覧は「古いデータの移行」を描画し、その中にできた内側のボードの一覧が「受注の移行」へ移ります。どちらの一覧も、自分の `ids` に入っているかを見るだけです。

## 共通ライブラリ

2ファイル、115行です。どちらも 001 のままで、足したものはありません。行き先も、001 の `state` で作ったふつうの値です。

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

14個です。7個は 001 と 019 のまま、2個を直し、5個を足しました。

| パーツ | Props・引数 | 変更 |
| --- | --- | --- |
| `saved-value` `move-branch` `count-below` `branch-rows` `status-columns` | 001 と同じ | なし |
| `BranchList` `Board` | 019 と同じ | なし |
| `VirtualList` 見えている項目だけを並べる | `ids` `estimate` `overscan` `request` `onReached` `children` | 行き先を受け取る（019 から +47 −9） |
| `TwoPanes` 左右に並べる | `Top` `Left` `Right` | 左の上に検索を置く（019 から +7 −2） |
| `go-to` 行き先を持つ | なし | 新規 |
| `show-task` タスクのある枝を選び、行き先を決める | `items` `rootId` `pick` `levels` `goRow` `goCard` | 新規 |
| `follow-move` キーボードで動かしたカードを追う | `move` `show` `byKeyboard` | 新規 |
| `find-by-name` 名前で探す | `items` | 新規 |
| `SearchBox` 検索欄と結果 | `find` `onChoose` `limit` | 新規 |

行数は、字下げだけの変更を除いた数です。

### 足したパーツ

**`parts/go-to.ts`**

```ts
import { state } from '../library/value'

/** 行き先。path は、外側から順に並べた項目の ID で、最後が行き先。 */
type Request = { path: string[]; focus: boolean }

export const goTo = () => {
  const { value: request, set } = state<Request | null>(null)
  const go = (path: string[], focus: boolean) => set({ path, focus })
  // 着く前に次の行き先に替わっていたら、消さない
  const done = (reached: Request) => {
    if (request.getState() === reached) set(null)
  }
  return { request, go, done }
}
```

**`parts/show-task.ts`**

```ts
import type { Value } from '../library/value'

type Item = { id: string; parentId: string | null }
type Go = (path: string[], focus: boolean) => void
type Needs = {
  items: Value<Item[]>
  rootId: Value<string>
  pick: (id: string) => void
  /** ボードに出ている階層の数。 */
  levels: number
  goRow: Go
  goCard: Go
}

export const showTask = ({ items, rootId, pick, levels, goRow, goCard }: Needs) => {
  const show = (id: string) => {
    const byId = new Map(items.getState().map((t) => [t.id, t]))
    const path: string[] = []
    for (let t = byId.get(id); t; t = byId.get(t.parentId ?? '')) path.unshift(t.id)
    if (path.length === 0) return
    const root = path.indexOf(rootId.getState())
    const depth = path.length - 1 - root
    const onBoard = root >= 0 && depth >= 1 && depth <= levels
    // いちばん上のタスクには親がなく、カードにならないので、サマリーの行へ行く
    const branch = onBoard ? path[root]! : (path.at(-2) ?? id)
    if (!onBoard) pick(branch)
    goRow([branch], branch === id)
    if (branch !== id) goCard(path, true)
  }
  return { show }
}
```

サマリーの行とカードは、同じタスクでも別の要素なので、行き先を2つに分けました。`go-to` を2回使っています。

**`parts/follow-move.ts`**

```ts
type Needs<Status> = {
  move: (id: string, to: Status) => void
  show: (id: string) => void
  /** いまの操作がキーボードなら true。 */
  byKeyboard: () => boolean
}

export const followMove = <Status>({ move, show, byKeyboard }: Needs<Status>) => {
  const moveAndFollow = (id: string, to: Status) => {
    // 動かすと、押したボタンが DOM から消えるので、先に調べる
    const follow = byKeyboard()
    move(id, to)
    if (follow) show(id)
  }
  return { moveAndFollow }
}
```

**`parts/find-by-name.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }

export const findByName = ({ items }: { items: Value<Item[]> }) => {
  const find = derive([items], (all) => {
    const titles = new Map<string | null, string>(all.map((t) => [t.id, t.title]))
    return (text: string) =>
      all
        .filter((t) => t.title.includes(text))
        .map((t) => ({ id: t.id, title: t.title, above: titles.get(t.parentId) ?? '' }))
  })
  return { find }
}
```

**`parts/SearchBox.tsx`**

```tsx
import { useState } from 'react'

type Hit = { id: string; title: string; above: string }
type Props = { find: (text: string) => Hit[]; onChoose: (id: string) => void; limit: number }

export const SearchBox = ({ find, onChoose, limit }: Props) => {
  const [text, setText] = useState('')
  const hits = text === '' ? [] : find(text)
  return (
    <search>
      <input type="search" aria-label="名前で探す" placeholder="名前で探す" value={text} onChange={(e) => setText(e.target.value)} />
      {text !== '' && <div role="status">{hits.length}件</div>}
      {hits.slice(0, limit).map((hit) => (
        <button key={hit.id} onClick={() => onChoose(hit.id)} style={{ display: 'block', width: '100%', textAlign: 'left' }}>
          {hit.title} <small>{hit.above}</small>
        </button>
      ))}
    </search>
  )
}
```

### 直したパーツ

**`parts/VirtualList.tsx`**

```tsx
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/** 行き先。path のうち、この一覧にある項目を描画し、最後の項目があれば、そこへスクロールする。 */
type Request = { path: string[]; focus: boolean }
type Props = {
  ids: string[]
  /** まだ描画していない項目の高さの見積もり（px）。描画した項目は、測った高さを使う。 */
  estimate: number
  /** 見えている範囲の前後に、余分に描画しておく高さ（px）。 */
  overscan: number
  request: Request | null
  /** 行き先に着いたことを知らせる。 */
  onReached: (request: Request) => void
  children: (index: number) => ReactNode
}

type Layout = { ids: string[]; sizes: Map<string, number>; estimate: number; top: number; bottom: number; keep: string[] }
/** 描画する項目と、その直前に空けておく高さ。 */
type Slot = { index: number; gap: number }

/** top から bottom までに重なる項目と、keep の項目とその前後を選ぶ。残りは高さだけにする。 */
export const pickSlots = ({ ids, sizes, estimate, top, bottom, keep }: Layout): { slots: Slot[]; rest: number } => {
  const kept = keep.map((id) => ids.indexOf(id)).filter((index) => index >= 0)
  const slots: Slot[] = []
  let start = 0
  let gap = 0
  ids.forEach((id, index) => {
    const size = sizes.get(id) ?? estimate
    const visible = start < bottom && start + size > top
    if (visible || kept.some((k) => Math.abs(index - k) <= 1)) {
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
  /** この項目が行き先のときだけ渡される。 */
  request: Request | null
  onReached: (request: Request) => void
}

const Item = ({ id, index, count, children, onSize, onFocused, request, onReached }: ItemProps) => {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => onSize(id, entry!.borderBoxSize[0]!.blockSize))
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [id, onSize])
  useLayoutEffect(() => {
    if (!request) return
    const item = box.current!
    if (request.focus) item.focus({ preventScroll: true, focusVisible: true })
    // 見積もりが測った高さに替わると、位置がずれる。続けて2フレーム動かなくなるまで合わせる
    let before = NaN
    let still = 0
    let frame = 0
    const settle = () => {
      // 画面より高い項目は、'nearest' だと上端が隠れたままになることがある
      item.scrollIntoView({ block: item.offsetHeight > innerHeight ? 'start' : 'nearest' })
      const { top } = item.getBoundingClientRect()
      still = Math.abs(top - before) < 1 ? still + 1 : 0
      before = top
      if (still === 2) onReached(request)
      else frame = requestAnimationFrame(settle)
    }
    settle()
    return () => cancelAnimationFrame(frame)
  }, [request, onReached])
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="listitem"
      aria-setsize={count}
      aria-posinset={index + 1}
      style={{ display: 'flow-root', scrollMarginBlock: 24 }}
      onFocus={() => onFocused(id)}
    >
      {children(index)}
    </div>
  )
}

/** 見えている項目だけを描画する。スクロールするのは、祖先の要素でもページ全体でもよい。 */
export const VirtualList = ({ ids, estimate, overscan, request, onReached, children }: Props) => {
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

  const { slots, rest } = pickSlots({ ids, sizes, estimate, top, bottom, keep: [...(request?.path ?? []), ...(keep === null ? [] : [keep])] })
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
          <Item
            key={id}
            id={id}
            index={index}
            count={ids.length}
            onSize={onSize}
            onFocused={setKeep}
            request={request?.path.at(-1) === id ? request : null}
            onReached={onReached}
          >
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

- **行き先の項目は、フォーカスのある項目と同じ仕組みで描画します。** 019 の `keep` を配列にしただけで、画面の外にあっても、頼まれたときのレンダリングで DOM に出ます。
- **Effect は `Item` に置きました。** 行き先の項目がまだなければ、何も起きず、行き先は残ります。後からマウントされると、そのときに Effect が動きます。
- **Strict Mode で Effect が2回動いても、結果は同じです。** 同じ項目にフォーカスを移し、同じ位置へスクロールするだけで、1回目の `requestAnimationFrame` は cleanup で取り消します。

**`parts/TwoPanes.tsx`**

```tsx
import type { ComponentType } from 'react'

type Props = { Top: ComponentType; Left: ComponentType; Right: ComponentType }

export const TwoPanes = ({ Top, Left, Right }: Props) => {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
      <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
        <Top />
        <div style={{ flex: 1, overflow: 'auto' }}>
          <Left />
        </div>
      </div>
      <div style={{ height: '100vh', overflow: 'auto' }}>
        <Right />
      </div>
    </div>
  )
}
```

### 019 のままのパーツ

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

行き先は、サマリーとボードを通さず、`VirtualList` に直接渡します。`Rows` と `Cards` は、すでに行き先とつながったコンポーネントです。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { findByName } from './parts/find-by-name'
import { followMove } from './parts/follow-move'
import { goTo } from './parts/go-to'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'
import { SearchBox } from './parts/SearchBox'
import { showTask } from './parts/show-task'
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
  const row = app.use('行の行き先', goTo, {})
  const card = app.use('カードの行き先', goTo, {})

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })
  const { find } = app.use('名前で探す', findByName, { items: tasks.value })
  const { show } = app.use('タスクを見せる', showTask, {
    items: tasks.value,
    rootId: picked.value,
    pick: picked.set,
    levels: 2,
    goRow: row.go,
    goCard: card.go,
  })
  const { moveAndFollow } = app.use('動かして追う', followMove<Status>, {
    move,
    show,
    byKeyboard: () => document.activeElement?.matches(':focus-visible') ?? false,
  })

  // UI。行き先は一覧のパーツにだけ渡し、サマリーとボードには渡さない
  const Rows = app.show('行の一覧', VirtualList, {
    estimate: 22,
    overscan: 300,
    request: row.request,
    onReached: row.done,
  })
  const Cards = app.show('カードの一覧', VirtualList, {
    estimate: 64,
    overscan: 300,
    request: card.request,
    onReached: card.done,
  })
  const Search = app.show('検索', SearchBox, { find, onChoose: show, limit: 8 })
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set, List: Rows })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: moveAndFollow, List: Cards })
  const Outside = app.show('外側のボード', Board<Status>, {
    columnsOf,
    onMove: moveAndFollow,
    rootId: picked.value,
    Inside,
    List: Cards,
  })
  const Screen = app.show('画面', TwoPanes, { Top: Search, Left: Summary, Right: Outside })

  return { Screen, diagram: app.diagram }
}
```

`diagram()` が、この組み立てから出した図です。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["選んだ枝の保存"]
  p3["行の行き先"]
  p4["カードの行き先"]
  p5["枝を動かす"]
  p6["下の件数"]
  p7["枝の行"]
  p8["状態の列"]
  p9["名前で探す"]
  p10["タスクを見せる"]
  p11["動かして追う"]
  p12["行の一覧"]
  p13["カードの一覧"]
  p14["検索"]
  p15["サマリー"]
  p16["内側のボード"]
  p17["外側のボード"]
  p18["画面"]
  p1 -->|items| p5
  p1 -->|save| p5
  p1 -->|items| p6
  p1 -->|items| p7
  p6 -->|counts| p7
  p1 -->|items| p8
  p6 -->|counts| p8
  p1 -->|items| p9
  p1 -->|items| p10
  p2 -->|rootId| p10
  p2 -->|pick| p10
  p3 -->|goRow| p10
  p4 -->|goCard| p10
  p5 -->|move| p11
  p10 -->|show| p11
  p3 -->|request| p12
  p3 -->|onReached| p12
  p4 -->|request| p13
  p4 -->|onReached| p13
  p9 -->|find| p14
  p10 -->|onChoose| p14
  p7 -->|rows| p15
  p2 -->|pickedId| p15
  p2 -->|onPick| p15
  p12 -->|List| p15
  p8 -->|columnsOf| p16
  p11 -->|onMove| p16
  p13 -->|List| p16
  p8 -->|columnsOf| p17
  p11 -->|onMove| p17
  p2 -->|rootId| p17
  p16 -->|Inside| p17
  p13 -->|List| p17
  p14 -->|Top| p18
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

検証したのは、1回だけの動作を state と Props で頼めるかです。結果は、**頼めました。`BranchList` と `Board` は、1文字も直していません**。

`node scripts/try-approach.mjs approaches/022-reveal-requests /tmp/try` で、このファイルのコードを取り出し、型の確認・下の19のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

次は Chromium（1,280×800）で、Vite の開発サーバーで動かした結果です。作った例は12,959件で、そのうち上位が3,000件です。

- **離れたタスクにも届く。** 100件を不規則に選び、名前で探して移った後、別の場所へスクロールしてから、もう一度同じ結果を押した。200回とも、そのカードにフォーカスが移り、カードの上端が画面の中にあり、サマリーの行も見えていた。クリックから位置が止まるまでは、中央値36ミリ秒、最大56ミリ秒。
- **遅い CPU でも同じ。** 4倍のスロットリングで80回移り、外れは0回。中央値80ミリ秒、最大237ミリ秒。
- **Strict Mode でも同じ。** 80回移り、外れは0回だった。
- **キーボードで動かすと、フォーカスが付いていく。** 「受注の移行」を「終わった」へ動かすと、親の「古いデータの移行」も「これから」から「進行中」の列へ移る。それでもフォーカスは「受注の移行」のカードにあり、次の Tab でそのカードのボタンへ進んだ。019 では、フォーカスが `body` に戻る。
- **マウスで動かしたときは、019 と同じ。** スクロールの位置は、動かした後も 019 と同じ値だった。
- **React Compiler が効く。** 5つの UI のパーツと `Item` が、全部変換された。

### 頼み方を比べる

同じアプリを、頼み方だけ替えて4通り作りました。「`ref`」は、`useImperativeHandle` で作った `reveal(path)` を、ボードが列と内側のボードへ順に呼び渡す形です。「登録」は、マウント中の一覧が `reveal` を登録し、頼む側が順に呼ぶ形です。どちらも、先に枝を描画しておくために `flushSync` を使います。

| | 行き先を state に入れ、着いたら消す（この案） | 行き先の ID を state に入れたままにする | `ref` | コールバックを登録する |
| --- | --- | --- | --- | --- |
| 同じタスクを続けて2回 | 動く | **2回目は動かない**（100回とも） | 動く | 動く |
| 別の枝・描画していないカード（100件×2回） | 外れ0 | 1回目は外れ0 | 外れ0 | 外れ0 |
| 内側のボードが0.5秒遅れて表示される（`lazy`） | 届く | 届く | **届かない** | **届かない** |
| 枝を離れて、また開く | 何も起きない | **フォーカスを奪う** | 何も起きない | 何も起きない |
| Strict Mode | 同じ結果 | 同じ結果 | 同じ結果 | 同じ結果 |
| `VirtualList` の変更 | +47 −9 | +47 −9 | +57 −10 | +57 −9 |
| `BranchList` と `Board` の変更 | なし | なし | +25 −10 | なし |

- **ID だけを残す形は、2つの場面で壊れた。** 同じ値を入れても再レンダリングは起きず、消さないので、コンポーネントがマウントし直されるたびに動く。
- **`ref` と登録は、頼んだ瞬間にマウントされているものにしか届かない。** すべてを同期で描画するこのアプリでは困らないが、画面の一部を後から読み込むと落ちる。
- **`ref` は、間のコンポーネントを全部直す。** `Board` が、列と内側のボードの `ref` を集めて、呼び渡す役目を持つことになる。

作りながら分かったこと：

- **1回のスクロールでは、4分の1が外れた。** `scrollIntoView` を1回だけにすると、200回のうち50回で、カードかサマリーの行が画面に入っていなかった。019 は、描画していない項目の高さを見積もるので、着いた後に測った高さへ替わり、位置がずれる。続けて2フレーム動かなくなるまで合わせ直すと、0回になった。
- **画面より高いカードは、`block: 'nearest'` では上端が隠れた。** 画面を覆っているカードは「もう見えている」と扱われ、スクロールしない。200回のうち2回あり、高いカードだけ `'start'` にして直した。
- **キーボードかどうかは、動かす前に調べる。** 動かした後では、押したボタンが DOM にない。
- **フォーカスは、カードの中のボタンではなく、カードを囲む項目に移した。** `VirtualList` は中身を知らないため。`tabIndex` は、いつも `-1` にしてある。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { derive, state } from './library/value'
import { Board } from './parts/Board'
import { countBelow } from './parts/count-below'
import { followMove } from './parts/follow-move'
import { goTo } from './parts/go-to'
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
  Element.prototype.scrollIntoView = vi.fn()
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
  expect(Object.keys(files)).toHaveLength(14)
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

test('見えている範囲の項目を全部選び、描画しない分の高さを空ける', () => {
  let seed = 1
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  for (let round = 0; round < 3000; round++) {
    const ids = Array.from({ length: random(40) }, (_, i) => `i${i}`)
    const sizes = new Map(ids.filter(() => random(3) > 0).map((id) => [id, random(200)]))
    const top = random(4000) - 1000
    const bottom = top + random(900)
    const keep = Array.from({ length: random(3) }, () => `i${random(45)}`)
    const { slots, rest } = pickSlots({ ids, sizes, estimate: 50, top, bottom, keep })
    const chosen = new Map(slots.map((slot) => [slot.index, slot.gap]))
    let start = 0
    let gap = 0
    ids.forEach((id, i) => {
      const size = sizes.get(id) ?? 50
      const near = keep.some((k) => ids.includes(k) && Math.abs(i - ids.indexOf(k)) <= 1)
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
    <VirtualList ids={large.map((t) => t.id)} estimate={20} overscan={100} request={null} onReached={() => {}}>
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

const search = (title: string) => {
  const box = screen.getByRole('searchbox')
  fireEvent.change(box, { target: { value: title } })
  return within(box.parentElement!).getAllByRole('button')[0]!
}
/** フォーカスが、カードを囲む項目にあるとき、そのカードの名前。 */
const focusedCard = () => document.activeElement?.querySelector(':scope > article')?.ariaLabel

test('描画していないカードを名前で探すと、フォーカスが移り、行き先は消える。続けて2回でも動く', async () => {
  const { Screen } = assemble(large, memory())
  render(<Screen />)
  // 上位400の子なので、いまの枝では内側のボードにある
  expect(screen.queryByRole('article', { name: '作業400' })).toBeNull()
  const hit = search('作業400')
  fireEvent.click(hit)
  expect(focusedCard()).toBe('作業400')
  act(() => hit.focus())
  // 着いたら行き先が消え、フォーカスのない行き先のカードは描画されなくなる
  await waitFor(() => expect(screen.queryByRole('article', { name: '作業400' })).toBeNull())
  fireEvent.click(hit)
  expect(focusedCard()).toBe('作業400')
})

test('別の枝にあるタスクを探すと、その枝を選んでから移る。開き直しても、もう一度は移らない', async () => {
  const { Screen } = assemble(example, memory())
  render(
    <StrictMode>
      <Screen />
    </StrictMode>,
  )
  fireEvent.click(branch(/^古いデータの移行/))
  fireEvent.click(search('与信の照合'))
  expect(branch(/^入力の確認/).getAttribute('aria-pressed')).toBe('true')
  expect(focusedCard()).toBe('与信の照合')
  await act(() => new Promise((done) => setTimeout(done, 200)))
  const other = branch(/^古いデータの移行/)
  act(() => other.focus())
  fireEvent.click(other)
  fireEvent.click(branch(/^入力の確認/))
  expect(screen.getByRole('article', { name: '与信の照合' })).toBeTruthy()
  expect(document.activeElement).toBe(other)
})

test('いちばん上のタスクを探すと、サマリーの行へ移る', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  fireEvent.click(branch(/^入力の確認/))
  fireEvent.click(search('受注システムの入れ替え'))
  expect(document.activeElement?.contains(branch(/^受注システムの入れ替え/))).toBe(true)
})

test('キーボードで動かすと、親のカードの列が変わっても、フォーカスが付いていく', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  const button = screen.getByRole('button', { name: '受注の移行を終わったへ' })
  act(() => button.focus({ focusVisible: true }))
  vi.spyOn(button, 'matches').mockReturnValue(true) // jsdom は、キーボードの操作かどうかを区別しない
  fireEvent.click(button)
  expect(columnOf('古いデータの移行')).toBe('進行中')
  expect(columnOf('受注の移行')).toBe('終わった')
  expect(focusedCard()).toBe('受注の移行')
})

test('マウスで動かしたときは、追いかけない', () => {
  const show = vi.fn()
  const move = vi.fn()
  followMove({ move, show, byKeyboard: () => false }).moveAndFollow('a', 'done')
  expect(move).toHaveBeenCalledWith('a', 'done')
  expect(show).not.toHaveBeenCalled()
})

test('着く前に次の行き先へ替わったら、前の行き先に着いた知らせでは消えない', () => {
  const { request, go, done } = goTo()
  go(['a'], true)
  const first = request.getState()!
  go(['b'], true)
  done(first)
  expect(request.getState()?.path).toEqual(['b'])
  done(request.getState()!)
  expect(request.getState()).toBeNull()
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

テストは、直す前の形でも失敗することを確かめました。行き先を消さないと3件、行き先の項目を描画しないと1件、`onReached` で同じ行き先かを見ないと1件が失敗します。

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [002 イベント](../002-event-stream/README.md) | [019 list virtualization](../019-virtual-list/README.md) | 022 この案 |
| --- | --- | --- | --- | --- |
| ほかのパーツへの1回だけの動作 | 頼めない | イベントで頼める見込み。ただし、購読を始める前の分は受け取れない | 頼めない | 行き先の state で頼む |
| 描画していないタスクを探す | 全部を描画するので、ページ内検索で見つかる | 同じ | 見つからない | 名前で探すと移る |
| 動かした後のフォーカス | 失われる見込み | 失われる見込み | 失われる | キーボードなら付いていく |

行き先はふつうの値なので、001 と同じつなぎ方をする 014・016・017・020 には、`VirtualList` と一緒に足せる見込みです。

## 弱い点とオーナーの指摘

弱い点：

- **着かなかった行き先が、後から効くことがある。** 内側のボードを0.5秒遅らせ、着く前に別の枝を選んで、また戻ると、そこでフォーカスが移った。この案のアプリは同じレンダリングで全部を描画するので起きないが、遅れて表示されるパーツと組み合わせるなら、利用者がほかの操作をしたときに行き先を消す処理が要る。
- **`show-task` は、ボードに何階層出ているかを知っている必要がある。** `levels: 2` を組み立てで渡す。実際のボードと数が違っても型エラーにならず、カードに着かない。
- **一覧に入っていない要素へは移れない。** 行き先を受け取るのは `VirtualList` だけ。検索欄やボタンへ移すには、そのパーツにも同じ Props を足す。
- **行き先が変わるたびに、マウント中の一覧が全部レンダリングされる。** 入れたときと消したときの2回。中の項目は、変わらなければ React Compiler が飛ばす。
- **フォーカスの枠が出ないブラウザーがある。** `focus()` の `focusVisible` は、Chrome 145、Firefox 104、Safari 18.4 から（[Can I use](https://caniuse.com/mdn-api_htmlelement_focus_options_focusvisible_parameter)）。それより古いと、マウスで結果を押したときに枠が出ず、どのカードに移ったか分かりにくい見込み。
- **キーボードで動かした後、続けて同じボタンを押せない。** フォーカスはカードに移るので、ボタンまで Tab が1回以上要る。
- **名前で探すのは、入力するたびに全件を見る。** 結果は8件までしか出さず、続きを見る方法はない。
- **Safari、Firefox、スクリーンリーダーでは動かしていない。**

オーナーの指摘：まだありません。
