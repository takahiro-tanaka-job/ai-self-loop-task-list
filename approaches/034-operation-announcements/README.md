# 034 操作の結果を、アクションを包む関数で文にして、live region で知らせる

## 狙い

アクションを1つの関数で包み、実行の前後の state の差から結果の文を作って、ARIA live region でスクリーンリーダーに知らせるアーキテクチャです。

- **構成**：031 の依存性注入に、非UI のパーツを3つ足す。`announce-after` はアクションを包み、`card-path` はカードの列・位置・件数を計算し、`last-message` は最後の文を持つ。UI には、文を `role="status"` に出す `LiveRegion` を足す。文の作り方は、組み立ての `messages.ts` に純粋関数で書く
- **状態の持ち方**：store に足すのは、最後に知らせた文とその番号だけで、保存しない。カードの列・位置・件数は派生状態
- **データフロー**：ボタンかドロップ → 包んだアクション → 前の state を読む → 元のアクション → 後の state を読む → 差から文を作る → 文の store → `LiveRegion` → スクリーンリーダー
- **依存の向き**：パーツどうしは import しない。動かすパーツとボードは、知らせていることを知らない。どのアクションを包むかと、どんな文にするかは、組み立てだけが決める
- **トレードオフ**：031 のパーツを直さずに、ボタンでもドラッグでも同じ文を知らせられ、利用者の操作ではない変化は知らせない。一方、知らせたいアクションは1つずつ包む必要があり、包み忘れは型では見つからない。返事を待つ操作には使えない

## 全体の形

```mermaid
flowchart LR
  U["Board・DropSlot・DropZone<br/>（031 のまま）"]
  W["announce-after<br/>アクションを包む"]
  M["move-branch・place-card<br/>（031 のまま）"]
  T[("タスクの store")]
  P["card-path<br/>列・位置・件数"]
  D["messages.ts（組み立て）<br/>前後の差から文を作る"]
  L[("last-message<br/>最後の文と番号")]
  R["LiveRegion<br/>role=status"]
  U -->|"onMove・onPlace"| W
  W -->|act| M
  M --> T
  T --> P
  P -->|"前と後の look"| W
  D -->|describe| W
  W -->|say| L
  L -->|message| R
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. 文は、操作の名前からではなく、前後の state の差から作る。ボタンとドラッグで文が食い違わず、親の列が変わったような、操作の先で起きたことも同じように書ける。
3. 包むのは、利用者の1回の操作に当たるアクション。中で何回 store を更新しても、文は1つになる。
4. `role="status"` の要素は1つだけ、最初の文より前から DOM に置く。スクリーンリーダーは、すでにある領域の変化を知らせる仕組みのため。
5. 同じ文が続くときも、DOM の文字を必ず変える。変わらなければ、2回目は読み上げられない。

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

19個です。15個は 031 のまま、4個を足しました。直したパーツはありません。

| パーツ | Props・引数 | 変更 |
| --- | --- | --- |
| 031 の15個 | 031 と同じ | なし |
| `announce-after` アクションを包み、結果を知らせる | `act` `look` `describe` `say` | 新規（22行） |
| `last-message` 最後に知らせた文を持つ | なし | 新規（8行） |
| `card-path` カードと、その上のタスクの列・位置・件数 | `items` `counts` `columnsOf` | 新規（33行） |
| `LiveRegion` 画面と、文を知らせる領域を並べる | `message` `Page` | 新規（16行） |

### 足したパーツ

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

タスクのことは何も知りません。`look` に渡した `Value` を、アクションの前と後に `getState()` で読むだけです。どちらも同じ参照なら、何も変わらなかったとみなして知らせません。アクションが例外を投げたときも、知らせずにそのまま上へ伝わります。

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

値ではなく関数を持つ派生状態にしたので、全部のカードの分を先に計算することはありません。前の state から作った関数は、更新した後に呼んでも、前の結果を返します。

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

- **1回おきに、文の後ろに改行しない空白（U+00A0）を付けます。** 同じ文が続いたときに DOM の文字を変えるためです。`key` を変えて要素を作り直す形では、足りませんでした（「確かめたこと」）。
- **画面には出しません。** `display: none` や `hidden` にすると読み上げの対象からも外れるので、1px に切り抜いています。
- **`assertive` ではなく `role="status"`（`polite`）にしました。** 結果の確認なので、読み上げの途中に割り込ませません。

### 031 のままのパーツ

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

## 組み立て

031 との違いは、4個のパーツをつなぎ、`Board`・`DropSlot`・`drag-session` に、包んだアクションを渡したことです。

**`messages.ts`** 前後の差から文を作る関数。知らせ方を変えるときは、ここだけを直す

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
```

知らせるのは、動かしたカードの列と位置、件数、列が変わった上位のタスクです。件数は、動かしたカードとその親に絞りました。深い枝で動かすたびに、いちばん上までの件数を全部読み上げると長すぎるためです。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { cardMoved, type PathOf } from './messages'
import { announceAfter } from './parts/announce-after'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { cardPath } from './parts/card-path'
import { countBelow } from './parts/count-below'
import { Draggable } from './parts/Draggable'
import { dragSession } from './parts/drag-session'
import { DropSlot } from './parts/DropSlot'
import { DropZone } from './parts/DropZone'
import { lastMessage } from './parts/last-message'
import { LiveRegion } from './parts/LiveRegion'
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

  // 計算
  const { ordered } = app.use('木の順番', treeOrder<Task>, { items: tasks.value })
  const { counts } = app.use('下の件数', countBelow, { items: ordered })
  const { rows } = app.use('枝の行', branchRows, { items: ordered, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: ordered, counts })
  const { pathOf } = app.use('カードの位置', cardPath, { items: ordered, counts, columnsOf })

  // 操作。結果を知らせるものは、announce-after で包んでから渡す
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { place } = app.use('順番を変える', placeCard<Task>, { items: tasks.value, save: tasks.set })
  const { message, say } = app.use('最後の通知', lastMessage, {})
  const tell = { look: pathOf, describe: cardMoved, say }
  const { run: onMove } = app.use('移動を知らせる', announceAfter<Parameters<typeof move>, PathOf>, { act: move, ...tell })
  const { run: onPlace } = app.use('順番を知らせる', announceAfter<Parameters<typeof place>, PathOf>, { act: place, ...tell })
  const { dragged, start, end, dropOn } = app.use('ドラッグの状態', dragSession<Status>, { move: onMove })

  // UI。つかむ側（Grab）と落とす側（Slot と Drop）は、互いを知らない
  const Rows = app.show('行の一覧', VirtualList, { estimate: 22, overscan: 300 })
  const Cards = app.show('カードの一覧', VirtualList, { estimate: 64, overscan: 300 })
  const Grab = app.show('つかむ', Draggable, { onStart: start, onEnd: end })
  const Slot = app.show('間に落とす', DropSlot, { dragged, onPlace })
  const Drop = app.show('落とす', DropZone<Status>, { dragged, onDrop: dropOn })
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set, List: Rows })
  const Inside = app.show('内側のボード', Board<Status>, {
    columnsOf,
    onMove,
    onPlace,
    List: Cards,
    Slot,
    Grab,
    Drop,
  })
  const Outside = app.show('外側のボード', Board<Status>, {
    columnsOf,
    onMove,
    onPlace,
    rootId: picked.value,
    Inside,
    List: Cards,
    Slot,
    Grab,
    Drop,
  })
  const Panes = app.show('左右に並べる', TwoPanes, { Left: Summary, Right: Outside })
  const Screen = app.show('画面', LiveRegion, { message, Page: Panes })

  return { Screen, diagram: app.diagram }
}
```

`diagram()` が、この組み立てから出した図です。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["選んだ枝の保存"]
  p3["木の順番"]
  p4["下の件数"]
  p5["枝の行"]
  p6["状態の列"]
  p7["カードの位置"]
  p8["枝を動かす"]
  p9["順番を変える"]
  p10["最後の通知"]
  p11["移動を知らせる"]
  p12["順番を知らせる"]
  p13["ドラッグの状態"]
  p14["行の一覧"]
  p15["カードの一覧"]
  p16["つかむ"]
  p17["間に落とす"]
  p18["落とす"]
  p19["サマリー"]
  p20["内側のボード"]
  p21["外側のボード"]
  p22["左右に並べる"]
  p23["画面"]
  p1 -->|items| p3
  p3 -->|items| p4
  p3 -->|items| p5
  p4 -->|counts| p5
  p3 -->|items| p6
  p4 -->|counts| p6
  p3 -->|items| p7
  p4 -->|counts| p7
  p6 -->|columnsOf| p7
  p1 -->|items| p8
  p1 -->|save| p8
  p1 -->|items| p9
  p1 -->|save| p9
  p8 -->|act| p11
  p7 -->|look| p11
  p10 -->|say| p11
  p9 -->|act| p12
  p7 -->|look| p12
  p10 -->|say| p12
  p11 -->|move| p13
  p13 -->|onStart| p16
  p13 -->|onEnd| p16
  p13 -->|dragged| p17
  p12 -->|onPlace| p17
  p13 -->|dragged| p18
  p13 -->|onDrop| p18
  p5 -->|rows| p19
  p2 -->|pickedId| p19
  p2 -->|onPick| p19
  p14 -->|List| p19
  p6 -->|columnsOf| p20
  p11 -->|onMove| p20
  p12 -->|onPlace| p20
  p15 -->|List| p20
  p17 -->|Slot| p20
  p16 -->|Grab| p20
  p18 -->|Drop| p20
  p6 -->|columnsOf| p21
  p11 -->|onMove| p21
  p12 -->|onPlace| p21
  p2 -->|rootId| p21
  p20 -->|Inside| p21
  p15 -->|List| p21
  p17 -->|Slot| p21
  p16 -->|Grab| p21
  p18 -->|Drop| p21
  p19 -->|Left| p22
  p21 -->|Right| p22
  p10 -->|message| p23
  p22 -->|Page| p23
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

検証したのは、操作の結果を知らせる仕組みを、動かすパーツにもボードにも手を入れずに足せるかです。結果は、**足せました。031 の15個のパーツは1文字も直していません**。

`node scripts/try-approach.mjs approaches/034-operation-announcements /tmp/try` で、このファイルのコードを取り出し、型の確認・下の10のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 知らせる経路を、3つの形で比べる

同じアプリを、知らせる経路だけ替えて作りました。

| | 動かすパーツが文を渡す | アクションを包む（この案） | store を購読する |
| --- | --- | --- | --- |
| 直した、031 のパーツ | 2個（`move-branch` 4行、`place-card` 5行） | 0個 | 0個 |
| 1枚を動かしたとき | 1文 | 1文 | 1文 |
| 3枚を順に動かす、1つの操作 | 3文 | 1文（操作ごと包む） | 3文 |
| 包んでいない更新（前の state に戻すなど） | 知らせない | 知らせない | **操作した結果のように知らせる** |
| 動かしたカードが分かるか | 分かる | 分かる（引数で受け取る） | 差から推測する。上位のカードでは 1,423回のうち 1,107回（78%）しか当たらない |

- **購読する形は、「何が変わったか」は分かっても「何をしたか」が分からない。** 終わっていない作業が1件だけの上位を「終わった」へ動かすと、その作業だけを動かしたときと、store の変化が同じになる。
- **購読する形が向くのは、ほかの人やほかのタブの変化も知らせたいとき。** この案は、それを知らせない。
- 「動かすパーツが文を渡す」形は、動かすパーツを足すたびに、そのパーツにも知らせる処理を書く。

推測の回数は、200件の木を10個作り、最も近い共通の上位のタスクを「動かしたカード」とみなして数えました。

### スクリーンリーダーで読み上げる

Orca 46.1（Linux のスクリーンリーダー）を、画面を出した Chromium につないで動かしました。音は出さず、Orca が読み上げに渡した文をログで見ました。**確かめたのは、この組み合わせだけです。** NVDA、JAWS、VoiceOver、Firefox、Safari では動かしていません。

例のアプリで7回押し、結果が変わった6回とも、`LiveRegion` の文がそのまま読み上げられました。端のカードで `↑` を押した1回は、何も読み上げません。

次に、同じ文を1.2秒おきに3回出し、形ごとに何回読み上げられるかを比べました。

| 形 | 読み上げた回数 |
| --- | --- |
| 同じ文をそのまま入れる | 3回のうち1回 |
| `<span>` の `key` を変えて作り直す | 3回のうち1回 |
| `<p>` の `key` を変えて作り直す（`role="status"` でも `role="log"` でも） | 3回のうち2回 |
| 2つの領域に、交互に入れる | 3回のうち1回 |
| いちど空にして、0.1秒後に入れる | 3回のうち1回 |
| **1回おきに、後ろに空白を付ける（この案）** | **3回のうち3回** |

- **DOM が変わっても、読み上げられるとは限らない。** `<span>` を作り直しても、Chromium は「文字が変わった」とは伝えなかった。`<p>` を作り直すか、2つの領域を使えば伝わるが、今度は Orca が、直前と同じ文を重複とみなして飛ばした。
- はじめは `<span>` の `key` で作り、jsdom のテストも通っていた。間違いは、Orca をつないで初めて見つかった。

### 画面で動かす

Chromium（1,280×800、ヘッドレス）で、不規則に選んだボタンを押しました。

- **知らせた文は、いつも合う。** 11件と1,102件（上位242件）の例で、列の移動を178回、入れかえを78回行い、保存されたタスクから別に計算した文と、256回とも一致した。枝を選んだ62回は、どれも文が変わらなかった。
- **アクセシビリティツリーに出る。** `role="status"` の要素は1つで、知らせた文が入っていた。
- **速さはほとんど変わらない。** 動かしてから派生状態を読み終わるまでの中央値は、1,102件で0.57ミリ秒が0.69ミリ秒に、11,020件で8.2ミリ秒が10.3ミリ秒になった（Node.js、80回）。

作りながら分かったこと：

- **列を動かすと、フォーカスが失われる。** 178回とも、押したボタンのある要素が DOM から消え、フォーカスが `body` に移った。結果は聞こえても、続けて操作するには、カードを探し直すことになる。
- **画面に出ていないカードの変化も知らせられる。** 枝を絞り込んでいると、その上のカードの列が変わっても画面には出ない。state から文を作るので、「受注の受付は、「これから」へ移動」のように知らせられた。

**`app.test.tsx`**

```tsx
import { cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { state } from './library/value'
import { cardMoved } from './messages'
import { announceAfter } from './parts/announce-after'
import { cardPath } from './parts/card-path'
import { countBelow } from './parts/count-below'
import { lastMessage } from './parts/last-message'
import { LiveRegion } from './parts/LiveRegion'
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
const open = (storage = memory()) => {
  const { Screen } = assemble(example, storage)
  render(<Screen />)
}
const card = (title: string) => screen.getByRole('article', { name: title })
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const announced = () => screen.getByRole('status').textContent!.trim()

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(19)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('上位のカードを動かすと、サマリーの件数が変わり、列・位置・件数を知らせる', () => {
  open()
  press('古いデータの移行を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(announced()).toBe(
    '古いデータの移行は、「終わった」の1件中1番目、作業2件中2件が完了。受注システムの入れ替えは、作業7件中4件が完了。',
  )
})

test('内側のボードで動かすと、親のカードの列が変わったことも知らせる', () => {
  open()
  press('取引先の移行を終わったへ')
  expect(card('古いデータの移行').closest('section')!.ariaLabel).toBe('進行中')
  expect(announced()).toBe('取引先の移行は、「終わった」の1件中1番目。古いデータの移行は、「進行中」へ移動、作業2件中1件が完了。')
})

test('枝を選んでも知らせない。選んだ枝より上のカードの列が変わったら知らせる', () => {
  open()
  press('画面の設計をこれからへ')
  const before = announced()
  fireEvent.click(branch(/^入力の確認/))
  expect(announced()).toBe(before)
  press('在庫との照合をこれからへ')
  press('必須の項目をこれからへ')
  // 受注の受付のカードは、いまの画面には出ていない
  expect(screen.queryByRole('article', { name: '受注の受付' })).toBeNull()
  expect(announced()).toBe(
    '必須の項目は、「これから」の3件中1番目。入力の確認は、「これから」へ移動、作業3件中0件が完了。受注の受付は、「これから」へ移動、作業4件中0件が完了。',
  )
})

test('入れかえると、何番目になったかだけを知らせる。端で押しても知らせない', () => {
  open()
  press('取引先の移行を上へ')
  expect(announced()).toBe('')
  press('取引先の移行を下へ')
  expect(announced()).toBe('取引先の移行は、「これから」の2件中2番目。')
})

const dataTransfer = { setData: () => {} }
const drop = (title: string, to: string, clientY: number) => {
  fireEvent.dragStart(card(title).parentElement!, { dataTransfer })
  // jsdom には DragEvent がないので、clientY は自分で付ける
  const event = createEvent.dragOver(card(to), { dataTransfer })
  Object.defineProperty(event, 'clientY', { value: clientY })
  fireEvent(card(to), event)
  fireEvent.drop(card(to), { dataTransfer })
  fireEvent.dragEnd(card(title).parentElement!)
}

test('ドラッグで列を変えても、入れかえても、ボタンと同じように知らせる', () => {
  open()
  drop('古いデータの移行', '利用者への案内', 700)
  expect(announced()).toBe('古いデータの移行は、「これから」の2件中2番目。')
  drop('古いデータの移行', '受注の受付', 700)
  expect(announced()).toBe('古いデータの移行は、「進行中」の2件中2番目。')
})

test('知らせる場所は、最初の文より前から DOM に1つだけあり、同じ文が続いても文字が変わる', () => {
  const Page = () => <p>画面</p>
  const { rerender } = render(<LiveRegion message={{ id: 0, text: '' }} Page={Page} />)
  const region = screen.getByRole('status')
  const seen = [1, 2, 3].map((id) => {
    rerender(<LiveRegion message={{ id, text: '同じ文' }} Page={Page} />)
    expect(screen.getByRole('status')).toBe(region)
    return region.textContent!
  })
  expect(seen.map((text) => text.trim())).toEqual(['同じ文', '同じ文', '同じ文'])
  expect(seen[0]).not.toBe(seen[1])
  expect(seen[1]).not.toBe(seen[2])
})

let seed = 1
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
const STATUSES = ['todo', 'doing', 'done'] as const

/** 深さも件数もばらばらの木。 */
const makeTree = (count: number) =>
  Array.from({ length: count }, (_, i): Task => ({
    id: `n${i}`,
    parentId: i === 0 ? null : `n${random(Math.min(i, 12))}`,
    rank: i,
    title: `作業${i}`,
    status: STATUSES[random(3)]!,
  }))
const parts = (first: Task[]) => {
  const { value: items, set } = state(first)
  const { ordered } = treeOrder({ items })
  const { counts } = countBelow({ items: ordered })
  const { columnsOf } = statusColumns({ items: ordered, counts })
  const { pathOf } = cardPath({ items: ordered, counts, columnsOf })
  return { items, set, pathOf, ...placeCard({ items, save: set }), ...moveBranch({ items, save: set }) }
}

test('不規則に動かしても、列・位置・件数が、別に計算した結果と合う', () => {
  for (let round = 0; round < 5; round++) {
    const app = parts(makeTree(80))
    for (let step = 0; step < 100; step++) {
      const { id, parentId } = app.items.getState()[1 + random(79)]!
      const siblings = app.items.getState().filter((t) => t.parentId === parentId)
      if (random(2)) app.move(id, STATUSES[random(3)]!)
      else app.place(id, random(2) ? 'before' : 'after', siblings[random(siblings.length)]!.id)

      const all = app.items.getState()
      const leaves = (of: string): Task[] => {
        const children = all.filter((t) => t.parentId === of)
        return children.length ? children.flatMap((t) => leaves(t.id)) : all.filter((t) => t.id === of)
      }
      const columnOf = (of: string) => {
        const found = new Set(leaves(of).map((t) => t.status))
        return found.size > 1 || found.has('doing') ? '進行中' : found.has('done') ? '終わった' : 'これから'
      }
      const steps = app.pathOf.getState()(id)
      expect(steps.at(-1)).toMatchObject({ id: 'n0', place: null })
      for (const { id: own, done, total, place } of steps) {
        expect([done, total]).toEqual([leaves(own).filter((t) => t.status === 'done').length, leaves(own).length])
        if (!place) continue
        const above = all.find((t) => t.id === own)!.parentId
        const column = all
          .filter((t) => t.parentId === above && columnOf(t.id) === columnOf(own))
          .sort((a, b) => a.rank - b.rank)
          .map((t) => t.id)
        expect(place).toMatchObject({ column: columnOf(own), at: column.indexOf(own) + 1, size: column.length })
      }
    }
  }
})

test('知らせるのは包んだアクションの結果だけ。中で何回更新しても、1つの文になる', () => {
  const { pathOf, move, set, items } = parts(example)
  const { message, say } = lastMessage()
  const seen: string[] = []
  const ids = new Set<number>()
  message.subscribe((now) => {
    seen.push(now.text)
    ids.add(now.id)
  })
  const tell = { look: pathOf, describe: cardMoved, say }
  const { run } = announceAfter({
    ...tell,
    act: (id: string) => {
      move(id, 'todo')
      move(id, 'done')
    },
  })
  run('t8')
  expect(seen).toHaveLength(1)
  run('t8') // 結果は同じだが、更新はしたので、もう一度知らせる
  expect(seen[1]).toBe('古いデータの移行は、「終わった」の1件中1番目。')
  expect(ids.size).toBe(2)
  expect(ids.size).toBe(2)
  set(example) // 読み込み直しのような、包んでいない更新
  expect(seen).toHaveLength(2)
  const { run: nothing } = announceAfter({ ...tell, act: (id: string) => void id })
  nothing('t8')
  expect(items.getState()).toBe(example)
  expect(seen).toHaveLength(2)
})

test('つなぎ間違いは、型エラーになる', () => {
  const app = createApp()
  const { pathOf, place } = parts(example)
  const { say } = lastMessage()
  type Look = ReturnType<typeof pathOf.getState>
  type Args = Parameters<typeof place>
  // @ts-expect-error 文を作る関数が読む state と、渡した state が違う
  void (() => app.use('通知', announceAfter<Args, Look>, { act: place, look: state(0).value, describe: cardMoved, say }))
  // @ts-expect-error 文を渡す先がない
  void (() => app.use('通知', announceAfter<Args, Look>, { act: place, look: pathOf, describe: cardMoved }))
  // @ts-expect-error 包む関数の引数に、カードの ID がない
  void (() => announceAfter({ act: () => {}, look: pathOf, describe: cardMoved, say }))
  // @ts-expect-error 画面を渡し忘れた
  void (() => <LiveRegion message={{ id: 0, text: '' }} />)
})
```

守りを1つずつ外すと、テストが失敗することも確かめました。前の state を後で読む・変わらなくても知らせる・空文字でも知らせる・空白を付けない・いつも空白を付ける・番号を増やさない・文があるときだけ領域を置く・位置を0から数える・上のタスクをたどらない・全部の列の枚数を数える・親の列の移動を省く・同じ件数でも知らせる・上の件数を全部知らせる・作業1件の件数も知らせる・移動のドラッグを包まない・入れかえのドラッグを包まない、の16通りです。031 のままのパーツだけを確かめるテストは、031 に載せたので、ここでは省きました。

## ほかの方式との違い

| | [022 行き先を state に入れる](../022-reveal-requests/README.md) | [030 文言の Props](../030-wording-props/README.md) | [031 並び順](../031-fractional-order/README.md) | 034 この案 |
| --- | --- | --- | --- | --- |
| 扱うもの | フォーカスとスクロールの行き先 | 画面に出す文の渡し方 | カードの順番 | 操作の結果を知らせる経路 |
| 操作の結果を知る方法 | フォーカスが、動かしたカードに付いていく | 画面を見る | 画面を見る | 文で読み上げられる |
| アクションとの関係 | アクションの後に行き先を頼む | 関係しない | アクションを足す | アクションを包む |

## 弱い点とオーナーの指摘

弱い点：

- **包み忘れは、型では見つからない。** 包む前の `move` も、包んだ `onMove` も、同じ型の関数。ボタンだけを包んでドラッグを包み忘れても、テストを書かなければ気づかない。
- **列を動かすと、フォーカスが失われる。** 022 の行き先の state を組み合わせれば直る見込みだが、この案では試していない。フォーカスの移動の読み上げと、この文のどちらが先になるかも分からない。
- **返事を待つ操作には使えない。** 実行した直後の state を読むので、013 のように後から断られる更新では、断られたことを別に知らせる必要がある。
- **ほかのタブや、ほかの人の変化は知らせない。** 知らせるなら、購読する形を別に足す。
- **確かめたスクリーンリーダーは Orca だけ。** 後ろに付ける空白がほかの製品でも効くかは、確かめていない。
- **文は、次の操作まで DOM に残る。** 画面を順に読み進めると、最後に、前の操作の結果が出てくる。
- **続けて速く操作したとき、文が全部読まれるかは確かめていない。** 途中の文が飛ばされることも、たまって遅れることもありうる。
- **日本語の文を、組み立てに直接書いている。** 言語を切り替えるなら、030 の文言の形にそろえる。

オーナーの指摘：まだありません。
