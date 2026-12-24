# 040 つなぎ方の決まりを、依存関係のグラフへの規則として確かめる

## 狙い

依存性注入の組み立てを実行したときに、どのパーツの戻り値をどの引数に渡したかをグラフとして記録し、つなぎ方の決まりを、そのグラフを調べる規則として確かめるアーキテクチャです。

- **構成**：037 の33個のパーツと組み立てに、つながりを記録する `createApp`、規則を作る4つの関数（`library/graph.ts`）、このアプリの決まりを並べた `wiring.ts` を足す。パーツは1文字も直さない
- **状態の持ち方**：アプリの state は 037 と同じで、機能ごとに別の store に持つ。グラフは組み立てたときに1回だけできる普通のオブジェクトで、store ではない。画面を操作しても変わらない
- **データフロー**：`app.use` と `app.show` が、引数に渡された関数と store の出どころをグラフに記録する → `assemble` がグラフを返す → テストと開発サーバーで `checkWiring(graph)` を呼び、決まりに反するつながりを文で出す。本番のビルドでは確かめない
- **依存の向き**：パーツは、決まりがあることを知らない。`library/graph.ts` はタスク管理のことを知らない。どのパーツを通るべきかは `wiring.ts` だけが知っていて、`assemble.ts` は `wiring.ts` を import しない
- **トレードオフ**：型でも画面のテストでも見つからないつなぎ間違いを、画面を描画する前に、経路付きの文で見つけられる。機能を足しても、同じ決まりがそのまま効く。一方、パーツの間にアロー関数を書けなくなる。渡した値の中身の間違いと、型も出どころも正しい取り違えは見つからない

## 全体の形

```mermaid
flowchart LR
  A["assemble.ts<br/>app.use・app.show"] -->|"引数の出どころを記録"| G["graph<br/>parts・wires・untraced"]
  W["wiring.ts<br/>このアプリの決まり"] --> C["check"]
  R["library/graph.ts<br/>規則を作る関数"] --> W
  G --> C
  C --> T["テスト<br/>1つでもあれば失敗"]
  C --> D["開発サーバー<br/>console.error"]
```

たとえば「タスクを更新する操作は、必ず結果の通知を通る」は、次のグラフで、赤い経路がないことを確かめます。

```mermaid
flowchart LR
  T["タスクの保存"] -->|set| M["枝を動かす"]
  M -->|"move → act"| N["移動を知らせる<br/>announceAfter"]
  N --> O["1枚を動かす"] --> D["ドラッグの状態"] --> U["列に落とす（UI）"]
  M -.->|"通知を通らない"| D
  linkStyle 5 stroke:#c00
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. パーツの戻り値ではない関数（画面の外から来るものと、パーツを使わない純粋関数）は、`createApp` に最初に全部渡す。
3. パーツに渡す関数と store は、パーツの戻り値か、2で渡したものだけにする。間に処理を入れたいときは、アロー関数を書かずに、パーツにする。
4. つなぎ方の決まりは、`assemble.ts` の写しにしない。「この Props にはこの値」と1本ずつ書かず、機能を足しても変わらない決まりだけを `wiring.ts` に書く。
5. 決まりは、テストと開発サーバーで確かめる。本番のビルドには入れない。

規則を作る関数は4つです。

| 関数 | 確かめること | このアプリでの使い方 |
| --- | --- | --- |
| `allTraced` | 出どころのわからない関数と store を渡していない | 全部のパーツ |
| `allUsed` | どこにも渡していない戻り値がない | 「画面」のほかの全部 |
| `passesThrough` | ある戻り値が、決まったパーツを通らずに UI に届いていない | タスクの store の `set` は、`announceAfter` の `act` を通る |
| `takenTogether` | 組で使う戻り値を、片方だけ受け取ったパーツがない | タスクの store の `value` と `set`、行き先の `request` と `done` |

「表示の計算には、並べ直した配列を渡す」という決まりは、`takenTogether` で表せます。並べ直す前の `value` を受け取ってよいのは、`set` も受け取って更新するパーツだけ、と言いかえられるためです。

## 共通ライブラリ

4ファイルです。`value.ts` と `each.ts` は 037 のまま、`app.ts` は記録のしかたを直し、`graph.ts` を足しました。Mermaid の図を出す `diagram()` は、この案では使わないので外しました。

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

**`library/app.ts`** `use` と `show` の型は 001 と同じ

```ts
import { createElement, type ComponentType } from 'react'
import { useStore } from 'zustand'
import type { Graph, Output } from './graph'
import { derive, type Value } from './value'

/** Props に渡せるのは、値そのものか、その型の Value。 */
type Wires<Props> = { [K in keyof Props]?: Props[K] | Value<Props[K]> }
/** コンポーネントにない Props を渡したら、型エラーにする。 */
type OnlyKnown<Props, W> = { [K in Exclude<keyof W, keyof Props>]: never }

const isValue = (x: unknown): x is Value<unknown> =>
  typeof x === 'object' && x !== null && 'getState' in x && 'subscribe' in x
const canTrace = (x: unknown): x is object => typeof x === 'function' || isValue(x)

/** 渡されたものの中にある関数と store を、配列とオブジェクトの中まで探す。 */
const traceable = (x: unknown): object[] => {
  if (canTrace(x)) return [x]
  if (typeof x !== 'object' || x === null) return []
  const plain = Array.isArray(x) || Object.getPrototypeOf(x) === Object.prototype
  return plain ? Object.values(x).flatMap(traceable) : []
}

/** outside は、パーツの戻り値ではない関数。画面の外から来るものと、パーツを使わない純粋関数を、最初に全部渡しておく。 */
export const createApp = (outside: object) => {
  const graph: Graph = { parts: [], wires: [], untraced: [] }
  const known = new Set(traceable(outside))
  const origin = new WeakMap<object, Output>()

  const connect = (name: string, made: unknown, ui: boolean, needs: object) => {
    if (graph.parts.some((p) => p.name === name)) throw new Error(`「${name}」という名前は、もう使っている`)
    graph.parts.push({ name, made, ui, outs: [] })
    for (const [port, given] of Object.entries(needs)) {
      const found = traceable(given)
      for (const from of found.flatMap((one) => origin.get(one) ?? [])) graph.wires.push({ from, to: { part: name, port } })
      if (found.some((one) => !origin.has(one) && !known.has(one))) graph.untraced.push({ part: name, port })
    }
  }
  /** 引数をそのまま返したパーツは、出どころにしない。元のパーツからつながったままにする。 */
  const give = (part: string, out: string, given: unknown) => {
    if (!canTrace(given) || origin.has(given) || known.has(given)) return
    origin.set(given, { part, out })
    graph.parts.at(-1)!.outs.push(out)
  }

  return {
    /** 非UI のパーツを登録する。 */
    use: <Needs extends object, Gives extends object>(
      name: string,
      part: (needs: Needs) => Gives,
      needs: NoInfer<Needs>,
    ): Gives => {
      connect(name, part, false, needs)
      const gives = part(needs)
      for (const [out, given] of Object.entries(gives)) give(name, out, given)
      return gives
    },

    /** UI のパーツを登録する。ここで渡さなかった Props は、使う側が渡す Props として残る。 */
    show: <Props extends object, W extends Wires<Props>>(
      name: string,
      View: ComponentType<Props>,
      needs: W & OnlyKnown<Props, W>,
    ): ComponentType<Omit<Props, keyof W>> => {
      connect(name, View, true, needs)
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
      give(name, 'component', Connected)
      return Connected
    },

    /** ここまでに登録したパーツと、そのつながり。 */
    graph,
  }
}
```

001 の `app.ts` との違いは4つです。

- 出どころを、パーツの名前だけでなく、どの戻り値かまで記録する。
- 配列とオブジェクトの中にある関数と store も調べる。
- 出どころのわからないものを、捨てずに `untraced` に残す。001 では、間にアロー関数を書くと、つながりが黙って消えていた。
- 引数をそのまま返すパーツを挟んでも、元のパーツからのつながりを保つ。

**`library/graph.ts`**

```ts
/** パーツの戻り値。UI のパーツは、コンポーネントを component という名前で返したことにする。 */
export type Output = { part: string; out: string }
export type Input = { part: string; port: string }
export type Wire = { from: Output; to: Input }
/** made は、登録した関数かコンポーネント。同じパーツを何か所で使っても、同じ値になる。 */
export type Part = { name: string; made: unknown; ui: boolean; outs: string[] }
/** untraced は、出どころのわからない関数か store を受け取った引数。 */
export type Graph = { parts: Part[]; wires: Wire[]; untraced: Input[] }

/** 決まりに反するところを、1つずつ文にして返す。 */
export type Rule = (graph: Graph) => string[]

/** パーツの選び方。登録した名前か、パーツそのもの（使っている場所の全部）。 */
type Pick = string | ((...args: never[]) => unknown)
const matches = (pick: Pick, part: Part) => pick === part.name || pick === part.made

/** 決まりに書いたパーツか戻り値が、組み立てにない。名前を変えたときに、決まりが黙って効かなくなるのを防ぐ。 */
const missing = (of: Pick, outs: string[], parts: Part[]): string[] => {
  const found = parts.filter((part) => matches(of, part))
  if (found.length === 0) return [`決まりに書いた「${typeof of === 'string' ? of : of.name}」が、組み立てにない`]
  return found.flatMap((part) =>
    outs.filter((out) => !part.outs.includes(out)).map((out) => `決まりに書いた ${out} という戻り値が、「${part.name}」にない`),
  )
}

/** 渡す関数と store は、パーツの戻り値か、createApp に渡したものでなければならない。間に書いたアロー関数を見つける。 */
export const allTraced = (): Rule => ({ untraced }) =>
  untraced.map((x) => `「${x.part}」の ${x.port} に、出どころのわからない関数か store を渡している`)

/** パーツの戻り値は、どこかで使わなければならない。 */
export const allUsed = ({ except }: { except: Pick[] }): Rule => ({ parts, wires }) =>
  parts
    .filter((part) => !except.some((x) => matches(x, part)))
    .flatMap((part) =>
      part.outs
        .filter((out) => !wires.some((w) => w.from.part === part.name && w.from.out === out))
        .map((out) => `「${part.name}」の ${out} を、どこにも渡していない`),
    )

/** of の戻り値 outs は、1つを受け取るパーツが、残りも受け取らなければならない。 */
export const takenTogether = ({ of, outs, except = [] }: { of: Pick; outs: string[]; except?: Pick[] }): Rule =>
  ({ parts, wires }) => [
    ...missing(of, outs, parts),
    ...parts
      .filter((source) => matches(of, source))
      .flatMap((source) =>
        parts
          .filter((part) => !except.some((x) => matches(x, part)))
          .flatMap((part) => {
            const taken = (out: string) =>
              wires.some((w) => w.from.part === source.name && w.from.out === out && w.to.part === part.name)
            const got = outs.filter(taken)
            const rest = outs.filter((out) => !taken(out))
            if (got.length === 0 || rest.length === 0) return []
            return [`「${part.name}」は、「${source.name}」の ${got.join('・')} だけを受け取り、${rest.join('・')} を受け取っていない`]
          }),
      ),
  ]

/** of の戻り値 out は、via の引数 port を通らずに、UI のパーツに届いてはならない。 */
export const passesThrough = ({ of, out, via, port }: { of: Pick; out: string; via: Pick; port: string }): Rule =>
  ({ parts, wires }) => {
    const partOf = new Map(parts.map((part) => [part.name, part]))
    const seen = new Set<string>()
    /** このつながりから、via を通らずに UI のパーツに届く道を、1つだけ探す。 */
    const bypass = ({ from, to }: Wire): string | undefined => {
      const part = partOf.get(to.part)!
      if (matches(via, part) && to.port === port) return undefined
      const here = `「${from.part}」の ${from.out} → `
      if (part.ui) return `${here}「${part.name}」の ${to.port}`
      if (seen.has(part.name)) return undefined
      seen.add(part.name)
      for (const wire of wires) {
        const rest = wire.from.part === part.name ? bypass(wire) : undefined
        if (rest) return here + rest
      }
      return undefined
    }
    const paths = parts
      .filter((part) => matches(of, part))
      .flatMap((part) => wires.filter((w) => w.from.part === part.name && w.from.out === out))
      .flatMap((wire) => bypass(wire) ?? [])
    return [...missing(of, [out], parts), ...paths.map((path) => `途中で通るべきパーツを通っていない：${path}`)]
  }

export const check = (graph: Graph, rules: Rule[]): string[] => rules.flatMap((rule) => rule(graph))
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

33個です。**全部 037 のままで、1文字も直していません。** つなぎ方を確かめるために、パーツの側に書くことはありません。

| 元の案 | パーツ |
| --- | --- |
| 4つの案に共通 | `saved-value` `count-below` `branch-rows` `status-columns` `BranchList` |
| 022 フォーカスの行き先 | `go-to` `show-task` `follow-move` `find-by-name` `SearchBox` `VirtualList` `TwoPanes` |
| 028 複数選択 | `card-lookup` `move-branches` `pick-cards` `picked-rows` `PickBox` `PickBar` `WithFooter` |
| 031 並び順とドラッグ | `tree-order` `place-card` `drag-session` `Board` `DropSlot` `Draggable` `DropZone` |
| 034 結果の通知 | `announce-after` `last-message` `card-path` `LiveRegion` |
| 037 つなぎ目を合わせるもの | `CardFrame`（19行） `title-of`（9行） `move-one`（6行） |

### 037 で足したパーツ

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

028 のように `assemble.ts` に `(id, to) => move([id], to)` と書いても動きます。この案では、間のアロー関数は `allTraced` が止めるので、パーツにする必要があります。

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

**`messages.ts`** 037 と同じ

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

**`outside.ts`** 037 では `assemble.ts` にアロー関数で書いていたもの

```ts
/** フォーカスのある要素を、キーボードで操作しているか。 */
export const byKeyboard = () => document.activeElement?.matches(':focus-visible') ?? false
export const ignore = () => {}
```

**`assemble.ts`** 037 から直したのは、`createApp` の引数、アロー関数2つ、最後の戻り値、`import` だけ

```ts
import { createApp } from './library/app'
import { each } from './library/each'
import { cardMoved, cardsMoved, type PathOf } from './messages'
import { byKeyboard, ignore } from './outside'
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
  const app = createApp({ storage, byKeyboard, ignore, cardMoved, cardsMoved })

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
    byKeyboard,
  })
  const drag = app.use('ドラッグの状態', dragSession<Status>, { move })
  const cards = app.use('カードの選択', pickCards<Status>, { parentOf, neighborsOf, move: moveMany })
  const { pickedList } = app.use('選んだカードの行', pickedRows, { items: ordered, counts, picked: cards.picked })

  // UI の一覧。フォーカスの行き先は、ここにだけ渡す
  const Rows = app.show('行の一覧', VirtualList, { estimate: 22, overscan: 300, request: row.request, onReached: row.done })
  const Cards = app.show('カードの一覧', VirtualList, { estimate: 64, overscan: 300, request: card.request, onReached: card.done })
  const Picks = app.show('選んだカードの一覧', VirtualList, { estimate: 22, overscan: 300, request: null, onReached: ignore })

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

  return { Screen, graph: app.graph }
}
```

**`wiring.ts`**

```ts
import { allTraced, allUsed, check, passesThrough, takenTogether, type Graph } from './library/graph'
import { announceAfter } from './parts/announce-after'
import { goTo } from './parts/go-to'
import { treeOrder } from './parts/tree-order'

/** このアプリのつなぎ方の決まりを確かめ、反しているところを文にして返す。 */
export const checkWiring = (graph: Graph) =>
  check(graph, [
    allTraced(),
    allUsed({ except: ['画面'] }),
    // タスクを更新する操作は、必ず結果の通知を通る
    passesThrough({ of: 'タスクの保存', out: 'set', via: announceAfter, port: 'act' }),
    // 並べ直す前の配列を使うのは、タスクを更新するパーツだけ。表示の計算には ordered を渡す
    takenTogether({ of: 'タスクの保存', outs: ['value', 'set'], except: [treeOrder] }),
    // 行き先を受け取るパーツは、着いたことも同じ store に知らせる
    takenTogether({ of: goTo, outs: ['request', 'done'] }),
  ])
```

`via` や `of` には、登録した名前のほかに、パーツそのもの（`announceAfter` や `goTo`）も書けます。パーツで書いた決まりは、同じパーツを新しい場所で使っても、そのまま効きます。

**`main.tsx`** 開発サーバーでだけ、決まりに反するところをコンソールに出す

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'
import { checkWiring } from './wiring'

const { Screen, graph } = assemble(example, localStorage)
if (import.meta.env.DEV) for (const problem of checkWiring(graph)) console.error(problem)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 037 と同じ例のデータ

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

検証したのは、型では見つからないつなぎ間違いを、依存関係のグラフへの規則で見つけられるかです。結果は、**わざと作った28通りのうち、23通りを見つけました**（型では1通り、画面のテストでは17通り）。正しい組み立てを止めたのは、下に書く場合だけです。

`node scripts/try-approach.mjs approaches/040-wiring-rules /tmp/try` で、このファイルのコードを取り出し、型の確認・下の18のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### つなぎ間違いを、4つの方法で比べる

`assemble.ts` のつなぎ方を28通りに間違え、1つずつ確かめました。「画面のテスト」は 037 から引きついだ10件、「branded type」は次の節で作ったものです。

| 間違い | 件数 | 型 | 画面のテスト | branded type | グラフへの規則 |
| --- | --- | --- | --- | --- | --- |
| 037 の12通り | 12 | 0 | 12 | 8 | **10** |
| 037 で、画面のテストも通ってしまった `ordered` と `tasks.value` の取り違え | 7 | 0 | 0 | 7 | **7** |
| 決まりを書いた後に足したもの | 9 | 1 | 5 | 2 | **6** |
| 合計 | 28 | 1 | 17 | 17 | **23** |

- **037 の12通りは、コードが残っていないので、037 の説明から作り直した。** 同じ間違いでも、書き方は違うかもしれない。
- 「後に足したもの」のうち、行と一覧の `done` の取り違えは、決まりを書くときに想定していた。残りの8件は想定していない。
- **画面のテストは通り、規則だけが見つけたのは9件。** 上の7件と、`done` の取り違え、サマリーにカード用の一覧を渡した間違い。ほかに、「外す」ボタンへ `toggle` を渡した間違いは、型でも見つかった。

規則が見つけられなかったのは、次の5通りです。

| 見つからなかった間違い | 理由 | ほかの方法 |
| --- | --- | --- |
| 選んだ枝の代わりに、最初の枝の ID を渡す | 文字列には出どころがなく、選んだ枝の store はサマリーでも使われている | 画面のテスト |
| ボードに出ている階層の数を間違える | 値の中身の間違い | 画面のテスト |
| 行とカードの行き先を入れかえる | どちらも出どころが正しく、型も同じ | 画面のテスト |
| 検索で選んだときに、カードへ移らず枝だけを選ぶ | 同じ | 画面のテスト |
| 通知を二重に包む | 通るべきパーツは通っている | **どれでも見つからない** |

エラーは、次のように経路を出します。

```
途中で通るべきパーツを通っていない：「タスクの保存」の set → 「順番を変える」の place → 「間に落とす」の onPlace
「枝の行」は、「タスクの保存」の value だけを受け取り、set を受け取っていない
```

### 間にアロー関数を書かれたとき

| 書き方 | `allTraced` | `assemble.ts` のアロー関数を数えるテスト |
| --- | --- | --- |
| `{ move: (id, to) => update([id], to) }` と、引数に直接書く | 見つかる | 見つかる |
| `app.use('…', () => ({ move: (id, to) => update([id], to) }), {})` と、入力なしのパーツに見せる | **見つからない** | 見つかる |

グラフには、関数が外側の変数を使っているかは出ません。そのため、`assemble.ts` のアロー関数が `assemble` 自身の1つだけであることを、ソースの文字列を数えるテストで守ります。

### branded type で同じことを表す

029 の方法で、「並べ直した配列」「並べ直す前の配列」「結果を知らせる関数」を型で表した形も作りました。

| | グラフへの規則（この案） | branded type |
| --- | --- | --- |
| 直すパーツ | 0個 | 19個（33個のうち） |
| 書く量 | `wiring.ts` 17行と、`graph.ts` 86行 | 型の定義10行と、パーツの中の41行 |
| 28通りのうち見つかったもの | 23 | 17 |
| 間違いが分かるとき | テストか開発サーバーを動かしたとき | エディターで書いたとき |
| 入力なしのパーツに見せたアロー関数 | 見つからない | 見つかる |

branded type では、`move-one` や `follow-move` のように関数を包むパーツが、「知らせる関数を受け取ったら、知らせる関数を返す」と自分で宣言し直します。宣言は `as` なので、中で呼び忘れても型は通ります。規則だけが見つけたのは、つなぎ忘れや、`request` と `done` の組の間違いです。

### 正しい組み立てを止めないか

- **この `assemble.ts` では、エラーは0件。** パーツは39か所、つながりは87本。
- **正しく作りかえた3通りも、0件。** 複数選択（028）を外す、通知を操作ごとに外側で包む、件数の計算を2か所に分ける。どれも `wiring.ts` は直していない。
- **フォーカスの行き先（022）か、結果の通知（034）を外すと、エラーになる。** `goTo` が組み立てにない、通知を通っていない、と出る。機能を外すときは、その機能の決まりも `wiring.ts` から外す必要がある。並び順（031）を外した形は試していない。
- **並び順によらない計算に、並べ直す前の配列を渡しても止める。** `count-below` は、どちらを渡しても結果が同じなので、止めなくても困らない。

これまでの案のうち、001 と同じ `app.ts` を使う21件でも試しました。`app.ts` だけをこの案のものに替え、このアプリに限らない `allTraced` と `allUsed` を当てました。

| | 件数 |
| --- | --- |
| `allTraced` が見つけた引数（どの案にもある `storage` は除く） | 15の案の48か所 |
| 　うち、パーツの戻り値を `assemble.ts` の中で包んでいて、図からつながりが消えていたもの | **8つの案の17か所** |
| 　うち、`createApp` に渡せば済む、外から来る関数や純粋関数 | 31か所 |
| `allUsed` が見つけた戻り値 | 6つの案の9個 |
| 　うち、上の消えたつながりのせいで、使っていないように見えたもの | 7個 |
| 　うち、本当に使っていないが、間違いではないもの | 2個 |

- **つなぎ間違いは、1つも見つからなかった。** 見つかったのは、`diagram()` の図に出ていなかったつながり。
- 21件の元のテストは、024 の1件を除いて通った。その1件はファイルの一覧を確かめるテストで、試すために足したファイルを数えて失敗した。

### 時間と、本番のビルド

- 組み立ては、1,100件で0.4ミリ秒、11,000件で2.6ミリ秒。決まりを全部確かめるのは0.1ミリ秒（jsdom、60回の中央値）。037 の組み立ての時間とは比べていない。
- 本番のビルドの JavaScript に、規則のエラーの文が入っていないことを、文字列を検索して確かめた。

### 画面で動かす

Chromium（1,280×800）で、サマリーから枝を選び、2つの階層のボードを見ながら、上位の「古いデータの移行」を「終わった」へ動かすと、サマリーの件数が 2 / 7 から 4 / 7 になりました。ドラッグでも動き、通知の文も出ました。開発サーバーでは、正しい組み立てならコンソールは空で、ドラッグの通知を外すと、上の形の文が1つ出ました。

規則と記録のコードの条件を22か所で1つずつ外すと、22通りともテストが失敗しました。

**`app.test.tsx`** はじめの10件は 037 と同じ

```tsx
import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { each } from './library/each'
import { allTraced, allUsed, check, passesThrough, takenTogether } from './library/graph'
import { state } from './library/value'
import { cardsMoved } from './messages'
import { announceAfter } from './parts/announce-after'
import { CardFrame } from './parts/CardFrame'
import { DropSlot } from './parts/DropSlot'
import { PickBox } from './parts/PickBox'
import { checkWiring } from './wiring'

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
  const { Screen } = assemble(tasks, storage)
  render(<Screen />)
  return { storage }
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
  const app = createApp({})
  const { value: look } = state((_: string) => [])
  const say = () => {}
  const act = (to: 'done') => void to
  // @ts-expect-error まとめて動かす操作の外側で包むと、動かしたカードの ID を受け取れない
  void (() => app.use('通知', announceAfter, { act, look, describe: cardsMoved, say }))
  const Pick = each(PickBox)
  // @ts-expect-error 選べる枠を、値をつながずに内側へ渡した
  void (() => app.show('枠', CardFrame, { titleOf: () => '', Outer: DropSlot, Inner: Pick }))
})

test('組み立てが、つなぎ方の決まりを全部守っている', () => {
  expect(checkWiring(assemble(example, memory()).graph)).toEqual([])
})

test('assemble.ts のアロー関数は、assemble だけ。パーツの間に入れる処理は、パーツにする', () => {
  const source = Object.values(import.meta.glob<string>('./assemble.ts', { query: '?raw', import: 'default', eager: true }))[0]!
  expect(source.match(/=>/g)).toHaveLength(1)
})

/** 決まりだけを確かめる小さいアプリ。a の set を、log の act を通して view に渡すのが正しい。 */
const small = (outside: object = {}) => {
  const app = createApp(outside)
  const a = app.use('a', () => state(0), {})
  const wrap = ({ act }: { act: (n: number) => void; other?: (n: number) => void }) => ({ run: (n: number) => act(n) })
  const log = ({ act }: Parameters<typeof wrap>[0]) => wrap({ act })
  const View = (_: { onSet: (n: number) => void; value?: number; list?: { on: (n: number) => void }[] }) => null
  return { app, a, wrap, log, View }
}

test('出どころのわからない関数と store を、配列とオブジェクトの中からも見つける', () => {
  const pure = () => {}
  const { app, a, View } = small({ kept: { pure } })
  app.show('正しい', View, { onSet: a.set, value: a.value, list: [{ on: pure }] })
  expect(check(app.graph, [allTraced()])).toEqual([])
  app.show('間違い', View, { onSet: (n: number) => a.set(n), value: state(1).value, list: [{ on: (n: number) => a.set(n) }] })
  expect(app.graph.untraced).toEqual(['onSet', 'value', 'list'].map((port) => ({ part: '間違い', port })))
  expect(check(app.graph, [allTraced()])[0]).toBe('「間違い」の onSet に、出どころのわからない関数か store を渡している')
  expect(app.graph.wires.filter((w) => w.to.part === '正しい')).toHaveLength(2)
})

test('どこにも渡していない戻り値を見つける', () => {
  const { app, a, View } = small()
  app.show('b', View, { onSet: a.set })
  expect(check(app.graph, [allUsed({ except: ['b'] })])).toEqual(['「a」の value を、どこにも渡していない'])
  expect(check(app.graph, [allUsed({ except: [View] })])).toHaveLength(1)
})

test('決まったパーツを通らずに UI に届く道を見つけ、途中のパーツを順に出す', () => {
  const { app, a, wrap, log, View } = small()
  const rule = passesThrough({ of: 'a', out: 'set', via: log, port: 'act' })
  const logged = app.use('記録', log, { act: a.set })
  const after = app.use('その後', wrap, { act: logged.run })
  app.show('正しい', View, { onSet: after.run, value: a.value })
  expect(check(app.graph, [rule])).toEqual([])
  const raw = app.use('直接', wrap, { act: a.set })
  const beside = app.use('別の引数', log, { act: logged.run, other: raw.run })
  app.show('間違い', View, { onSet: beside.run })
  expect(check(app.graph, [rule])).toEqual([
    '途中で通るべきパーツを通っていない：「a」の set → 「直接」の run → 「別の引数」の run → 「間違い」の onSet',
  ])
})

test('引数をそのまま返すパーツを挟んでも、元のパーツからのつながりが残る', () => {
  const { app, a, log, View } = small()
  const same = app.use('素通し', (needs: { set: (n: number) => void }) => needs, { set: a.set })
  app.show('間違い', View, { onSet: same.set })
  expect(check(app.graph, [passesThrough({ of: 'a', out: 'set', via: log, port: 'act' })])).toEqual([
    '途中で通るべきパーツを通っていない：「a」の set → 「間違い」の onSet',
  ])
})

test('組で受け取るはずの戻り値を、片方だけ受け取ったパーツを見つける', () => {
  const { app, a, View } = small()
  const One = (_: { value: number }) => null
  const rule = (except: (typeof One)[] = []) => takenTogether({ of: 'a', outs: ['value', 'set'], except })
  app.show('両方', View, { onSet: a.set, value: a.value })
  app.show('片方', One, { value: a.value })
  expect(check(app.graph, [rule()])).toEqual(['「片方」は、「a」の value だけを受け取り、set を受け取っていない'])
  expect(check(app.graph, [rule([One])])).toEqual([])
})

test('決まりに書いたパーツや戻り値が組み立てにないと、黙って通さずに知らせる', () => {
  const { app, a, log, View } = small()
  app.show('b', View, { onSet: a.set, value: a.value })
  const rules = [passesThrough({ of: 'a2', out: 'set', via: View, port: 'onSet' }), takenTogether({ of: 'a', outs: ['value', 'save'] })]
  expect(check(app.graph, rules)).toEqual([
    '決まりに書いた「a2」が、組み立てにない',
    '決まりに書いた save という戻り値が、「a」にない',
    '「b」は、「a」の value だけを受け取り、save を受け取っていない',
  ])
  expect(check(app.graph, [takenTogether({ of: log, outs: ['run'] })])).toEqual(['決まりに書いた「log」が、組み立てにない'])
})
```

## ほかの方式との違い

| | [001 引数と戻り値の型](../001-typed-ports/README.md) | [026 契約テスト](../026-contract-tests/README.md) | [029 branded type](../029-branded-types/README.md) | 040 この案 |
| --- | --- | --- | --- | --- |
| 確かめるもの | 渡した値の型 | 1つのパーツの動作 | 1つの値の前提 | パーツどうしのつながり方 |
| 分かるとき | 型の確認 | テスト | 型の確認 | 組み立てを実行したとき（テストと開発サーバー） |
| 決まりを書く場所 | 各パーツの引数 | 役割ごとの契約のファイル | 共通ライブラリの型と、各パーツの引数 | `wiring.ts` の1か所 |
| パーツを直すか | — | 直さない | 直す | 直さない |

## 弱い点とオーナーの指摘

弱い点：

- **値の中身の間違いは見つからない。** 階層の数や、store の代わりに渡した固定の ID は、画面のテストで守る。
- **パーツの中は見ていない。** 引数のどれかを受け取れば、戻り値の全部がそれを使うとみなす。そのため、エラーの経路の終わりが、実際に更新する関数ではなく、同じパーツの別の戻り値になることがある。`announceAfter` が本当に知らせるかも、パーツのテストで確かめる。
- **決まりは、`wiring.ts` に書いた分しか守られない。** 書き忘れても、何も知らせない。
- **決まりに書くパーツの名前と戻り値の名前は、ただの文字列。** 名前を変えて `wiring.ts` を直し忘れても、型エラーにはならない。テストを動かすと、組み立てにないと分かる。
- **機能を足し外しするとき、`assemble.ts` と `wiring.ts` の2か所を直す。** 機能ごとに、組み立てと決まりを1つのファイルにまとめる形を、次の題（A-043）にした。
- **`assemble.ts` に、アロー関数を1つも書けない。** 1行で済む変換も、パーツか `outside.ts` に分ける。
- **ソースの文字列を数えるテストは粗い。** 文字列やコメントの中の `=>` も数える。
- **組み立ての中で条件によってつなぎ方を変えると、実行した側しか確かめられない。** このアプリにはないので、試していない。
- **037 の、フォーカスが移ったときの読み上げの問題は、直していない。**

オーナーの指摘：まだありません。
