# 030 画面の文言を、値を受け取る関数として Props で渡す

## 狙い

画面に出す文を、値を受け取って文を返す関数にまとめ、UI のパーツへ Props（`text`）で渡すアーキテクチャです。

- **構成**：001 の依存性注入のまま、UI のパーツが、自分の要る文を `text` の型として宣言する。組み立ての `wording/` が、その型を全部集めた `Wording` を、言葉ごとに1つ実装する
- **状態の持ち方**：タスクと選んだ枝は 001 と同じ Zustand の store。選んだ文言は ID だけを store に持つ。タスクの store にも派生状態にも文は入れず、状態の ID・件数・タスク名のような値だけを持つ
- **データフロー**：タスクは 001 と同じ単方向。文言は、選んだ ID → 文言 → パーツごとの `text` の派生状態 → Props。文は、UI のパーツがレンダリング中に `text` の関数を呼んで作る
- **依存の向き**：パーツは文言を import しない。`wording/` が、パーツの Props の型だけを import する
- **トレードオフ**：パーツを直さずに、状態の呼び方も言語も変えられ、文の抜けや値の渡し間違いは型エラーになる。一方、文は TypeScript で書くので翻訳者に JSON で渡せず、文の中身の間違いは型では見つからない

## 全体の形

```mermaid
flowchart LR
  subgraph P["パーツ群"]
    BT["Board の Props<br/>text の型"]
    LT["LastMoved の Props<br/>text の型"]
    B["Board"]
    L["LastMoved"]
  end
  subgraph A["組み立て（wording/）"]
    T["type.ts<br/>Wording"]
    JA["ja.tsx<br/>状態の呼び方を引数に取る"]
    EN["en.tsx"]
  end
  C["choose-wording"]
  ID[("選んだ文言の ID")]
  BT -->|型| T
  LT -->|型| T
  T -->|型| JA
  T -->|型| EN
  JA --> C
  EN --> C
  ID --> C
  C -->|"text.board"| B
  C -->|"text.lastMoved"| L
```

決まりは5つです。1〜4は `app.test.tsx` が確かめます。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. パーツのコードに、画面に出す文を書かない。
3. どの文も、受け取った値と、状態の決まった呼び方を含む。
4. ボタンの `aria-label` には、ボタンに見えている文をそのまま含める（WCAG 2.5.3 Label in Name）。
5. state と派生状態には、文ではなく値を入れる。「動かしました」と知らせるパーツも、文字列ではなく `{ title, to }` を持つ。

パーツは、状態の呼び方ではなく、状態の ID を文の関数に渡します。呼び方を知っているのは `wording/` だけなので、見出しとボタンで違う呼び方を渡すことができません。

## 共通ライブラリ

2ファイル、115行です。**001 のままで、文言のために足したものはありません。** パーツごとの `text` は `derive` で作れ、`show` で Props に渡せます。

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

14個です。

| パーツ | 001 から | 受け取る `text` | 戻り値・すること |
| --- | --- | --- | --- |
| `saved-value` 状態の永続化 | 同じ | — | `value` `set` |
| `move-branch` 枝を動かすアクション | 同じ | — | `move` |
| `count-below` 下の件数を数える | 同じ | — | `counts` |
| `branch-rows` 枝を行に並べる | 同じ | — | `rows` |
| `status-columns` 状態の列に分ける | +1 −5 | — | `columnsOf`。見出しと「2 / 7」の文字列をやめ、ID と件数を返す |
| `last-moved` 最後の操作を覚える | 新しい | — | `move` `last` |
| `choose-wording` 文言を選ぶ | 新しい | — | 文言の項目ごとの `Value` |
| `apply-lang` 言語を `<html lang>` に写す | 新しい | — | （なし） |
| `Board` 列とカード | +23 −9 | 見出し・件数・ボタン・`aria-label` | （UI） |
| `BranchList` 枝の一覧 | +12 −4 | `aria-label`・件数 | （UI） |
| `LastMoved` 操作の結果を知らせる | 新しい | 結果の文 | （UI） |
| `Choices` 選択肢のボタン | 新しい | `aria-label` | （UI） |
| `Stack` 上下に並べる | 新しい | — | （UI） |
| `TwoPanes` 左右に並べる | 同じ | — | （UI） |

### 文言を扱う非UI のパーツ

**`parts/choose-wording.ts`** 項目ごとに分けて渡すので、切り替えても中身が同じ項目は、使うパーツに通知されない

```ts
import { derive, type Value } from '../library/value'

type Needs<W extends object> = { all: Record<string, W>; first: W; chosenId: Value<string> }

/** 選ばれた文言を、項目ごとの Value に分ける。保存された ID がもうなければ、first を使う。 */
export const chooseWording = <W extends object>({ all, first, chosenId }: Needs<W>) => {
  const wording = derive([chosenId], (id) => (Object.hasOwn(all, id) ? all[id]! : first))
  const keys = Object.keys(first) as (keyof W)[]
  return Object.fromEntries(keys.map((key) => [key, derive([wording], (w) => w[key])])) as {
    [K in keyof W]: Value<W[K]>
  }
}
```

**`parts/apply-lang.ts`**

```ts
import type { Value } from '../library/value'

type Needs = { lang: Value<string>; root: { lang: string } }

/** 画面の言語を <html lang> に写す。読み上げの発音と、ブラウザーの翻訳がこれを見る。 */
export const applyLang = ({ lang, root }: Needs) => {
  const apply = () => {
    root.lang = lang.getState()
  }
  apply()
  lang.subscribe(apply)
  return {}
}
```

**`parts/last-moved.ts`**

```ts
import { state, type Value } from '../library/value'

type Item = { id: string; title: string }
type Needs<T extends Item, To> = { items: Value<T[]>; move: (id: string, to: To) => void }

/** 動かした後に、何をどこへ動かしたかを覚える。文ではなく値を持つので、後から文言を切り替えられる。 */
export const lastMoved = <T extends Item, To>({ items, move }: Needs<T, To>) => {
  const { value: last, set } = state<{ title: string; to: To } | null>(null)
  const moveAndTell = (id: string, to: To) => {
    move(id, to)
    const title = items.getState().find((t) => t.id === id)?.title
    if (title !== undefined) set({ title, to })
  }
  return { move: moveAndTell, last }
}
```

`last` に「〜へ動かしました」という文字列を入れると、文言を切り替えた後も、前の言葉のまま残ります。

### 文を受け取る UI のパーツ

**`parts/Board.tsx`**

```tsx
import type { ComponentType } from 'react'

type Below = { done: number; total: number }
type Card = { id: string; title: string; below: Below | null }
type Column<Id extends string> = { id: Id; cards: Card[] }
/** このパーツが画面に出す文。値を受け取って、文を返す。 */
type Text<Id extends string> = {
  column: (id: Id) => string
  progress: (v: Below) => string
  move: (v: { to: Id }) => string
  /** move の aria-label。move の文をそのまま含める。 */
  moveCard: (v: { title: string; to: Id }) => string
}
type Props<Id extends string> = {
  rootId: string
  columnsOf: (rootId: string) => Column<Id>[]
  onMove: (cardId: string, to: Id) => void
  text: Text<Id>
  /** 上位のカードの中に出すもの。渡さなければ何も出ない。 */
  Inside?: ComponentType<{ rootId: string }>
}

export const Board = <Id extends string>({ rootId, columnsOf, onMove, text, Inside }: Props<Id>) => {
  const columns = columnsOf(rootId)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8 }}>
      {columns.map((column) => (
        <section key={column.id} aria-label={text.column(column.id)} style={{ background: '#eef1f5', padding: 8 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>
            {text.column(column.id)} {column.cards.length}
          </h3>
          {column.cards.map((card) => (
            <article key={card.id} aria-label={card.title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
              {card.title} {card.below && text.progress(card.below)}
              <div>
                {columns
                  .filter((to) => to.id !== column.id)
                  .map((to) => (
                    <button
                      key={to.id}
                      aria-label={text.moveCard({ title: card.title, to: to.id })}
                      onClick={() => onMove(card.id, to.id)}
                    >
                      {text.move({ to: to.id })}
                    </button>
                  ))}
              </div>
              {card.below && Inside && <Inside rootId={card.id} />}
            </article>
          ))}
        </section>
      ))}
    </div>
  )
}
```

**`parts/BranchList.tsx`**

```tsx
type Row = { id: string; title: string; depth: number; done: number; total: number }
type Props = {
  rows: Row[]
  pickedId: string
  onPick: (id: string) => void
  text: {
    label: string
    progress: (v: { done: number; total: number }) => string
  }
}

export const BranchList = ({ rows, pickedId, onPick, text }: Props) => {
  return (
    <nav aria-label={text.label}>
      {rows.map((row) => (
        <button
          key={row.id}
          aria-pressed={row.id === pickedId}
          onClick={() => onPick(row.id)}
          style={{ display: 'block', width: '100%', textAlign: 'left', paddingLeft: 8 + row.depth * 16 }}
        >
          {row.title} {text.progress(row)}
        </button>
      ))}
    </nav>
  )
}
```

**`parts/LastMoved.tsx`** 文の途中に要素（太字のタスク名）を入れる例。文の関数が React 要素を受け取り、語順は文言の側で決める

```tsx
import type { ReactNode } from 'react'

type Props<Id extends string> = {
  last: { title: string; to: Id } | null
  text: { moved: (v: { title: ReactNode; to: Id }) => ReactNode }
}

export const LastMoved = <Id extends string>({ last, text }: Props<Id>) => {
  return (
    <p role="status" style={{ margin: 0, minHeight: 24, fontSize: 13 }}>
      {last && text.moved({ title: <b>{last.title}</b>, to: last.to })}
    </p>
  )
}
```

**`parts/Choices.tsx`**

```tsx
type Props = {
  options: { id: string; label: string; lang: string }[]
  chosenId: string
  onChoose: (id: string) => void
  text: { label: string }
}

export const Choices = ({ options, chosenId, onChoose, text }: Props) => {
  return (
    <div role="group" aria-label={text.label} style={{ display: 'flex', gap: 4 }}>
      {options.map((o) => (
        <button key={o.id} lang={o.lang} aria-pressed={o.id === chosenId} onClick={() => onChoose(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}
```

**`parts/Stack.tsx`**

```tsx
import type { ComponentType } from 'react'

export const Stack = ({ Top, Bottom }: { Top: ComponentType; Bottom: ComponentType }) => {
  return (
    <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
      <Top />
      <Bottom />
    </div>
  )
}
```

### 文言を持たないパーツ

**`parts/status-columns.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }
type Needs = { items: Value<Item[]>; counts: Value<Map<string, Count>> }

export const statusColumns = ({ items, counts }: Needs) => {
  const columnsOf = derive([items, counts], (all, byId) => {
    const children = Map.groupBy(all, (t) => t.parentId)
    return (rootId: string) => {
      const cards = (children.get(rootId) ?? []).map((t) => {
        const c = byId.get(t.id)!
        const total = c.todo + c.doing + c.done
        const status = c.done === total ? 'done' : c.todo === total ? 'todo' : 'doing'
        return { id: t.id, title: t.title, below: children.has(t.id) ? { done: c.done, total } : null, status }
      })
      return (['todo', 'doing', 'done'] as const).map((id) => ({
        id,
        cards: cards.filter((card) => card.status === id),
      }))
    }
  })
  return { columnsOf }
}
```

**`parts/saved-value.ts`** 001 と同じ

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

**`parts/move-branch.ts`** 001 と同じ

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

**`parts/count-below.ts`** 001 と同じ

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

**`parts/branch-rows.ts`** 001 と同じ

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

**`parts/TwoPanes.tsx`** 001 と同じ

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

文言は `wording/` の4ファイルです。文の一覧は、パーツの Props から取り出します。パーツに文を1つ足すと、書き足していない言葉が全部、型エラーになります。

**`wording/type.ts`**

```ts
import type { ComponentProps } from 'react'
import type { Task } from '../assemble'
import type { Board } from '../parts/Board'
import type { BranchList } from '../parts/BranchList'
import type { Choices } from '../parts/Choices'
import type { LastMoved } from '../parts/LastMoved'

export type Status = Task['status']

/** このアプリの文言の全部。文の一覧は書き写さず、パーツの Props の型から取り出す。 */
export type Wording = {
  lang: string
  board: ComponentProps<typeof Board<Status>>['text']
  branches: ComponentProps<typeof BranchList>['text']
  lastMoved: ComponentProps<typeof LastMoved<Status>>['text']
  choices: ComponentProps<typeof Choices>['text']
}
```

**`wording/ja.tsx`** 状態の呼び方は、引数の `names` だけに書く

```tsx
import type { Status, Wording } from './type'

const progress = ({ done, total }: { done: number; total: number }) =>
  `${done.toLocaleString('ja')} / ${total.toLocaleString('ja')}`
const branches: Wording['branches'] = { label: '上位のタスク', progress }
const choices: Wording['choices'] = { label: '画面の言葉' }

/** 状態の呼び方だけを現場ごとに変えられる、日本語の文言。 */
export const ja = (names: Record<Status, string>): Wording => {
  const move: Wording['board']['move'] = ({ to }) => `${names[to]}へ`
  return {
    lang: 'ja',
    board: { column: (id) => names[id], progress, move, moveCard: ({ title, to }) => `${title}を${move({ to })}` },
    branches,
    lastMoved: {
      moved: ({ title, to }) => (
        <>
          {title}を「{names[to]}」へ動かしました
        </>
      ),
    },
    choices,
  }
}
```

`branches` と `choices` を関数の外に置いているので、呼び方だけを変えた2つの文言は、同じオブジェクトを共有します。

**`wording/en.tsx`** 語順が違い、件数で単数形と複数形が変わる

```tsx
import type { Status, Wording } from './type'

const names: Record<Status, string> = { todo: 'To do', doing: 'In progress', done: 'Done' }
const tasks = new Intl.PluralRules('en')

export const en: Wording = {
  lang: 'en',
  board: {
    column: (id) => names[id],
    progress: ({ done, total }) => `${done.toLocaleString('en')} of ${total.toLocaleString('en')}`,
    move: ({ to }) => `Move to ${names[to]}`,
    moveCard: ({ title, to }) => `Move to ${names[to]}: ${title}`,
  },
  branches: {
    label: 'Parent tasks',
    progress: ({ done, total }) =>
      `${done.toLocaleString('en')} of ${total.toLocaleString('en')} ${tasks.select(total) === 'one' ? 'task' : 'tasks'}`,
  },
  lastMoved: {
    moved: ({ title, to }) => (
      <>
        Moved {title} to {names[to]}
      </>
    ),
  },
  choices: { label: 'Wording' },
}
```

**`wording/index.ts`** 現場の言い方は、3つの呼び方を書くだけで足せる

```ts
import { en } from './en'
import { ja } from './ja'
import type { Wording } from './type'

export const standard = ja({ todo: 'これから', doing: '進行中', done: '終わった' })

export const wordings: Record<string, Wording> = {
  standard,
  site: ja({ todo: '未着手', doing: '着手済み', done: '完了' }),
  en,
}

/** 選ぶボタン。どの文言を出していても読めるように、それぞれの言葉で書く。 */
export const options = [
  { id: 'standard', label: '標準', lang: 'ja' },
  { id: 'site', label: '現場の言い方', lang: 'ja' },
  { id: 'en', label: 'English', lang: 'en' },
]
```

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { applyLang } from './parts/apply-lang'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { Choices } from './parts/Choices'
import { chooseWording } from './parts/choose-wording'
import { countBelow } from './parts/count-below'
import { LastMoved } from './parts/LastMoved'
import { lastMoved } from './parts/last-moved'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'
import { Stack } from './parts/Stack'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'
import { options, standard, wordings } from './wording'
import type { Wording } from './wording/type'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

export const assemble = (
  first: Task[],
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  root: { lang: string },
) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })
  const chosen = app.use('選んだ文言の保存', savedValue<string>, { key: 'wording', first: 'standard', storage })

  // 計算と操作。画面に出す文は、ここには出てこない
  const branch = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { move, last } = app.use('最後の操作', lastMoved<Task, Status>, { items: tasks.value, move: branch.move })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // 文言
  const text = app.use('文言', chooseWording<Wording>, { all: wordings, first: standard, chosenId: chosen.value })
  app.use('画面の言語', applyLang, { lang: text.lang, root })

  // UI
  const Picker = app.show('文言を選ぶ', Choices, {
    options,
    chosenId: chosen.value,
    onChoose: chosen.set,
    text: text.choices,
  })
  const Summary = app.show('サマリー', BranchList, {
    rows,
    pickedId: picked.value,
    onPick: picked.set,
    text: text.branches,
  })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move, text: text.board })
  const Outside = app.show('外側のボード', Board<Status>, {
    columnsOf,
    onMove: move,
    text: text.board,
    rootId: picked.value,
    Inside,
  })
  const Told = app.show('操作の結果', LastMoved<Status>, { last, text: text.lastMoved })
  const Left = app.show('左側', Stack, { Top: Picker, Bottom: Summary })
  const Right = app.show('右側', Stack, { Top: Told, Bottom: Outside })
  const Screen = app.show('画面', TwoPanes, { Left, Right })

  return { Screen, diagram: app.diagram }
}
```

`diagram()` が、この組み立てから出した図です（手では書いていません）。文言をどのパーツが受け取るかも出ます。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["選んだ枝の保存"]
  p3["選んだ文言の保存"]
  p4["枝を動かす"]
  p5["最後の操作"]
  p6["下の件数"]
  p7["枝の行"]
  p8["状態の列"]
  p9["文言"]
  p10["画面の言語"]
  p11["文言を選ぶ"]
  p12["サマリー"]
  p13["内側のボード"]
  p14["外側のボード"]
  p15["操作の結果"]
  p16["左側"]
  p17["右側"]
  p18["画面"]
  p1 -->|items| p4
  p1 -->|save| p4
  p1 -->|items| p5
  p4 -->|move| p5
  p1 -->|items| p6
  p1 -->|items| p7
  p6 -->|counts| p7
  p1 -->|items| p8
  p6 -->|counts| p8
  p3 -->|chosenId| p9
  p9 -->|lang| p10
  p3 -->|chosenId| p11
  p3 -->|onChoose| p11
  p9 -->|text| p11
  p7 -->|rows| p12
  p2 -->|pickedId| p12
  p2 -->|onPick| p12
  p9 -->|text| p12
  p8 -->|columnsOf| p13
  p5 -->|onMove| p13
  p9 -->|text| p13
  p8 -->|columnsOf| p14
  p5 -->|onMove| p14
  p9 -->|text| p14
  p2 -->|rootId| p14
  p13 -->|Inside| p14
  p5 -->|last| p15
  p9 -->|text| p15
  p11 -->|Top| p16
  p12 -->|Bottom| p16
  p15 -->|Top| p17
  p14 -->|Bottom| p17
  p16 -->|Left| p18
  p17 -->|Right| p18
```

動かすための残りのファイルです。例のデータは 001 と同じです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage, document.documentElement)
createRoot(document.getElementById('root')!).render(<Screen />)
```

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

検証したのは、パーツを直さずに文言を1か所で変えられるかと、文言の間違いをどこまで型で見つけられるかです。結果は、**現場の言い方にも英語にも、パーツを直さずに切り替えられました。わざと作った14件の間違いのうち、10件が型エラーになり、残りの4件はこの案のテストで見つかりました**。

`node scripts/try-approach.mjs approaches/030-wording-props /tmp/try` で、このファイルのコードを取り出し、型の確認・下の14のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 文言の間違い14件を、4つの渡し方で比べる

見出し・件数・ボタンを出す小さい `Board` と `LastMoved` を4つの渡し方で書き、同じ間違いを1つずつ入れて、`tsc` が失敗するかを見ました。

- **Props の関数**：この案。
- **Context**：パーツごとに `createContext<Text | null>(null)` を用意し、組み立てが Provider で文を渡す。文の型は Props の関数と同じ。
- **辞書**：`t('moveCard', { title, to })` のように、キーで文字列を引く。キーは `string`、値は `Record<string, string | number>`。
- **型付きの辞書**：同じ辞書を TypeScript に書き、template literal types で `{title}` のような差し込み先を取り出して、キーと値の名前を照らす。

| 間違い | Props の関数 | Context | 辞書 | 型付きの辞書 |
| --- | --- | --- | --- | --- |
| 1つの言葉で、文を書き忘れる | 型エラー | 型エラー | — | 型エラー |
| 状態を足したのに、呼び方を書き忘れる | 型エラー | 型エラー | — | 型エラー |
| パーツが呼ぶ文の名前をつづり間違える | 型エラー | 型エラー | — | 型エラー |
| 文の中で、値の名前をつづり間違える | 型エラー | 型エラー | — | 型エラー |
| パーツが、値を渡し忘れる | 型エラー | 型エラー | — | 型エラー |
| タスク名と状態を入れ違えて渡す | 型エラー | 型エラー | — | — |
| 使わなくなった文が残る | 型エラー | 型エラー | — | 型エラー |
| パーツに、文言を渡し忘れる | 型エラー | — | 型エラー | 型エラー |
| 別のパーツの文言を渡す | 型エラー | 型エラー | — | 型エラー |
| 件数に、数ではなく文字列を渡す | 型エラー | 型エラー | — | 型エラー |
| 文の中で、受け取った値を使い忘れる | — | — | — | 型エラー |
| 文の中に、状態の呼び方を直接書く | — | — | — | 型エラー |
| パーツに、文を直接書く | — | — | — | — |
| 状態の ID を、そのまま画面に出す | — | — | — | — |
| 合計 | 10 | 9 | 1 | **11** |

- **型で見つかる数は、型付きの辞書がいちばん多かった。** 差し込み先と値の名前がちょうど一致するかまで見るため。それでも関数を選んだのは、次の3つが理由。
  - 状態の ID を受け取れる。辞書の値は文字列か数なので、パーツが先に状態の呼び方を引いて渡す。そのため、タスク名との入れ違いを型で見つけられず、言語によって呼び方の形が変わる文も書けない。
  - 単数形と複数形の切り替えや、文の途中の React 要素を、そのまま書ける。辞書では、そのための書式と、それを読む処理が要る。
  - 共通ライブラリに足すものがない。
- **型付きの辞書は、JSON を `import` すると使えなかった。** 文の型が `string` に広がり、差し込み先を取り出せずに、正しい辞書まで型エラーになった。
- **型で見つからない4件は、この案のテストで全部見つかった。** この案のコードに同じ間違いを入れ、下のテストが失敗することを確かめた。文の関数に目印の値を渡して、結果にその値と状態の呼び方が入っているかを見る。文が1か所に集まっているので、全部の言葉を同じテストに通せる。
- **この14件は、自分で選んだもの。** 知らない間違いをどれだけ見つけるかを表す数ではない。

### 切り替えたときの再レンダリング

不規則な木を Chromium で開き、全部のカードを描画したまま、文言を33回切り替えました。時間は、クリックから次の描画までの中央値です。1,102件はサマリー240行・カード477枚、11,020件はサマリー2,402行・カード4,229枚で、順番を変えて2回ずつ測った範囲です。

| | この案 | 文言ごとに `text` を全部作り直す | 1つの Context で全部を渡す | 派生状態に文を混ぜる |
| --- | --- | --- | --- | --- |
| 現場の言い方へ：再レンダリングされるパーツ | サマリーのほか全部 | 全部 | 全部 | サマリーのほか全部 |
| 現場の言い方へ：1,102件 | 34〜35ミリ秒 | 34〜35ミリ秒 | 34〜35ミリ秒 | 34〜35ミリ秒 |
| 現場の言い方へ：11,020件 | 266〜289ミリ秒 | 284〜291ミリ秒 | 260〜275ミリ秒 | 283〜285ミリ秒 |
| 英語へ：1,102件 | 41〜42ミリ秒 | 43〜44ミリ秒 | 41ミリ秒 | 41ミリ秒 |
| 英語へ：11,020件 | 360〜365ミリ秒 | 352〜355ミリ秒 | 351〜368ミリ秒 | 351〜361ミリ秒 |

- **時間の差は、測るたびのばらつきに隠れるほど小さかった。** 切り替えの時間のほとんどは、文が実際に変わるボードの描画にかかっている。
- **サマリーが再レンダリングされないのは、文が同じなら同じオブジェクトを渡しているから。** Context でも、パーツごとに分けて同じオブジェクトを渡せば、同じ結果になる見込み。
- **文を派生状態に混ぜても、遅くはならなかった。** 混ぜない理由は速さではなく、非UI のパーツが文言を知らずに済むこと。

### そのほか

- **1,102件の例で、カードを93回動かし、文言を45回切り替え、枝を62回選んでも、食い違いは0件だった。** 毎回、見出し・`aria-label`・ボタンの呼び方がいまの文言とそろっているかと、サマリーの全部の行が、保存データから数え直した件数と一致するかを確かめた。コンソールのエラーは出なかった。
- **英語に切り替えてリロードしても、英語のまま開いた。** `<html lang>` も `en` になった。
- **言葉を1つ足すのに書いたのは、英語で27行、現場の言い方で1行。** ほかに、選択肢を1行ずつ足した。

作りながら分かったこと：

- **文は、UI のパーツだけでなく、派生状態にも入っていた。** 001 の `status-columns` は、見出しのほかに「2 / 7」という文字列も作っていた。数に直すと、英語では「2 of 7」と書けた。
- **ボタンの文を2つに分けて書くと、そろわなくなる。** 見えている文と `aria-label` は別の文なので、片方だけ直せる。日本語は `moveCard` の中で `move` を呼んで防いだが、英語では別々に書いている。片方だけ違う動詞にすると、テストが失敗することを確かめた。
- **標準の文言だけでテストすると、呼び方を直接書いた間違いを見逃す。** 直接書いた「終わった」は、標準の文言では正しく見える。呼び方の違う文言でも確かめて、初めて失敗した。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { state } from './library/value'
import { Board } from './parts/Board'
import { chooseWording } from './parts/choose-wording'
import { LastMoved } from './parts/LastMoved'
import { options, standard, wordings } from './wording'
import { ja } from './wording/ja'
import type { Wording } from './wording/type'

afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const open = (storage = memory(), root = { lang: '' }) => {
  const { Screen, diagram } = assemble(example, storage, root)
  return { root, storage, diagram, view: render(<Screen />) }
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u
const STATUSES = ['todo', 'doing', 'done'] as const

const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(14)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
})

test('パーツのコードに、日本語の文が残っていない（コメントは除く）', () => {
  const left = Object.entries(files).filter(([, text]) =>
    JAPANESE.test(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')),
  )
  expect(left.map(([file]) => file)).toEqual([])
})

test.each(Object.entries(wordings))('文言 %s：どの文も、値と、状態の決まった呼び方を含む', (_, w) => {
  const title = '#名前#'
  const names = STATUSES.map(w.board.column)
  expect(new Set(names).size).toBe(3)
  for (const to of STATUSES) {
    const name = w.board.column(to)
    const button = w.board.move({ to })
    const label = w.board.moveCard({ title, to })
    const moved = renderToStaticMarkup(<>{w.lastMoved.moved({ title, to })}</>)
    for (const text of [button, label, moved]) expect(names.filter((n) => text.includes(n))).toEqual([name])
    for (const text of [label, moved]) expect(text).toContain(title)
    // 画面に見える文が、aria-label にも入っている（WCAG 2.5.3）
    expect(label).toContain(button)
  }
  for (const progress of [w.board.progress, w.branches.progress]) {
    expect(progress({ done: 38, total: 97 })).toMatch(/38.*97/)
  }
})

test('文言の選択肢と、文言の一覧がそろっている', () => {
  expect(options.map((o) => [o.id, o.lang])).toEqual(Object.entries(wordings).map(([id, w]) => [id, w.lang]))
})

test('英語に切り替えると、タスク名と選択肢のほかに、日本語が残らない', () => {
  const { root, view } = open()
  expect(root.lang).toBe('ja')
  click('古いデータの移行を終わったへ')
  expect(screen.getByRole('status').textContent).toBe('古いデータの移行を「終わった」へ動かしました')
  click('English')
  expect(root.lang).toBe('en')
  expect(screen.getByRole('status').textContent).toBe('Moved 古いデータの移行 to Done')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 of 7 tasks')
  let html = view.container.innerHTML
  for (const word of [...example.map((t) => t.title), ...options.map((o) => o.label)]) html = html.replaceAll(word, '')
  expect(html).not.toMatch(JAPANESE)
})

test('現場の言い方に切り替えると、見出し・ボタン・aria-label がそろい、開き直しても残っている', () => {
  const { storage, view } = open()
  fireEvent.click(branch(/^受注の受付/))
  click('現場の言い方')
  click('在庫との照合を完了へ')
  expect(view.container.innerHTML).not.toMatch(/これから|進行中|終わった/)
  cleanup()
  open(storage)
  expect(columnOf('在庫との照合')).toBe('完了')
  expect(screen.getByRole('button', { name: '現場の言い方' }).ariaPressed).toBe('true')
})

test('保存された文言がもうなければ、標準の文言で開く', () => {
  const storage = memory()
  storage.setItem('wording', '"toString"')
  open(storage)
  expect(columnOf('利用者への案内')).toBe('これから')
})

test('同じ項目を使う文言へ切り替えても、その項目を使うパーツには通知しない', () => {
  const id = state('standard')
  const text = chooseWording({ all: wordings, first: standard, chosenId: id.value })
  const told = { board: vi.fn(), branches: vi.fn() }
  text.board.subscribe(told.board)
  text.branches.subscribe(told.branches)
  id.set('site')
  expect([told.board.mock.calls.length, told.branches.mock.calls.length]).toEqual([1, 0])
})

test('文言の間違いは、型エラーになる', () => {
  const app = createApp()
  const { board, lastMoved, ...rest } = standard
  // @ts-expect-error board の文言がない
  void ({ ...rest, lastMoved } satisfies Wording)
  // @ts-expect-error 使わない文がある
  void ({ ...standard, footer: 'x' } satisfies Wording)
  // @ts-expect-error count という値は渡されない
  void ({ ...board, progress: ({ count }) => `${count}` } satisfies Wording['board'])
  // @ts-expect-error 「終わった」の呼び方がない
  void (() => ja({ todo: 'これから', doing: '進行中' }))
  // @ts-expect-error ボードに、操作の結果の文言は渡せない
  void (() => app.show('ボード', Board<'todo'>, { text: lastMoved }))
  const Open = app.show('操作の結果', LastMoved<'todo'>, { last: null })
  // @ts-expect-error text を渡していない
  void (<Open />)
})

test('枝を選び、2つの階層を見ながら、上位のタスクを動かせる', () => {
  open()
  click('古いデータの移行を終わったへ')
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  click('取引先の移行をこれからへ')
  expect(columnOf('古いデータの移行')).toBe('進行中')
  fireEvent.click(branch(/^受注の受付/))
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
  expect(columnOf('在庫との照合')).toBe('進行中')
})

test('UI のパーツは、文を Props で渡すだけで確かめられる', () => {
  const onMove = vi.fn()
  const card = { id: 'x', title: '作業', below: null }
  const text = {
    column: (id: string) => id,
    progress: () => '',
    move: () => '動かす',
    moveCard: (v: { title: string; to: string }) => `${v.title}→${v.to}`,
  }
  const columns = [
    { id: 'left' as const, cards: [card] },
    { id: 'right' as const, cards: [] },
  ]
  render(<Board rootId="r" columnsOf={() => columns} onMove={onMove} text={text} />)
  click('作業→right')
  expect(onMove).toHaveBeenCalledWith('x', 'right')
})

test('組み立ての図に、どのパーツが文言を受け取るかが出る', () => {
  const text = open().diagram()
  const from = /(p\d+)\["文言"\]/.exec(text)?.[1]
  expect(text.match(new RegExp(`  ${from} -->\\|text\\|`, 'g'))).toHaveLength(5)
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [011 JSON の設定](../011-json-config/README.md) | [027 テーマ](../027-css-modules-theme/README.md) | 030 この案 |
| --- | --- | --- | --- | --- |
| 文言を書く場所 | 各パーツ | 各パーツ | 各パーツ | 組み立ての `wording/` |
| 1か所で変えられるもの | データと操作のつなぎ方 | 置くパーツと Props | 色・余白・文字・明暗 | 画面の文・状態の呼び方・言語 |
| パーツへの渡し方 | — | JSON を検証して Props へ | CSS カスタムプロパティ | Props |
| 切り替えたときの再レンダリング | — | 設定が変わったパーツ | 切り替えのボタンだけ | 文が変わったパーツ |

i18next や FormatJS のようなライブラリは、辞書の形です。翻訳の管理ツールとつなげて、多くの言語を翻訳者が直すなら、そちらが向いています。ここでは技術スタックを変えないため、試していません。

**使うとよい場合**：開発者が文言を直し、言葉の数が少ないとき。プロジェクトごとに状態の呼び方だけを変えたいときは、とくに手間が少なく済みます。1つの言葉だけで使い、呼び方も変えないアプリなら、パーツに直接書くほうが簡単です。

## 弱い点とオーナーの指摘

弱い点：

- **文を直すには、TypeScript を書いてビルドし直す。** 翻訳者に JSON で渡すことも、利用者が画面で呼び方を変えることもできない。
- **使わない言葉も、最初に全部読み込む。** 言葉が増えると、読み込む量も増える。024 のように、選んだときに `import()` で読み込む形は作っていない。
- **UI のパーツを使うたびに、`text` を渡す必要がある。** 001 より Props が1つ増え、テストでも文を用意することになる。
- **パーツに文を直接書いたことは、日本語の文字を探すテストで見つけている。** 英語で直接書くと見つからない。
- **切り替えると、文を使うパーツは全部レンダリングし直す。** 11,020件を全部描画していると、0.3〜0.4秒かかる。
- **タスク名は翻訳されない。** 英語に切り替えると `<html lang="en">` の中に日本語のタスク名が残る。`lang` を付けていないので、読み上げの発音が合わない見込み。
- **語順の違う英語しか試していない。** 右から左に書く言語では、並べ方も変える必要がある見込み。
- Firefox と Safari では動かしていない。

オーナーの指摘：まだありません。
