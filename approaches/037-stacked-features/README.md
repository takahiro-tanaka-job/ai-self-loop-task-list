# 037 別々の案で足した機能を、組み立てだけで1つのアプリに重ねる

## 狙い

別々に作った機能のパーツを直さずに持ち寄り、更新する関数を内側から順に包み、カードを囲むコンポーネントを入れ子にして、1つのアプリに組み立てるアーキテクチャです。

- **構成**：001 の依存性注入のまま、022（フォーカスの行き先）・028（複数選択）・031（並び順とドラッグ）・034（結果の通知）の30個のパーツを、1文字も変えずに使う。足すのは、つなぎ目の形を合わせる3個（34行）だけ
- **状態の持ち方**：タスク・選んだ枝・行き先・選択・ドラッグ・最後の通知を、機能ごとに別の store に持つ。機能どうしは、互いの store を知らない。保存するのはタスクと選んだ枝だけ
- **データフロー**：ボタン・ドラッグ・まとめて動かす操作 → 通知で包んだ1つの更新関数 → タスクの store → 並べ直した `ordered` → 件数・サマリー・ボード。キーボードのボタンだけは、その外側でフォーカスも移す
- **依存の向き**：パーツどうしは import しない。重ねる順番も、どの操作にどの機能を効かせるかも、`assemble.ts` だけが知っている
- **トレードオフ**：パーツを直さずに4つの機能がそろい、1つずつ外せる。一方、`assemble.ts` は1.7倍に長くなり、つなぎ間違いの多くは型で見つからない。1つずつの案では正しかった読み上げが、重ねると変わるところもあった

## 全体の形

更新する関数の重ね方と、カードを囲むコンポーネントの重ね方です。

```mermaid
flowchart LR
  B1["ボードのボタン"] --> FM["follow-move<br/>キーボードなら追う（022）"]
  B2["DropZone"] --> DS["drag-session（031）"]
  B3["PickBar"] --> PC["pick-cards（028）"]
  FM --> MO["move-one<br/>1枚 → 配列（新規）"]
  DS --> MO
  MO --> AN["announce-after<br/>結果を知らせる（034）"]
  PC --> AN
  AN --> MB["move-branches<br/>まとめて動かす（028）"]
  MB --> T[("タスクの store")]
  B4["ボードの ↑↓・DropSlot"] --> AP["announce-after（034）"] --> PL["place-card（031）"] --> T
```

```mermaid
flowchart LR
  VL["VirtualList の項目<br/>フォーカスが着く（022）"] --> CF
  subgraph CF["CardFrame（新規）"]
    SL["DropSlot<br/>前後に落とす（031）"] --> PB["PickBox<br/>選ぶ（028）"]
  end
  CF --> DR["Draggable<br/>つかむ（031）"] --> AR["カードの中身"]
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. タスクの列を変える更新は、`moveMany` の1つだけにする。通知はそのすぐ外側で1回だけ包み、ボタン・ドラッグ・まとめて動かす操作は、どれもそれを呼ぶ。
3. 操作のしかたで変わることは、入口の側で足す。フォーカスを移すのはボタンの入口だけで、ドラッグにもまとめて動かす操作にも足さない。
4. 表示の計算には、並べ直した `ordered` を渡す。更新には、元の `tasks.value` を渡す。
5. 同じ役割のパーツが2つの案にあるときは、できることの多いほうを使う。新しくまとめたパーツは作らない。

5で選んだのは次の4つです。

| 役割 | 使ったもの | 使わなかったもの | 理由 |
| --- | --- | --- | --- |
| 一覧の描画 | 022 の `VirtualList` | 028・031・034 の `VirtualList` | 行き先を受け取れる。ほかは同じ |
| 枝を動かす | 028 の `move-branches` | 022・031・034 の `move-branch` | 配列で受け取れる。結果が同じことは 028 で確かめた |
| ボード | 031 の `Board` | 022・028 の `Board` | 入れかえのボタンと、つかむ・落とす場所を持つ |
| 左右の配置 | 022 の `TwoPanes` | 028・031・034 の `TwoPanes` | 検索欄を置く場所がある |

## 共通ライブラリ

3ファイル、136行です。**028 のままで、足したものはありません。** `value.ts` と `app.ts` は 001 とも同じです。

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

**`library/each.ts`** 028 と同じ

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

## パーツ群

33個です。**30個は元の案のまま、3個を足しました。直したパーツはありません。**

| 元の案 | パーツ |
| --- | --- |
| 4つの案に共通 | `saved-value` `count-below` `branch-rows` `status-columns` `BranchList` |
| 022 フォーカスの行き先 | `go-to` `show-task` `follow-move` `find-by-name` `SearchBox` `VirtualList` `TwoPanes` |
| 028 複数選択 | `card-lookup` `move-branches` `pick-cards` `picked-rows` `PickBox` `PickBar` `WithFooter` |
| 031 並び順とドラッグ | `tree-order` `place-card` `drag-session` `Board` `DropSlot` `Draggable` `DropZone` |
| 034 結果の通知 | `announce-after` `last-message` `card-path` `LiveRegion` |
| 新規 | `CardFrame`（19行） `title-of`（9行） `move-one`（6行） |

### 足したパーツ

**`parts/CardFrame.tsx`**

```tsx
import type { ComponentType, ReactNode } from 'react'

type Place = { id: string; group: string; from: string; children: ReactNode }
type Props = Place & {
  titleOf: (id: string) => string
  Outer: ComponentType<Place>
  Inner: ComponentType<{ id: string; title: string; children: ReactNode }>
}

/** カードを囲む2つのコンポーネントを重ね、1つのコンポーネントとして渡せるようにする。 */
export const CardFrame = ({ id, group, from, titleOf, Outer, Inner, children }: Props) => {
  return (
    <Outer id={id} group={group} from={from}>
      <Inner id={id} title={titleOf(id)}>
        {children}
      </Inner>
    </Outer>
  )
}
```

031 の `Board` が `Slot` に渡すのは `id`・`group`・`from` で、028 の `PickBox` が要る `title` はありません。`CardFrame` が名前を調べて補うので、`Board` を直さずに済みます。

**`parts/title-of.ts`**

```ts
import { derive, type Value } from '../library/value'

export const titleOf = ({ items }: { items: Value<{ id: string; title: string }[]> }) => {
  const titleOf = derive([items], (all) => {
    const titles = new Map(all.map((t) => [t.id, t.title]))
    return (id: string) => titles.get(id) ?? ''
  })
  return { titleOf }
}
```

**`parts/move-one.ts`**

```ts
type Needs<To> = { moveMany: (ids: string[], to: To) => void }

export const moveOne = <To>({ moveMany }: Needs<To>) => {
  const move = (id: string, to: To) => moveMany([id], to)
  return { move }
}
```

028 のように `assemble.ts` に `(id, to) => move([id], to)` と書いても動きます。パーツにしたのは、間にアロー関数が入ると、`diagram()` のつながりが切れるためです。

### 022 のままのパーツ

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

### 028 のままのパーツ

**`parts/card-lookup.ts`**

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

### 031 のままのパーツ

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

### 034 のままのパーツ

**`parts/announce-after.ts`**

```ts
import type { Value } from '../library/value'

type Needs<Args extends unknown[], S> = {
  /** 包むアクション */
  act: (...args: Args) => void
  /** アクションの前と後に読む state */
  look: Value<S>
  /** 前後の state から文を作る。空文字なら知らせない。 */
  describe: (before: S, after: S, ...args: Args) => string
  say: (text: string) => void
}

export const announceAfter = <Args extends unknown[], S>({ act, look, describe, say }: Needs<Args, S>) => {
  const run = (...args: Args) => {
    const before = look.getState()
    act(...args)
    const after = look.getState()
    const text = Object.is(before, after) ? '' : describe(before, after, ...args)
    if (text !== '') say(text)
  }
  return { run }
}
```

**`parts/last-message.ts`**

```ts
import { state } from '../library/value'

/** 最後に知らせた文。id は、同じ文が続いても別の通知だと分かるように付ける。 */
export const lastMessage = () => {
  const { value: message, set } = state({ id: 0, text: '' })
  const say = (text: string) => set({ id: message.getState().id + 1, text })
  return { message, say }
}
```

**`parts/card-path.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }
type Column = { label: string; cards: { id: string; upper: boolean }[] }
type Needs = {
  items: Value<Item[]>
  counts: Value<Map<string, Count>>
  columnsOf: Value<(rootId: string) => Column[]>
}
/** カードがある列と位置。いちばん上のタスクはどの列にもないので、null になる。 */
type Place = { column: string; at: number; size: number; upper: boolean } | null
type Step = { id: string; title: string; done: number; total: number; place: Place }

export const cardPath = ({ items, counts, columnsOf }: Needs) => {
  /** そのカードから、いちばん上のタスクまでを順に返す関数。 */
  const pathOf = derive([items, counts, columnsOf], (all, byId, columnsUnder) => (id: string): Step[] => {
    const path: Step[] = []
    for (let t = all.find((x) => x.id === id); t; ) {
      const { id: own, title, parentId } = t
      const c = byId.get(own)!
      let place: Place = null
      for (const { label, cards } of parentId === null ? [] : columnsUnder(parentId)) {
        const index = cards.findIndex((card) => card.id === own)
        if (index >= 0) place = { column: label, at: index + 1, size: cards.length, upper: cards[index]!.upper }
      }
      path.push({ id: own, title, done: c.done, total: c.todo + c.doing + c.done, place })
      t = all.find((x) => x.id === parentId)
    }
    return path
  })
  return { pathOf }
}
```

**`parts/LiveRegion.tsx`**

```tsx
import type { ComponentType } from 'react'

type Props = { message: { id: number; text: string }; Page: ComponentType }

export const LiveRegion = ({ message, Page }: Props) => {
  // 同じ文が続いても DOM の文字が変わるように、1回おきに、読み上げられない空白を付ける
  const text = message.id % 2 === 0 ? message.text : `${message.text}\u00a0`
  return (
    <>
      <Page />
      <div role="status" style={{ position: 'fixed', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' }}>
        {text}
      </div>
    </>
  )
}
```

### 4つの案に共通のパーツ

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

## 組み立て

**`messages.ts`** `cardMoved` は 034 のまま。`cardsMoved`（9行）を足した

```ts
type Place = { column: string; at: number; size: number; upper: boolean } | null
type Step = { title: string; done: number; total: number; place: Place }
export type PathOf = (id: string) => Step[]

/** 動かしたカードの位置と、件数か列が変わった上位のタスクを、1つの文にする。 */
export const cardMoved = (before: PathOf, after: PathOf, id: string): string => {
  const old = before(id)
  return after(id)
    .map((now, i) => {
      const was = old[i]!
      const moved = now.place?.column !== was.place?.column
      const parts: string[] = []
      if (now.place && i === 0) parts.push(`「${now.place.column}」の${now.place.size}件中${now.place.at}番目`)
      if (now.place && i > 0 && moved) parts.push(`「${now.place.column}」へ移動`)
      // 件数は、動かしたカードとその親だけ。その上は、列が変わったときだけ知らせる
      const counted = i === 0 ? now.place?.upper : i === 1 || moved
      if (counted && now.done !== was.done) parts.push(`作業${now.total}件中${now.done}件が完了`)
      return parts.length ? `${now.title}は、${parts.join('、')}。` : ''
    })
    .join('')
}

/** 1枚なら cardMoved と同じ文。何枚もまとめて動かしたら、枚数と、いちばん上のタスクの件数だけにする。 */
export const cardsMoved = (before: PathOf, after: PathOf, ids: string[]): string => {
  const [first, ...others] = ids
  if (first === undefined) return ''
  if (others.length === 0) return cardMoved(before, after, first)
  const path = after(first)
  const top = path.at(-1)!
  const counted = top.done === before(first).at(-1)!.done ? '' : `${top.title}は、作業${top.total}件中${top.done}件が完了。`
  return `${ids.length}枚は、「${path[0]!.place!.column}」へ移動。${counted}`
}
```

まとめて動かしたときに1枚ずつの文をつなげると、長すぎて聞き取れません。2枚以上なら、枚数と行き先、いちばん上のタスクの件数だけを知らせます。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { each } from './library/each'
import { cardMoved, cardsMoved, type PathOf } from './messages'
import { announceAfter } from './parts/announce-after'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { CardFrame } from './parts/CardFrame'
import { cardLookup } from './parts/card-lookup'
import { cardPath } from './parts/card-path'
import { countBelow } from './parts/count-below'
import { Draggable } from './parts/Draggable'
import { dragSession } from './parts/drag-session'
import { DropSlot } from './parts/DropSlot'
import { DropZone } from './parts/DropZone'
import { findByName } from './parts/find-by-name'
import { followMove } from './parts/follow-move'
import { goTo } from './parts/go-to'
import { lastMessage } from './parts/last-message'
import { LiveRegion } from './parts/LiveRegion'
import { moveBranches } from './parts/move-branches'
import { moveOne } from './parts/move-one'
import { PickBar } from './parts/PickBar'
import { PickBox } from './parts/PickBox'
import { pickCards } from './parts/pick-cards'
import { pickedRows } from './parts/picked-rows'
import { placeCard } from './parts/place-card'
import { savedValue } from './parts/saved-value'
import { SearchBox } from './parts/SearchBox'
import { showTask } from './parts/show-task'
import { statusColumns } from './parts/status-columns'
import { titleOf as titles } from './parts/title-of'
import { treeOrder } from './parts/tree-order'
import { TwoPanes } from './parts/TwoPanes'
import { VirtualList } from './parts/VirtualList'
import { WithFooter } from './parts/WithFooter'

/** rank は、同じ親を持つタスクの中での順番。小さいほうが上。 */
export type Task = { id: string; parentId: string | null; rank: number; title: string; status: 'todo' | 'doing' | 'done' }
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
  const row = app.use('行の行き先', goTo, {})
  const card = app.use('カードの行き先', goTo, {})
  const { message, say } = app.use('最後の通知', lastMessage, {})

  // 計算。どれも、並べ直した ordered から計算する
  const { ordered } = app.use('木の順番', treeOrder<Task>, { items: tasks.value })
  const { counts } = app.use('下の件数', countBelow, { items: ordered })
  const { rows } = app.use('枝の行', branchRows, { items: ordered, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: ordered, counts })
  const { pathOf } = app.use('カードの列と位置', cardPath, { items: ordered, counts, columnsOf })
  const { parentOf, neighborsOf } = app.use('隣のカード', cardLookup, { items: ordered, columnsOf })
  const { find } = app.use('名前で探す', findByName, { items: ordered })
  const { titleOf } = app.use('カードの名前', titles, { items: ordered })

  // 操作1：タスクを更新する。結果の通知は、更新する関数のすぐ外側で包む
  const { move: update } = app.use('枝を動かす', moveBranches<Task>, { items: tasks.value, save: tasks.set })
  const { place } = app.use('順番を変える', placeCard<Task>, { items: tasks.value, save: tasks.set })
  const { run: moveMany } = app.use('移動を知らせる', announceAfter<Parameters<typeof update>, PathOf>, {
    act: update,
    look: pathOf,
    describe: cardsMoved,
    say,
  })
  const { run: onPlace } = app.use('順番を知らせる', announceAfter<Parameters<typeof place>, PathOf>, {
    act: place,
    look: pathOf,
    describe: cardMoved,
    say,
  })

  // 操作2：ボタン・ドラッグ・まとめて動かす操作は、どれも moveMany を通る
  const { move } = app.use('1枚を動かす', moveOne<Status>, { moveMany })
  const { show } = app.use('タスクを見せる', showTask, {
    items: ordered,
    rootId: branch.value,
    pick: branch.set,
    levels: 2,
    goRow: row.go,
    goCard: card.go,
  })
  const { moveAndFollow: onMove } = app.use('動かして追う', followMove<Status>, {
    move,
    show,
    byKeyboard: () => document.activeElement?.matches(':focus-visible') ?? false,
  })
  const drag = app.use('ドラッグの状態', dragSession<Status>, { move })
  const cards = app.use('カードの選択', pickCards<Status>, { parentOf, neighborsOf, move: moveMany })
  const { pickedList } = app.use('選んだカードの行', pickedRows, { items: ordered, counts, picked: cards.picked })

  // UI の一覧。フォーカスの行き先は、ここにだけ渡す
  const Rows = app.show('行の一覧', VirtualList, { estimate: 22, overscan: 300, request: row.request, onReached: row.done })
  const Cards = app.show('カードの一覧', VirtualList, { estimate: 64, overscan: 300, request: card.request, onReached: card.done })
  const Picks = app.show('選んだカードの一覧', VirtualList, { estimate: 22, overscan: 300, request: null, onReached: () => {} })

  // カードを囲むもの。外側から、間に落とす → 選ぶ → つかむ
  const Between = app.show('間に落とす', DropSlot, { dragged: drag.dragged, onPlace })
  const Pick = app.show('選べる枠', each(PickBox), { valueOf: cards.markOf, onToggle: cards.toggle })
  const Slot = app.show('カードの枠', CardFrame, { titleOf, Outer: Between, Inner: Pick })
  const Grab = app.show('つかむ', Draggable, { onStart: drag.start, onEnd: drag.end })
  const Drop = app.show('列に落とす', DropZone<Status>, { dragged: drag.dragged, onDrop: drag.dropOn })

  // UI
  const wires = { columnsOf, onMove, onPlace, List: Cards, Slot, Grab, Drop }
  const Inside = app.show('内側のボード', Board<Status>, wires)
  const Outside = app.show('外側のボード', Board<Status>, { ...wires, rootId: branch.value, Inside })
  const Bar = app.show('まとめて動かす', PickBar<Status>, {
    rows: pickedList,
    targets: TARGETS,
    onMove: cards.movePicked,
    onRemove: cards.remove,
    onClear: cards.clear,
    List: Picks,
  })
  const Search = app.show('検索', SearchBox, { find, onChoose: show, limit: 8 })
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: branch.value, onPick: branch.set, List: Rows })
  const Work = app.show('ボードと操作', WithFooter, { Main: Outside, Footer: Bar })
  const Panes = app.show('左右に並べる', TwoPanes, { Top: Search, Left: Summary, Right: Work })
  const Screen = app.show('画面', LiveRegion, { message, Page: Panes })

  return { Screen, diagram: app.diagram }
}
```

134行です。022 は75行、028 は73行、031 は68行、034 は81行でした。

`diagram()` が、この組み立てから出した図です。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["選んだ枝の保存"]
  p3["行の行き先"]
  p4["カードの行き先"]
  p5["最後の通知"]
  p6["木の順番"]
  p7["下の件数"]
  p8["枝の行"]
  p9["状態の列"]
  p10["カードの列と位置"]
  p11["隣のカード"]
  p12["名前で探す"]
  p13["カードの名前"]
  p14["枝を動かす"]
  p15["順番を変える"]
  p16["移動を知らせる"]
  p17["順番を知らせる"]
  p18["1枚を動かす"]
  p19["タスクを見せる"]
  p20["動かして追う"]
  p21["ドラッグの状態"]
  p22["カードの選択"]
  p23["選んだカードの行"]
  p24["行の一覧"]
  p25["カードの一覧"]
  p26["選んだカードの一覧"]
  p27["間に落とす"]
  p28["選べる枠"]
  p29["カードの枠"]
  p30["つかむ"]
  p31["列に落とす"]
  p32["内側のボード"]
  p33["外側のボード"]
  p34["まとめて動かす"]
  p35["検索"]
  p36["サマリー"]
  p37["ボードと操作"]
  p38["左右に並べる"]
  p39["画面"]
  p1 -->|items| p6
  p6 -->|items| p7
  p6 -->|items| p8
  p7 -->|counts| p8
  p6 -->|items| p9
  p7 -->|counts| p9
  p6 -->|items| p10
  p7 -->|counts| p10
  p9 -->|columnsOf| p10
  p6 -->|items| p11
  p9 -->|columnsOf| p11
  p6 -->|items| p12
  p6 -->|items| p13
  p1 -->|items| p14
  p1 -->|save| p14
  p1 -->|items| p15
  p1 -->|save| p15
  p14 -->|act| p16
  p10 -->|look| p16
  p5 -->|say| p16
  p15 -->|act| p17
  p10 -->|look| p17
  p5 -->|say| p17
  p16 -->|moveMany| p18
  p6 -->|items| p19
  p2 -->|rootId| p19
  p2 -->|pick| p19
  p3 -->|goRow| p19
  p4 -->|goCard| p19
  p18 -->|move| p20
  p19 -->|show| p20
  p18 -->|move| p21
  p11 -->|parentOf| p22
  p11 -->|neighborsOf| p22
  p16 -->|move| p22
  p6 -->|items| p23
  p7 -->|counts| p23
  p22 -->|picked| p23
  p3 -->|request| p24
  p3 -->|onReached| p24
  p4 -->|request| p25
  p4 -->|onReached| p25
  p21 -->|dragged| p27
  p17 -->|onPlace| p27
  p22 -->|valueOf| p28
  p22 -->|onToggle| p28
  p13 -->|titleOf| p29
  p27 -->|Outer| p29
  p28 -->|Inner| p29
  p21 -->|onStart| p30
  p21 -->|onEnd| p30
  p21 -->|dragged| p31
  p21 -->|onDrop| p31
  p9 -->|columnsOf| p32
  p20 -->|onMove| p32
  p17 -->|onPlace| p32
  p25 -->|List| p32
  p29 -->|Slot| p32
  p30 -->|Grab| p32
  p31 -->|Drop| p32
  p9 -->|columnsOf| p33
  p20 -->|onMove| p33
  p17 -->|onPlace| p33
  p25 -->|List| p33
  p29 -->|Slot| p33
  p30 -->|Grab| p33
  p31 -->|Drop| p33
  p2 -->|rootId| p33
  p32 -->|Inside| p33
  p23 -->|rows| p34
  p22 -->|onMove| p34
  p22 -->|onRemove| p34
  p22 -->|onClear| p34
  p26 -->|List| p34
  p12 -->|find| p35
  p19 -->|onChoose| p35
  p8 -->|rows| p36
  p2 -->|pickedId| p36
  p2 -->|onPick| p36
  p24 -->|List| p36
  p33 -->|Main| p37
  p34 -->|Footer| p37
  p35 -->|Top| p38
  p36 -->|Left| p38
  p37 -->|Right| p38
  p5 -->|message| p39
  p38 -->|Page| p39
```

**`main.tsx`** 001 と同じ

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 031 と同じ例のデータ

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

検証したのは、別々の案で足した機能を、パーツを直さずに1つのアプリに重ねられるかです。結果は、**重ねられました。30個のパーツは1文字も直していません**。ただし、スクリーンリーダーの読み上げに、重ねて初めて出る問題が1つありました。

`node scripts/try-approach.mjs approaches/037-stacked-features /tmp/try` で、このファイルのコードを取り出し、型の確認・下の11のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 元の4つの案のテストを、重ねたアプリで動かす

022・028・031・034 に載せた53件のテストを、`assemble.ts` だけ替えて動かしました。031 と 034 のテストが直接使う `move-branch` は、テストのために置いています。

| | 件数 |
| --- | --- |
| そのまま通った | 36件 |
| テストの書き方だけを直して通った | 16件 |
| 通らない | 1件 |

- **動作が変わって失敗したものは、ありませんでした。** 直したのは7行で、パーツの個数（4行）と、画面の要素の探し方（3行）だけ。`role="status"` の要素が、検索・選択・通知の3つに増え、カードとフォーカスの着く項目の間に `div` が増えたため。
- **通らない1件は、022 の `Board` だけを描画するテスト。** 031 の `Board` は `Slot` などの Props が必須なので、022 の Props だけでは描画できない。
- 022 と 028 のテストには `rank` のない例のデータがあり、型の確認は通らない。動作だけを比べた。

### `Board` を1つにまとめ直す形と比べる

028 の `Frame` を 031 の `Board` に足した形も作り、同じテスト11件が通りました（`CardFrame` の型のテストは外しました）。

| | `Board` を直さない（この案） | `Board` に `Frame` を足す |
| --- | --- | --- |
| 直すパーツ | 0個 | 1個（5行） |
| 足すパーツ | 3個 | 1個（`move-one`） |
| `Board` の Props | 9個 | 10個 |

**短いのは、`Board` を直す形です。** この案は、囲むコンポーネントを足しても `Board` の Props が増えません。001 の `Board` の Props は4個でした。022 の `Board` を元に、028 と 031 の変更を `git merge-file` で合わせると、衝突が2か所出ました。

### 順番を入れかえる

| 入れかえたもの | 結果 |
| --- | --- |
| 通知を、フォーカスを移す操作の内側で包む / 外側で包む | 同じ |
| 行き先を、更新した後に頼む / 先に頼む | 同じ |
| キーボードかどうかを、更新する前に調べる / 後で調べる | 同じ |
| カードを囲む `DropSlot` と `PickBox` の内と外 | 同じ |
| 通知を、`move-branches` の外で包む / 選択の `movePicked` の外で包む | **変わる。** 外で包むと、動かしたカードの ID を受け取れない（型エラーになる） |
| まとめて動かす操作を、1回の更新にする / 1枚ずつの操作にする | **変わる。** 保存も通知もカードの枚数だけ起き、最後の1枚の文だけが残る |

「同じ」は、テスト11件の結果が変わらないという意味です。1つのイベントハンドラーの中の store の更新は、まとめて1回でコミットされるので、その中の順番は画面に出ません。Chromium でも、フォーカスが移った時点で、通知の文はもう DOM に入っていました。**順番より、どの関数を包むかのほうが、結果を左右します。**

### 機能を1つずつ外す

`assemble.ts` だけを直して4通りを作り、残りの機能の元のテスト（上で直したもの）を動かしました。

| 外した機能 | `assemble.ts` の行 | 減るパーツ | 残りのテスト |
| --- | --- | --- | --- |
| フォーカスの行き先（022） | −27、+5 | 5個 | 34件中34件 |
| 複数選択（028） | −32、+2 | 8個 | 42件中41件 |
| 結果の通知（034） | −23、+3 | 4個 | 43件中42件 |
| 並び順とドラッグ（031） | −32、+10 | 8個 | 40件中37件 |

- 失敗した5件のうち3件は、上と同じ 022 の `Board` だけのテスト。残り2件は、入れかえの通知を確かめる 034 のテストで、入れかえを外したので当然に失敗する。
- **並び順だけは、`Board` も 028 のものに差し替える。** 031 の `Board` は、↑↓ のボタンを自分で描く。ボタンもカードを囲むコンポーネントと同じように外から渡していれば、差し替えは要らなかった。
- 確かめたのは1つずつ外した4通りで、2つ以上を外した組み合わせは動かしていない。

### つなぎ間違いを、型とテストのどちらで見つけられるか

`assemble.ts` のつなぎ方を、わざと12通り間違えました。**型エラーになったのは0件です。** 12件とも、下のテストでは見つかりました。

- 通知を通らない（ドラッグ・入れかえ・まとめて動かす、の3通り）
- 並べ直す前と後の配列を取り違える（4通り）
- 行き先・選んだ枝・選択の表示を、つながない（3通り）
- まとめて動かす操作を、1枚ずつ動かす操作につなぐ
- ボードに出ている階層の数を間違える

ほかに、表示の計算に渡す `ordered` を `tasks.value` に替える間違いは、残りの7か所ではテストも通りました。どれも、木の順番によらずに計算するか、順番が検索の結果の並びにしか出ないところです。

パーツの間を通るのは、どの案でも「タスクの配列」や「ID と行き先を受け取る関数」なので、型が同じになります。機能を重ねるほど、同じ型の候補が増えます。

足した `CardFrame`・`title-of`・`move-one`・`cardsMoved` の中身を壊した8通りでも、テストが失敗しました。

### スクリーンリーダーで読み上げる

034 で分からなかった、フォーカスの移動と通知の文のどちらが先に読まれるかを、Orca 46.1 と、画面を出した Chromium で確かめました。音は出さず、Orca が読み上げに渡した文をログで見ました。

- **フォーカスの移った先が先、通知の文が後。** キーボードで動かした3回とも、同じ順番だった。文は途中で取り消されず、全部が渡された。
- **まとめて動かしたときは、通知の文だけが読まれた。** フォーカスはボタンに残る。
- **重ねると、移った先の読み方が変わった。** 複数選択を外したアプリでは「tree level 1」だけだったのが、重ねると「古いデータの移行を選ぶ、tree level 1 clickable」になった。動かした直後に、選ぶ操作をしたように聞こえる。フォーカスの着く項目に名前がなく、Orca が中のチェックボックスの名前を代わりに読んだと考えられる。

最後の問題は、022 だけでも 028 だけでも起きず、テストもすべて通っていました。直すには、022 の `VirtualList` に、項目の名前を受け取る Props を足す必要がある見込みです。

### 画面で動かす

Chromium（1,280×800、ヘッドレス）で、キーボード（列の移動・入れかえ・まとめて動かす）とマウス（ドラッグ・選択・枝）の操作を不規則に混ぜました。

- **327回の操作で、違いは0。** 11件の例で83回、1,102件（上位は最大242件）の例で244回。操作のたびに、画面に出ているカードの列・位置・枚数・選択を、別に計算した結果と比べた（延べ2,419枚）。通知の文の先頭と、フォーカスのある場所、保存されたタスクの状態も合った。
- **1,102件で1枚を動かす時間は、031 の6.4ミリ秒、034 の6.7ミリ秒に対して7.6ミリ秒。** ボタンを押してから DOM が変わるまでの中央値で、40回を3度測った真ん中の値。
- **動かした後、同じカードをもう一度動かすまでの Tab が増えた。** 「進行中へ」まで5回かかる。選ぶ・↑・↓ が、カードの先頭に並ぶため。

**`app.test.tsx`**

```tsx
import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { each } from './library/each'
import { state } from './library/value'
import { cardsMoved } from './messages'
import { announceAfter } from './parts/announce-after'
import { CardFrame } from './parts/CardFrame'
import { DropSlot } from './parts/DropSlot'
import { PickBox } from './parts/PickBox'

// jsdom にはレイアウトがない。どの要素も、上端を 0、下端を 800 とする
beforeEach(() => {
  const observer = class {
    observe = () => {}
    disconnect = () => {}
  }
  vi.stubGlobal('ResizeObserver', observer)
  Element.prototype.scrollIntoView = () => {}
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 0, 800))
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
const open = (tasks = example) => {
  const storage = memory()
  const { Screen, diagram } = assemble(tasks, storage)
  render(<Screen />)
  return { storage, diagram }
}
const card = (title: string) => screen.getByRole('article', { name: title })
const branch = (title: string) => within(screen.getByRole('navigation')).getByRole('button', { name: new RegExp(`^${title} `) })
const columnOf = (title: string) => card(title).closest('section')!.ariaLabel
/** そのカードと同じ列にあるカードの名前を、上から順に返す。内側のボードのカードは含まない。 */
const sameColumn = (title: string) => {
  const section = card(title).closest('section')!
  return within(section).getAllByRole('article').filter((a) => a.closest('section') === section).map((a) => a.ariaLabel)
}
const box = (title: string) => screen.getByRole<HTMLInputElement>('checkbox', { name: `${title}を選ぶ` })
const pick = (title: string, shiftKey = false) => fireEvent.click(box(title), { shiftKey })
const bar = () => within(screen.getByRole('region', { name: '選んだカード' }))
const picked = () => bar().getByRole('status').textContent
const announced = () => screen.getAllByRole('status').at(-1)!.textContent!.trim()
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
/** キーボードで押す。jsdom は、キーボードの操作かどうかを区別しない。 */
const pressByKeyboard = (name: string) => {
  const button = screen.getByRole('button', { name })
  act(() => button.focus())
  vi.spyOn(button, 'matches').mockReturnValue(true)
  fireEvent.click(button)
  return button
}
/** フォーカスが、カードを囲む項目にあるとき、そのカードの名前。 */
const focusedCard = () => (document.activeElement === document.body ? undefined : document.activeElement!.querySelector('article')?.ariaLabel)
const dataTransfer = { setData: () => {} }
const drag = (title: string, to: string, clientY: number) => {
  const grabbed = card(title).parentElement!
  fireEvent.dragStart(grabbed, { dataTransfer })
  // jsdom には DragEvent がないので、clientY は自分で付ける
  const event = createEvent.dragOver(card(to), { dataTransfer })
  Object.defineProperty(event, 'clientY', { value: clientY })
  fireEvent(card(to), event)
  fireEvent.drop(card(to), { dataTransfer })
  fireEvent.dragEnd(grabbed)
}

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(33)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('キーボードで上位を動かすと、件数・順番・通知・フォーカス・選択が、1回の操作でそろう', () => {
  const { storage } = open()
  press('利用者への案内を上へ')
  pick('古いデータの移行')
  storage.setItem.mockClear()
  pressByKeyboard('古いデータの移行を終わったへ')
  expect(branch('受注システムの入れ替え').textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(announced()).toBe(
    '古いデータの移行は、「終わった」の1件中1番目、作業2件中2件が完了。受注システムの入れ替えは、作業7件中4件が完了。',
  )
  expect(focusedCard()).toBe('古いデータの移行')
  expect(box('古いデータの移行').checked).toBe(true)
  expect(storage.setItem).toHaveBeenCalledTimes(1)
  press('古いデータの移行をこれからへ')
  expect(sameColumn('古いデータの移行')).toEqual(['利用者への案内', '古いデータの移行'])
})

test('マウスで動かしたときと、↑↓ を押したときは、結果を知らせるが、フォーカスは移さない', () => {
  open()
  press('古いデータの移行を終わったへ')
  expect(document.activeElement).toBe(document.body)
  const down = pressByKeyboard('取引先の移行を下へ')
  expect(announced()).toBe('取引先の移行は、「終わった」の2件中2番目。')
  expect(document.activeElement).toBe(down)
})

test('階層の違うカードをまとめて動かすと、保存も通知も1回で、フォーカスはボタンに残る', () => {
  const { storage } = open()
  pick('利用者への案内')
  pick('取引先の移行')
  storage.setItem.mockClear()
  const button = pressByKeyboard('まとめて終わったへ')
  expect(storage.setItem).toHaveBeenCalledTimes(1)
  expect(announced()).toBe('2枚は、「終わった」へ移動。受注システムの入れ替えは、作業7件中4件が完了。')
  expect(document.activeElement).toBe(button)
  expect(picked()).toBe('2枚（作業 2件）を選んでいる')
  press('利用者への案内を外す')
  press('まとめてこれからへ')
  expect(announced()).toContain('取引先の移行は、「これから」の2件中1番目。')
})

const flat: Task[] = [
  { id: 'root', parentId: null, rank: 0, title: '枝', status: 'todo' },
  ...['い', 'ろ', 'は', 'に'].map((title, i): Task => ({ id: `w${i}`, parentId: 'root', rank: i, title, status: 'todo' })),
]

test('入れかえた後の順番で、範囲を選べる', () => {
  open(flat)
  drag('に', 'い', 700)
  expect(sameColumn('い')).toEqual(['い', 'に', 'ろ', 'は'])
  pick('い')
  pick('に', true)
  expect(picked()).toBe('2枚（作業 2件）を選んでいる')
  expect(box('に').checked).toBe(true)
})

test('選んだカードをつかんでも、動くのはその1枚だけで、選択は残る', () => {
  open()
  pick('利用者への案内')
  pick('古いデータの移行')
  drag('古いデータの移行', '受注の受付', 700)
  expect(columnOf('古いデータの移行')).toBe('進行中')
  expect(columnOf('利用者への案内')).toBe('これから')
  expect(announced()).toBe('古いデータの移行は、「進行中」の2件中2番目。')
  expect(focusedCard()).toBeUndefined()
  expect(picked()).toBe('2枚（作業 3件）を選んでいる')
})

test('名前で探して別の枝のカードへ移っても、選択は残り、何も知らせない', () => {
  open()
  pick('利用者への案内')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '与信' } })
  press('与信の照合 入力の確認')
  expect(branch('入力の確認').ariaPressed).toBe('true')
  expect(focusedCard()).toBe('与信の照合')
  expect(picked()).toBe('1枚（作業 1件）を選んでいる')
  expect(announced()).toBe('')
})

test('1枚なら1枚の文、何枚もなら枚数の文になり、なければ知らせない', () => {
  const look = (done: number) => () => [
    { title: '作業', done, total: 1, place: { column: '終わった', at: 1, size: 1, upper: false } },
    { title: '全体', done, total: 9, place: null },
  ]
  expect(cardsMoved(look(0), look(1), [])).toBe('')
  expect(cardsMoved(look(0), look(1), ['a'])).toBe('作業は、「終わった」の1件中1番目。全体は、作業9件中1件が完了。')
  expect(cardsMoved(look(0), look(1), ['a', 'b'])).toBe('2枚は、「終わった」へ移動。全体は、作業9件中1件が完了。')
  expect(cardsMoved(look(1), look(1), ['a', 'b'])).toBe('2枚は、「終わった」へ移動。')
})

let seed = 1
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const
const STATUSES = ['todo', 'doing', 'done'] as const

test('4つの機能の操作を不規則に混ぜても、画面が、別に計算した結果と合う', () => {
  const tasks = Array.from({ length: 24 }, (_, i): Task => ({
    id: `n${i}`,
    parentId: i === 0 ? null : `n${random(Math.min(i, 6))}`,
    rank: i,
    title: `作業${i}番`,
    status: STATUSES[random(3)]!,
  }))
  const { storage } = open(tasks)
  const status = new Map(tasks.map((t) => [t.id, t.status]))
  const children = new Map(tasks.map((t) => [t.id, tasks.filter((c) => c.parentId === t.id).map((c) => c.id)]))
  const chosen = new Set<string>()
  const parentOf = (id: string) => tasks.find((t) => t.id === id)!.parentId
  const titleOf = (id: string) => tasks.find((t) => t.id === id)!.title
  const leaves = (id: string): string[] => (children.get(id)!.length ? children.get(id)!.flatMap(leaves) : [id])
  const labelOf = (id: string) => {
    const found = new Set(leaves(id).map((leaf) => status.get(leaf)!))
    return LABELS[found.size === 1 ? [...found][0]! : 'doing']
  }
  const isUnder = (id: string): boolean => {
    const up = parentOf(id)
    return up !== null && (chosen.has(up) || isUnder(up))
  }
  const moveModel = (id: string, to: Task['status']) => {
    const own = leaves(id)
    const keep = to === 'doing' && own.some((leaf) => status.get(leaf) !== 'done')
    for (const leaf of own) if (!keep || status.get(leaf) !== 'done') status.set(leaf, to)
  }
  const kinds = new Map<string, number>()
  for (let step = 0; step < 150; step++) {
    const shown = screen.getAllByRole('article')
    const title = shown[random(shown.length)]!.ariaLabel!
    const { id, parentId } = tasks.find((t) => t.title === title)!
    const siblings = children.get(parentId!)!
    const column = siblings.filter((x) => labelOf(x) === labelOf(id))
    const at = column.indexOf(id)
    const to = STATUSES[random(3)]!
    const kind = ['移動', '入れかえ', '選択', 'まとめて', '枝', 'ドラッグ'][random(6)]!
    const before = announced()
    if (kind === '移動' && LABELS[to] !== labelOf(id)) {
      pressByKeyboard(`${title}を${LABELS[to]}へ`)
      moveModel(id, to)
      expect(focusedCard()).toBe(title)
    } else if (kind === '入れかえ' && at > 0) {
      press(`${title}を上へ`)
      const others = siblings.filter((x) => x !== id)
      children.set(parentId!, others.toSpliced(others.indexOf(column[at - 1]!), 0, id))
      expect(announced()).toBe(`${title}は、「${labelOf(id)}」の${column.length}件中${at}番目。`)
    } else if (kind === 'ドラッグ' && column.length > 1 && at !== column.length - 1) {
      drag(title, titleOf(column.at(-1)!), 700)
      const others = siblings.filter((x) => x !== id)
      children.set(parentId!, others.toSpliced(others.indexOf(column.at(-1)!) + 1, 0, id))
      expect(announced()).toBe(`${title}は、「${labelOf(id)}」の${column.length}件中${column.length}番目。`)
    } else if (kind === '選択' && !isUnder(id)) {
      pick(title)
      if (!chosen.delete(id)) chosen.add(id)
      for (const x of [...chosen]) if (isUnder(x)) chosen.delete(x)
      expect(announced()).toBe(before)
    } else if (kind === 'まとめて' && chosen.size > 0) {
      press(`まとめて${LABELS[to]}へ`)
      for (const x of chosen) moveModel(x, to)
    } else if (kind === '枝') {
      const parents = tasks.filter((t) => children.get(t.id)!.length > 0)
      fireEvent.click(branch(parents[random(parents.length)]!.title))
      expect(announced()).toBe(before)
    } else continue
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)

    for (const { ariaLabel } of screen.getAllByRole('article')) {
      const own = tasks.find((t) => t.title === ariaLabel)!
      expect(columnOf(ariaLabel!)).toBe(labelOf(own.id))
      expect(sameColumn(ariaLabel!)).toEqual(children.get(own.parentId!)!.filter((x) => labelOf(x) === labelOf(own.id)).map(titleOf))
      expect([box(ariaLabel!).checked, box(ariaLabel!).disabled]).toEqual([chosen.has(own.id) || isUnder(own.id), isUnder(own.id)])
    }
    const done = leaves('n0').filter((x) => status.get(x) === 'done').length
    const walk = (id: string): string[] => [id, ...children.get(id)!.flatMap(walk)]
    const rows = within(screen.getByRole('navigation')).getAllByRole('button').map((b) => b.textContent!.split(' ')[0])
    expect(rows).toEqual(walk('n0').filter((x) => children.get(x)!.length > 0).map(titleOf))
    expect(branch(titleOf('n0')).textContent).toBe(`${titleOf('n0')} ${done} / ${leaves('n0').length}`)
  }
  // 並べ替えるのは表示だけで、保存する配列の順番は変わらない
  const saved: Task[] = JSON.parse(storage.getItem('tasks')!)
  expect(saved.map((t) => t.id)).toEqual(tasks.map((t) => t.id))
  expect(kinds.size).toBe(6)
  expect(Math.min(...kinds.values())).toBeGreaterThan(4)
}, 60_000)

test('つなぎ間違いは、型エラーになる', () => {
  const app = createApp()
  const { value: look } = state((_: string) => [])
  const say = () => {}
  const act = (to: 'done') => void to
  // @ts-expect-error まとめて動かす操作の外側で包むと、動かしたカードの ID を受け取れない
  void (() => app.use('通知', announceAfter, { act, look, describe: cardsMoved, say }))
  const Pick = each(PickBox)
  // @ts-expect-error 選べる枠を、値をつながずに内側へ渡した
  void (() => app.show('枠', CardFrame, { titleOf: () => '', Outer: DropSlot, Inner: Pick }))
})

test('タスクを更新する操作は、どれも通知を通ることが、依存関係の図で分かる', () => {
  const text = open().diagram()
  const idOf = (name: string) => text.match(new RegExp(`(p\\d+)\\["${name}"\\]`))![1]
  const from = (name: string) =>
    text.split('\n').filter((line) => line.startsWith(`  ${idOf(name)} -->`)).map((line) => line.split(' ').at(-1))
  expect(from('枝を動かす')).toEqual([idOf('移動を知らせる')])
  expect(from('順番を変える')).toEqual([idOf('順番を知らせる')])
})
```

## ほかの方式との違い

| | [005 composite の入れ子](../005-nested-composites/README.md) | [026 契約テスト](../026-contract-tests/README.md) | [034 結果の通知](../034-operation-announcements/README.md) | 037 この案 |
| --- | --- | --- | --- | --- |
| 確かめたこと | 組み立てた画面を、また1つのパーツとして使えるか | 同じ役割のパーツを差し替えられるか | 機能を1つ、直さずに足せるか | 別々に足した4つの機能を、重ねられるか |
| 新しい機能 | なし | なし | 結果の通知 | なし |
| 足したパーツ | composite | なし（契約はテスト） | 4個 | つなぎ目を合わせる3個 |

## 弱い点とオーナーの指摘

弱い点：

- **フォーカスが移ったとき、スクリーンリーダーが「〜を選ぶ」と読む。** 重ねて初めて出た問題で、パーツを直さないという決まりを守ったため、この案では直していない。
- **`assemble.ts` が134行になり、1か所で全部のつながりを追うのが難しくなってきた。** 機能ごとにファイルを分けることは試していない。
- **つなぎ間違いは、型では見つからない。** テストに頼る。`diagram()` を使ったテストも、間にアロー関数を書かれると、つながりが消えて気づけない。ドラッグの通知を外した間違いは、このテストでは見つからず、画面のテストで見つかった。
- **重ねる相手が増えると、組み合わせも増える。** 確かめたのは、同じ `Board` に関わる4つだけ。返事を待つ操作（013・035）や、更新を断る操作（010）を重ねると、「更新した直後の state を読む」通知は、そのままでは使えない見込み。
- **選んだカードをつかんでも、動くのは1枚だけ。** 選択とドラッグは互いを知らない。まとめてドラッグしたいなら、`drag-session` に渡す関数を組み立てで替えることになるが、試していない。
- **2つ以上の案が同じパーツを別々に直していたら、この方法では選べない。** 今回の `VirtualList` と `move-branches` は、一方ができることを全部含んでいた。
- **Firefox、Safari、ほかのスクリーンリーダーでは動かしていない。**

オーナーの指摘：まだありません。
