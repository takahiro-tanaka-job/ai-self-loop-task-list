# 011 組み立てを JSON の設定で書き、実行時にパーツを選んで描画する

## 狙い

どのパーツをどこに置き、どの Props を渡すかを JSON の設定に書き、実行時に registry からコンポーネントを選んで描画する、設定駆動（config-driven UI）のアーキテクチャです。

- **構成**：Props の型を実行時にも読める形で定義した Presentational コンポーネント、純粋関数、パーツと値の一覧（registry）、画面の JSON、JSON を検証して描画する `Configured`
- **状態の持ち方**：タスク・選んだ枝・開いたカードと、設定の JSON を、`App` が別々の Zustand の store で持つ
- **データフロー**：store → 派生状態 → 設定に書いた `$名前` で選んだ Props → コールバック → store の単方向。設定も store の1つで、差し替えると再レンダリングされる
- **依存の向き**：パーツは共通ライブラリの型の定義だけに依存する。`App.tsx` の registry が全部のパーツを知り、設定はパーツと値を名前だけで参照する
- **トレードオフ**：枝ごとに違うカードの項目と操作を、ビルドし直さずに変えられる。一方、つなぎ間違いは型エラーにならず、設定を読み込んだときの検証で見つける。型が同じ値の取り違えは見つからない

## 全体の形

```mermaid
flowchart LR
  J["設定の JSON<br/>パーツの名前と $値の名前"] --> R["read<br/>registry と照らして検証"]
  G["registry（App.tsx）<br/>パーツ・値・操作の型"] --> R
  R -->|"間違いがある"| E["ConfigEditor<br/>間違いを全部表示"]
  R -->|"間違いがない"| C["Configured<br/>createElement で描画"]
  S["Zustand の store と派生状態"] --> C
  C -->|"Props"| P["パーツ群"]
  P -->|"コールバック"| S
```

決まりは4つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. 設定に置けるのは、registry に書いたパーツと値だけ。式やコードは書けない。
3. 検証を通った設定だけを描画する。間違いが1つでもあれば、いまの設定を使い続ける。
4. カードの中（`items`）から使えるのは、そのカードの値だけ。画面の値（`$pickedId` など）は使えない。

設定は、この形です。`$` で始まる文字列は値の名前、ほかはリテラルです。`if` を書くと、その値が `true` のときだけ描画します。

```json
{
  "screen": [{ "part": "TwoPanes", "props": { "widths": "220px 1fr", "left": [], "right": [] } }],
  "items": {
    "default": [{ "part": "Note", "if": "$upper", "props": { "text": "$note" } }],
    "t8": [{ "part": "ActionButton", "props": { "label": "移行済みにする", "target": "$title", "onPress": "$finish" } }]
  }
}
```

`items` のキーは、枝のいちばん上のタスクの `id` です。カードは、自分から親へたどって最初に見つかったものを使い、なければ `default` を使います。工程や階層の名前は、設定の形に出てきません。

決まり4は、描画が終わらなくなるのを防ぐためです。カードの中で使える `id` 型の値は、そのカード自身の `$id` だけで、`id` はリテラルでも書けません。中に置いたボードは必ず1つ下の階層になるので、再帰は末端で止まります。

## 共通ライブラリ

3ファイル、合わせて190行です。

**`library/types.ts`** Props の型の定義。ここから TypeScript の型も作る

```ts
import type { ReactNode } from 'react'

export type Shape =
  | { is: 'id' | 'text' | 'number' | 'flag' | 'nothing' | 'slot' | 'items' }
  | { is: 'list'; of: Shape }
  | { is: 'object'; fields: Record<string, Shape> }
  | { is: 'fn'; takes: Shape[]; gives: Shape }

/** 実行時にも読める型の定義。T は TypeScript の型で、実行時には値を持たない。 */
export type Type<T> = Shape & { readonly type?: T }
export type Types = Record<string, Type<unknown>>
export type TypeOf<X> = X extends { readonly type?: infer T } ? T : never
export type ValuesOf<X extends Types> = { [K in keyof X]: TypeOf<X[K]> }

/** エンティティの id。text と違い、設定にリテラルでは書けない。 */
export const id: Type<string> = { is: 'id' }
export const text: Type<string> = { is: 'text' }
export const number: Type<number> = { is: 'number' }
export const flag: Type<boolean> = { is: 'flag' }
export const nothing: Type<void> = { is: 'nothing' }
/** 設定に書いたパーツを、React 要素で受け取る Props */
export const slot: Type<ReactNode> = { is: 'slot' }
/** id ごとの中身を返す render prop。設定には書かず、共通ライブラリが渡す */
export const items: Type<(id: string) => ReactNode> = { is: 'items' }
export const list = <T,>(of: Type<T>): Type<T[]> => ({ is: 'list', of })
export const object = <F extends Types>(fields: F): Type<ValuesOf<F>> => ({ is: 'object', fields })
export const fn = <A extends Type<unknown>[], R>(
  takes: [...A],
  gives: Type<R>,
): Type<(...args: { [I in keyof A]: TypeOf<A[I]> }) => R> => ({ is: 'fn', takes, gives })

/** given の値を、needed の Props に渡せるか。TypeScript と同じく、構造で比べる。 */
export const fits = (given: Shape, needed: Shape): boolean => {
  if (given.is === 'list' && needed.is === 'list') return fits(given.of, needed.of)
  if (given.is === 'object' && needed.is === 'object') {
    return Object.entries(needed.fields).every(([name, shape]) => {
      const own = given.fields[name]
      return own !== undefined && fits(own, shape)
    })
  }
  if (given.is === 'fn' && needed.is === 'fn') {
    // 引数は向きが逆になる。戻り値を使わない Props には、何を返す関数でも渡せる
    return (
      given.takes.length <= needed.takes.length &&
      given.takes.every((shape, i) => fits(needed.takes[i]!, shape)) &&
      (needed.gives.is === 'nothing' || fits(given.gives, needed.gives))
    )
  }
  return given.is === needed.is
}
```

`Type<T>` は、実行時に読む `Shape` に、TypeScript の型 `T` を付けたものです。パーツは定義を1回書けば、`ValuesOf` で Props の型が決まります。

**`library/config.ts`** 設定を検証し、描画する

```ts
import { createElement, type ComponentType, type ReactNode } from 'react'
import { fits, type Shape, type Types, type ValuesOf } from './types'

/** 設定に置いたパーツ1つ。'$' で始まる文字列は、値の名前。 */
type Node = { part: string; if?: string; props: Record<string, string | number | boolean | Node[]> }
/** items は、id ごとに描画する中身。どれを使うかは viewOf が決める。 */
export type Config = { screen: Node[]; items: Record<string, Node[]> }

type Part = { props: Types; View: ComponentType<Record<string, unknown>> }

/** Props の定義とコンポーネントを組にする。コンポーネントの Props は、定義と合わなければ型エラーになる。 */
export const definePart = <P extends Types>(props: P, View: ComponentType<ValuesOf<P>>): Part => ({
  props,
  View: View as unknown as Part['View'],
})

const LITERALS: Record<string, string> = { text: 'string', number: 'number', flag: 'boolean' }

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)
const pick = <T,>(from: Record<string, T>, name: unknown) =>
  typeof name === 'string' && Object.hasOwn(from, name) ? from[name] : undefined
const isBinding = (x: unknown): x is string => typeof x === 'string' && x.startsWith('$')

type Options<S extends Types, I extends Types> = {
  parts: Record<string, Part>
  /** screen に書いたパーツから使える値 */
  screen: S
  /** items に書いたパーツから使える値 */
  item: I
}

export const createConfigured = <S extends Types, I extends Types>({ parts, screen, item }: Options<S, I>) => {
  const checkProp = (needed: Shape, given: unknown, values: Types, at: string): string[] => {
    if (needed.is === 'slot') return checkNodes(given, values, at)
    if (isBinding(given)) {
      const value = pick(values, given.slice(1))
      if (!value) return [`${at}: ${given} という値はない`]
      return fits(value, needed) ? [] : [`${at}: ${given}（${value.is}）は渡せない。必要な型は ${needed.is}`]
    }
    if (typeof given === LITERALS[needed.is]) return []
    return [`${at}: ${JSON.stringify(given)} は渡せない。必要な型は ${needed.is}`]
  }

  const checkNode = (node: unknown, values: Types, at: string): string[] => {
    if (!isRecord(node)) return [`${at}: パーツの設定ではない`]
    const part = pick(parts, node.part)
    if (!part) return [`${at}: ${JSON.stringify(node.part)} というパーツはない`]
    if (!isRecord(node.props)) return [`${at}: props がない`]
    const given = node.props
    const needed = Object.entries(part.props).filter(([, shape]) => shape.is !== 'items')
    const names = needed.map(([name]) => name)
    return [
      ...Object.keys(node)
        .filter((key) => !['part', 'if', 'props'].includes(key))
        .map((key) => `${at}: ${key} という項目はない`),
      ...('if' in node ? checkProp({ is: 'flag' }, node.if, values, `${at}.if`) : []),
      ...Object.keys(given)
        .filter((name) => !names.includes(name))
        .map((name) => `${at}: ${node.part} に ${name} という Props はない`),
      ...needed.flatMap(([name, shape]) =>
        Object.hasOwn(given, name)
          ? checkProp(shape, given[name], values, `${at}.${name}`)
          : [`${at}: ${node.part} の ${name} を渡していない`],
      ),
    ]
  }

  const checkNodes = (nodes: unknown, values: Types, at: string): string[] =>
    Array.isArray(nodes)
      ? nodes.flatMap((node, i) => checkNode(node, values, `${at}[${i}]`))
      : [`${at}: パーツの配列ではない`]

  /** JSON を読み、間違いを全部集める。間違いが1つもないときだけ config を返す。 */
  const read = (json: string): { config?: Config; errors: string[] } => {
    let made: unknown
    try {
      made = JSON.parse(json)
    } catch (e) {
      return { errors: [`JSON として読めない: ${(e as Error).message}`] }
    }
    if (!isRecord(made) || !isRecord(made.items)) return { errors: ['screen と items が要る'] }
    const errors = [
      ...checkNodes(made.screen, screen, 'screen'),
      ...Object.entries(made.items).flatMap(([name, nodes]) => checkNodes(nodes, item, `items.${name}`)),
      ...(Object.hasOwn(made.items, 'default') ? [] : ['items.default がない']),
    ]
    return errors.length > 0 ? { errors } : { config: made as Config, errors }
  }

  const draw = (
    nodes: Node[],
    values: Record<string, unknown>,
    renderItem: (id: string) => ReactNode,
  ): ReactNode[] => {
    const valueOf = (given: Node['props'][string] | undefined) =>
      Array.isArray(given) ? draw(given, values, renderItem) : isBinding(given) ? values[given.slice(1)] : given
    return nodes.map((node, i) => {
      if (node.if !== undefined && !valueOf(node.if)) return null
      const { props, View } = parts[node.part]!
      const given = Object.entries(props).map(([name, shape]) => [
        name,
        shape.is === 'items' ? renderItem : valueOf(node.props[name]),
      ])
      return createElement(View, { key: i, ...Object.fromEntries(given) })
    })
  }

  type Props = {
    config: Config
    values: ValuesOf<S>
    itemOf: (id: string) => ValuesOf<I>
    /** その id に使う items の名前 */
    viewOf: (id: string) => string
  }
  /** 検証済みの設定を描画する。 */
  const Configured = ({ config, values, itemOf, viewOf }: Props) => {
    const renderItem = (id: string): ReactNode => draw(config.items[viewOf(id)]!, itemOf(id), renderItem)
    return draw(config.screen, values, renderItem)
  }

  return { read, Configured }
}
```

`read` は、間違いがあっても止まらずに全部集めます。`Object.hasOwn` で調べるので、`toString` のような名前を書いても、もとからあるプロパティは拾いません。`definePart` と `read` の `as` は、定義と検証で確かめた後の型を付けるためのものです。

**`library/saved-state.ts`** Zustand の store を持ち、保存するカスタムフック。008 と同じ

```ts
import { useState } from 'react'
import { createStore, useStore } from 'zustand'

export type Store = Pick<Storage, 'getItem' | 'setItem'>

/** 使ったコンポーネントが state を持ち、storage に保存する。key と first は、マウントしたときの値だけを使う。 */
export const useSavedState = <T,>(storage: Store, key: string, first: T) => {
  const [store] = useState(() => {
    const text = storage.getItem(key)
    return createStore<T>(() => (text === null ? first : JSON.parse(text)))
  })
  const change = (make: (now: T) => T) => {
    store.setState(make(store.getState()), true)
    storage.setItem(key, JSON.stringify(store.getState()))
  }
  return [useStore(store), change] as const
}
```

## パーツ群

15個です。設定に置けるコンポーネントが9個、設定の外で使うコンポーネントが1個、純粋関数が5個。

| パーツ | 種類 | Props（関数は引数） |
| --- | --- | --- |
| `TwoPanes` | 設定に置く | `widths` `left` `right` |
| `BranchList` | 設定に置く | `rows` `pickedId` `onPick` |
| `Board` | 設定に置く | `rootId` `columnsOf` （`renderCard` は共通ライブラリが渡す） |
| `Card` | 設定に置く | `title` `body` `actions` `inside` |
| `Note` | 設定に置く | `text` |
| `Progress` | 設定に置く | `label` `value` `max` |
| `MoveButtons` | 設定に置く | `title` `moves` |
| `ActionButton` | 設定に置く | `label` `target` `onPress` |
| `ToggleButton` | 設定に置く | `title` `open` `onToggle` |
| `ConfigEditor` | 設定の外 | `saved` `check` `onApply` |
| `moveBranch` `countBelow` `branchRows` | 純粋関数 | 008 と同じ |
| `taskCards` | 純粋関数 | `items` `counts` |
| `nearestView` | 純粋関数 | `items` `names` |

### 設定に置くコンポーネント

**`parts/TwoPanes.tsx`** 左右に並べる

```tsx
import { definePart } from '../library/config'
import { slot, text, type ValuesOf } from '../library/types'

const props = { widths: text, left: slot, right: slot }

const TwoPanes = ({ widths, left, right }: ValuesOf<typeof props>) => {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: widths, gap: 16 }}>
      <div>{left}</div>
      <div>{right}</div>
    </div>
  )
}

export const twoPanes = definePart(props, TwoPanes)
```

**`parts/BranchList.tsx`** サマリー

```tsx
import { definePart } from '../library/config'
import { fn, id, list, nothing, number, object, text, type ValuesOf } from '../library/types'

const props = {
  rows: list(object({ id, title: text, depth: number, done: number, total: number })),
  pickedId: id,
  onPick: fn([id], nothing),
}

const BranchList = ({ rows, pickedId, onPick }: ValuesOf<typeof props>) => {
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

export const branchList = definePart(props, BranchList)
```

**`parts/Board.tsx`** 列を並べる。カードの中身は知らない

```tsx
import { Fragment } from 'react'
import { definePart } from '../library/config'
import { fn, id, items, list, object, text, type ValuesOf } from '../library/types'

const props = {
  rootId: id,
  columnsOf: fn([id], list(object({ label: text, cardIds: list(id) }))),
  renderCard: items,
}

const Board = ({ rootId, columnsOf, renderCard }: ValuesOf<typeof props>) => {
  const columns = columnsOf(rootId)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8 }}>
      {columns.map((column) => (
        <section key={column.label} aria-label={column.label} style={{ background: '#eef1f5', padding: 8 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>
            {column.label} {column.cardIds.length}
          </h3>
          {column.cardIds.map((cardId) => (
            <Fragment key={cardId}>{renderCard(cardId)}</Fragment>
          ))}
        </section>
      ))}
    </div>
  )
}

export const board = definePart(props, Board)
```

**`parts/Card.tsx`** カード1枚。項目・操作・中のボードを、別々の slot で受け取る

```tsx
import { definePart } from '../library/config'
import { slot, text, type ValuesOf } from '../library/types'

const props = { title: text, body: slot, actions: slot, inside: slot }

const Card = ({ title, body, actions, inside }: ValuesOf<typeof props>) => {
  return (
    <article aria-label={title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
      {title} {body}
      <div>{actions}</div>
      {inside}
    </article>
  )
}

export const card = definePart(props, Card)
```

**`parts/Note.tsx`**

```tsx
import { definePart } from '../library/config'
import { text, type ValuesOf } from '../library/types'

const props = { text }

const Note = ({ text }: ValuesOf<typeof props>) => {
  return <span>{text}</span>
}

export const note = definePart(props, Note)
```

**`parts/Progress.tsx`**

```tsx
import { definePart } from '../library/config'
import { number, text, type ValuesOf } from '../library/types'

const props = { label: text, value: number, max: number }

const Progress = ({ label, value, max }: ValuesOf<typeof props>) => {
  return <progress aria-label={label} value={value} max={max} style={{ width: 72 }} />
}

export const progress = definePart(props, Progress)
```

**`parts/MoveButtons.tsx`**

```tsx
import { definePart } from '../library/config'
import { fn, list, nothing, object, text, type ValuesOf } from '../library/types'

const props = { title: text, moves: list(object({ label: text, onMove: fn([], nothing) })) }

const MoveButtons = ({ title, moves }: ValuesOf<typeof props>) => {
  return (
    <>
      {moves.map((to) => (
        <button key={to.label} aria-label={`${title}を${to.label}へ`} onClick={() => to.onMove()}>
          {to.label}へ
        </button>
      ))}
    </>
  )
}

export const moveButtons = definePart(props, MoveButtons)
```

**`parts/ActionButton.tsx`** 文言を設定で決められるボタン

```tsx
import { definePart } from '../library/config'
import { fn, nothing, text, type ValuesOf } from '../library/types'

const props = { label: text, target: text, onPress: fn([], nothing) }

const ActionButton = ({ label, target, onPress }: ValuesOf<typeof props>) => {
  return (
    <button aria-label={`${target}を${label}`} onClick={() => onPress()}>
      {label}
    </button>
  )
}

export const actionButton = definePart(props, ActionButton)
```

**`parts/ToggleButton.tsx`**

```tsx
import { definePart } from '../library/config'
import { flag, fn, nothing, text, type ValuesOf } from '../library/types'

const props = { title: text, open: flag, onToggle: fn([], nothing) }

const ToggleButton = ({ title, open, onToggle }: ValuesOf<typeof props>) => {
  return (
    <button aria-expanded={open} aria-label={`${title}の中`} onClick={() => onToggle()}>
      {open ? '閉じる' : '開く'}
    </button>
  )
}

export const toggleButton = definePart(props, ToggleButton)
```

### 設定の外で使うコンポーネント

**`parts/ConfigEditor.tsx`** 設定を編集する。入力するたびに検証し、間違いがなければ反映できる

```tsx
import { useState } from 'react'

type Props = { saved: string; check: (json: string) => string[]; onApply: (json: string) => void }

export const ConfigEditor = ({ saved, check, onApply }: Props) => {
  const [draft, setDraft] = useState(saved)
  // 保存した設定に間違いがあるときは、最初から開いておく
  const [openAtFirst] = useState(() => check(saved).length > 0)
  const errors = check(draft)
  return (
    <details open={openAtFirst} style={{ marginBottom: 12 }}>
      <summary>画面の設定</summary>
      <textarea
        aria-label="設定の JSON"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        spellCheck={false}
        style={{ width: '100%', height: 220, boxSizing: 'border-box' }}
      />
      <button disabled={errors.length > 0 || draft === saved} onClick={() => onApply(draft)}>
        反映
      </button>
      <ul role="alert">
        {errors.map((error) => (
          <li key={error}>{error}</li>
        ))}
      </ul>
    </details>
  )
}
```

設定に置けるようにすると、置き忘れたときに設定を直せなくなるので、`App.tsx` が直接置きます。

### 純粋関数

**`parts/task-cards.ts`** カードの値と、状態の列

```ts
type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }

const COLUMNS = [
  { status: 'todo', label: 'これから' },
  { status: 'doing', label: '進行中' },
  { status: 'done', label: '終わった' },
] as const

export const taskCards = ({ items, counts }: { items: Item[]; counts: Map<string, Count> }) => {
  const byId = new Map(items.map((t) => [t.id, t]))
  const children = Map.groupBy(items, (t) => t.parentId)
  const cardOf = (id: string) => {
    const { done, todo, doing } = counts.get(id)!
    const total = todo + doing + done
    const status = done === total ? 'done' : todo === total ? 'todo' : 'doing'
    const upper = children.has(id)
    const moves = COLUMNS.filter((to) => to.status !== status)
    return { id, title: byId.get(id)!.title, note: upper ? `${done} / ${total}` : '', upper, status, done, total, moves }
  }
  const columnsOf = (rootId: string) => {
    const cards = (children.get(rootId) ?? []).map((t) => cardOf(t.id))
    return COLUMNS.map(({ status, label }) => ({
      label,
      cardIds: cards.filter((card) => card.status === status).map((card) => card.id),
    }))
  }
  return { cardOf, columnsOf }
}
```

**`parts/nearest-view.ts`** そのカードに使う `items` の名前

```ts
type Item = { id: string; parentId: string | null }

/** 自分から親へたどり、最初に見つかった名前を返す。なければ default。 */
export const nearestView = ({ items, names }: { items: Item[]; names: string[] }) => {
  const known = new Set(names)
  const parentOf = new Map(items.map((t) => [t.id, t.parentId]))
  return (id: string) => {
    let at: string | null | undefined = id
    while (at && !known.has(at)) at = parentOf.get(at)
    return at ?? 'default'
  }
}
```

**`parts/move-branch.ts`** 008 と同じ

```ts
type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }

export const moveBranch = <T extends Item>(all: T[], id: string, to: Status): T[] => {
  const parents = new Set(all.map((t) => t.parentId))
  const branch = new Set([id])
  // 親は子より前に並んでいる
  for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
  const leaves = all.filter((t) => branch.has(t.id) && !parents.has(t.id))
  // 上位を「進行中」にしても、済んだ作業は戻さない
  const keepDone = to === 'doing' && leaves.some((t) => t.status !== 'done')
  const moving = new Set(leaves.filter((t) => !(keepDone && t.status === 'done')).map((t) => t.id))
  return all.map((t) => (moving.has(t.id) ? { ...t, status: to } : t))
}
```

**`parts/count-below.ts`** 008 と同じ

```ts
type Item = { id: string; parentId: string | null; status: 'todo' | 'doing' | 'done' }
type Count = { todo: number; doing: number; done: number }

export const countBelow = ({ items }: { items: Item[] }): Map<string, Count> => {
  const parents = new Set(items.map((t) => t.parentId))
  const byId = new Map<string, Count>(items.map((t) => [t.id, { todo: 0, doing: 0, done: 0 }]))
  // 親は子より前に並んでいるので、後ろから足し上げる
  for (const t of items.toReversed()) {
    const own = byId.get(t.id)!
    if (!parents.has(t.id)) own[t.status] = 1
    const above = t.parentId === null ? undefined : byId.get(t.parentId)
    if (above) for (const s of ['todo', 'doing', 'done'] as const) above[s] += own[s]
  }
  return byId
}
```

**`parts/branch-rows.ts`** 008 と同じ

```ts
type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }

export const branchRows = ({ items, counts }: { items: Item[]; counts: Map<string, Count> }) => {
  const parents = new Set(items.map((t) => t.parentId))
  const depth = new Map<string | null, number>([[null, -1]])
  for (const t of items) depth.set(t.id, (depth.get(t.parentId) ?? -1) + 1)
  return items
    .filter((t) => parents.has(t.id))
    .map((t) => {
      const c = counts.get(t.id)!
      return { id: t.id, title: t.title, depth: depth.get(t.id)!, done: c.done, total: c.todo + c.doing + c.done }
    })
}
```

## 組み立て

組み立ては2つに分かれます。使えるパーツと値を決める `App.tsx` と、それをどう置くかを決める設定です。

**`App.tsx`**

```tsx
import { firstConfig } from './config'
import { createConfigured } from './library/config'
import { useSavedState, type Store } from './library/saved-state'
import { flag, fn, id, list, nothing, number, object, text } from './library/types'
import { actionButton } from './parts/ActionButton'
import { board } from './parts/Board'
import { branchRows } from './parts/branch-rows'
import { branchList } from './parts/BranchList'
import { card } from './parts/Card'
import { ConfigEditor } from './parts/ConfigEditor'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { moveButtons } from './parts/MoveButtons'
import { nearestView } from './parts/nearest-view'
import { note } from './parts/Note'
import { progress } from './parts/Progress'
import { taskCards } from './parts/task-cards'
import { toggleButton } from './parts/ToggleButton'
import { twoPanes } from './parts/TwoPanes'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }

const columnsType = fn([id], list(object({ label: text, cardIds: list(id) })))

/** 設定から使える、パーツ・値・操作の一覧（registry） */
export const { read, Configured } = createConfigured({
  parts: {
    ActionButton: actionButton,
    Board: board,
    BranchList: branchList,
    Card: card,
    MoveButtons: moveButtons,
    Note: note,
    Progress: progress,
    ToggleButton: toggleButton,
    TwoPanes: twoPanes,
  },
  screen: {
    rows: list(object({ id, title: text, depth: number, done: number, total: number })),
    pickedId: id,
    pick: fn([id], nothing),
    columnsOf: columnsType,
  },
  item: {
    id,
    title: text,
    note: text,
    done: number,
    total: number,
    upper: flag,
    open: flag,
    moves: list(object({ label: text, onMove: fn([], nothing) })),
    finish: fn([], nothing),
    toggle: fn([], nothing),
    columnsOf: columnsType,
  },
})

export const App = ({ first, storage }: { first: Task[]; storage: Store }) => {
  const [tasks, changeTasks] = useSavedState(storage, 'tasks', first)
  const [pickedId, changePicked] = useSavedState(storage, 'picked', first[0]!.id)
  const [openIds, changeOpen] = useSavedState(
    storage,
    'open',
    first.filter((t) => t.parentId === first[0]!.id).map((t) => t.id),
  )
  const [json, changeJson] = useSavedState(storage, 'config', JSON.stringify(firstConfig, null, 2))

  const counts = countBelow({ items: tasks })
  const rows = branchRows({ items: tasks, counts })
  const { cardOf, columnsOf } = taskCards({ items: tasks, counts })
  const move = (id: string, to: Task['status']) => changeTasks((now) => moveBranch(now, id, to))

  // 保存した設定に間違いがあれば、最初の設定で開く
  const config = read(json).config ?? firstConfig
  const viewOf = nearestView({ items: tasks, names: Object.keys(config.items) })
  const check = (draft: string) => {
    const made = read(draft)
    const ids = new Set(['default', ...tasks.map((t) => t.id)])
    const unknown = Object.keys(made.config?.items ?? {}).filter((name) => !ids.has(name))
    return [...made.errors, ...unknown.map((name) => `items.${name}: ${name} というタスクはない`)]
  }

  const itemOf = (id: string) => {
    const { status: _, moves, ...values } = cardOf(id)
    return {
      ...values,
      open: values.upper && openIds.includes(id),
      moves: moves.map((to) => ({ label: to.label, onMove: () => move(id, to.status) })),
      finish: () => move(id, 'done'),
      toggle: () => changeOpen((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id])),
      columnsOf,
    }
  }

  return (
    <>
      <ConfigEditor saved={json} check={check} onApply={(next) => changeJson(() => next)} />
      <Configured
        config={config}
        values={{ rows, pickedId, pick: (id) => changePicked(() => id), columnsOf }}
        itemOf={itemOf}
        viewOf={viewOf}
      />
    </>
  )
}
```

**`config.ts`** 最初の設定。「古いデータの移行」の枝だけ、進み具合の棒と「移行済みにする」ボタンのカードにする

```ts
import type { Config } from './library/config'

/** 最初の設定。JSON にできる値だけで書く。t8 は「古いデータの移行」の枝。 */
export const firstConfig: Config = {
  screen: [
    {
      part: 'TwoPanes',
      props: {
        widths: '220px 1fr',
        left: [{ part: 'BranchList', props: { rows: '$rows', pickedId: '$pickedId', onPick: '$pick' } }],
        right: [{ part: 'Board', props: { rootId: '$pickedId', columnsOf: '$columnsOf' } }],
      },
    },
  ],
  items: {
    default: [
      {
        part: 'Card',
        props: {
          title: '$title',
          body: [{ part: 'Note', props: { text: '$note' } }],
          actions: [
            { part: 'MoveButtons', props: { title: '$title', moves: '$moves' } },
            { part: 'ToggleButton', if: '$upper', props: { title: '$title', open: '$open', onToggle: '$toggle' } },
          ],
          inside: [{ part: 'Board', if: '$open', props: { rootId: '$id', columnsOf: '$columnsOf' } }],
        },
      },
    ],
    t8: [
      {
        part: 'Card',
        props: {
          title: '$title',
          body: [{ part: 'Progress', if: '$upper', props: { label: '$title', value: '$done', max: '$total' } }],
          actions: [
            { part: 'ActionButton', props: { label: '移行済みにする', target: '$title', onPress: '$finish' } },
            { part: 'ToggleButton', if: '$upper', props: { title: '$title', open: '$open', onToggle: '$toggle' } },
          ],
          inside: [{ part: 'Board', if: '$open', props: { rootId: '$id', columnsOf: '$columnsOf' } }],
        },
      },
    ],
  },
}
```

ファイルは TypeScript ですが、JSON にできる値だけで書いています。`App` は文字列の JSON にしてから読むので、画面で編集した設定と同じ検証を通ります。

動かすための残りのファイルです。例のデータは 001 と同じです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { example } from './example'

createRoot(document.getElementById('root')!).render(<App first={example} storage={localStorage} />)
```

**`example.ts`**

```ts
import type { Task } from './App'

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

検証したのは、組み立てを JSON の設定にしても、つなぎ間違いを描画の前に見つけられるかです。結果は、**001・008 で型エラーになる種類の間違いは、描画の前に見つかりました**。ただし、見つかるのはビルドのときではなく、設定を読み込んだときです。

`node scripts/try-approach.mjs approaches/011-json-config /tmp/try` で、このファイルのコードを取り出し、型の確認・下の24のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

同じ種類の間違いを、001 の `assemble.ts`、008 の `App.tsx`、この案の設定で1つずつして、比べました。

| 間違い | 001 | 008 | 011 |
| --- | --- | --- | --- |
| ないパーツの名前 | 型エラー | 型エラー | 読み込み時の検証 |
| ない Props | 型エラー | 型エラー | 読み込み時の検証 |
| Props の渡し忘れ | 型エラー | 型エラー | 読み込み時の検証 |
| 合わない型の値 | 型エラー | 型エラー | 読み込み時の検証 |
| ない値 | 型エラー | 型エラー | 読み込み時の検証 |
| 型が同じ別の値（件数の代わりに名前など） | 見つからない | 見つからない | 見つからない |
| 中のボードの置き忘れ | 型の確認で、使っていない変数のエラー | 見つからない | 見つからない |
| CSS の値の書き間違い（`1fr` を `lfr`） | （試していない） | 見つからない | 見つからない |

ほかに分かったこと：

- **枝ごとに、違うカードにできる。** 「古いデータの移行」の枝だけ、件数を棒に、移動のボタンを「移行済みにする」の1つに変えた。中のボードのカードにも効いた。
- **画面を開いたまま差し替えられる。** 動かしたタスク・選んだ枝・開いたカードは残り、サマリーの DOM も作り直されなかった。Chromium でも、差し替えた後に操作でき、リロードした後も続いた。
- **間違いは、場所つきで全部出る。** 3か所間違えると3つ出た。その間も、いまの画面は動かせた。
- **保存した設定が古くなっても、画面は開く。** なくなったパーツを使う設定を保存しておくと、最初の設定で開き、間違いを表示した。
- **パーツは独立している。** 15個のパーツの import は、`react` と `library/` だけだった。
- **コードで書く部分は、型で守られる。** コンポーネントの Props と定義の食い違い、registry に書いた値の渡し忘れは、型エラーになった。
- **値がそろっていれば、設定だけで足せる。** 上位のカードに進み具合の棒を出すのは、設定だけで済んだ（008 は2ファイル +4 −2）。新しい操作の「削除」は、設定の +1 のほかに、`App.tsx` の +3 と純粋関数1つが要った（008 は `App.tsx` の +4 と、新しいパーツ）。
- **React Compiler は、10個のコンポーネント・`App`・`useSavedState` をコンパイルした。** `Configured` は、JSX もフックも使わないので、対象にならなかった。

### 001・008 と、速さを比べる

枝ごとに深さと件数が違う例を、1,102件（カード100枚、サマリー240行）と11,020件（カード140枚、サマリー2,402行）で作り、ビルドしたものを Chromium で開きました。最初に開くカードと、カードの項目は3つともそろえました（001 には開閉のボタンがありません）。操作は、クリックからレイアウトまでの20回の中央値、初回は First Contentful Paint の5回の中央値です（ミリ秒）。案の順番を逆にして2回測り、2回の値を並べました。例のデータが違うので、前の案の表とは比べられません。

| 件数 | 操作 | 001 | 008 | 011 |
| --- | --- | --- | --- | --- |
| 1,102件 | 初回 | 120 / 120 | 128 / 128 | 132 / 140 |
| 1,102件 | 末端のカードを動かす | 5.0 / 6.2 | 7.2 / 7.2 | 8.7 / 8.5 |
| 1,102件 | 枝を選ぶ | 8.7 / 8.7 | 10.1 / 8.9 | 10.8 / 11.3 |
| 1,102件 | カードを開閉する | （開閉がない） | 3.0 / 3.3 | 4.1 / 3.9 |
| 1,102件 | 設定を反映する | | | 6.8 / 5.9 |
| 11,020件 | 初回 | 196 / 208 | 212 / 220 | 232 / 228 |
| 11,020件 | 末端のカードを動かす | 28.0 / 29.4 | 28.5 / 30.6 | 33.6 / 35.9 |
| 11,020件 | 枝を選ぶ | 19.7 / 21.8 | 15.5 / 18.5 | 21.5 / 16.2 |
| 11,020件 | カードを開閉する | （開閉がない） | 4.2 / 4.5 | 5.9 / 5.2 |
| 11,020件 | 設定を反映する | | | 12.4 / 9.8 |

カードを動かす時間は、008 より2割ほど長くなりました。設定を1文字直すたびの検証は、画面の更新まで入れて0.5〜1.5ミリ秒でした。「枝を選ぶ」は、2回の値のばらつきが案の差と同じくらい大きく、11,020件では優劣を言えません。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { App, read } from './App'
import { firstConfig } from './config'
import { example } from './example'
import { createConfigured, definePart } from './library/config'
import { fits, flag, fn, id, list, nothing, number, object, text, type Type } from './library/types'
import { board } from './parts/Board'
import { card } from './parts/Card'

afterEach(cleanup)

const memory = (first: Record<string, string> = {}) => {
  const kept = new Map(Object.entries(first))
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const editor = () => screen.getByLabelText<HTMLTextAreaElement>('設定の JSON')
const write = (json: string) => fireEvent.change(editor(), { target: { value: json } })
const apply = () => screen.getByText<HTMLButtonElement>('反映')
/** 最初の設定の JSON を、文字列の置きかえで変える。 */
const edited = (from: string, to: string) => {
  const json = JSON.stringify(firstConfig)
  expect(json).toContain(from)
  return json.replace(from, to)
}

test('どのパーツも、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(15)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/[a-z-]+)$/.test(x))).toEqual([])
})

test('最初の設定は JSON だけでできていて、間違いがない', () => {
  expect(read(JSON.stringify(firstConfig))).toEqual({ config: firstConfig, errors: [] })
})

test('枝ごとに違うカードを描画し、どの階層で動かしても件数が合う', () => {
  render(<App first={example} storage={memory()} />)
  // 「古いデータの移行」の枝だけ、操作と項目が違う。中のカードにも効く
  expect(screen.queryByRole('button', { name: '取引先の移行を進行中へ' })).toBeNull()
  press('取引先の移行を移行済みにする')
  expect(screen.getByRole<HTMLProgressElement>('progressbar', { name: '古いデータの移行' }).value).toBe(1)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 3 / 7')
  // 上位のカードを動かすと、下の作業も動く
  press('古いデータの移行を移行済みにする')
  expect(columnOf('受注の移行')).toBe('終わった')
  press('受注の受付を終わったへ')
  expect(columnOf('入力の確認')).toBe('終わった')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 6 / 7')
})

test('画面を開いたまま設定を差し替えても、タスク・選んだ枝・開いたカードが残り、リロードしても続く', () => {
  const storage = memory()
  render(<App first={example} storage={storage} />)
  fireEvent.click(branch(/^受注の受付/))
  press('入力の確認の中')
  press('与信の照合を進行中へ')
  const nav = screen.getByRole('navigation')
  // 「入力の確認」（t4）の枝だけ、ボタンを1つにする
  const config = structuredClone(firstConfig)
  config.items.t4 = JSON.parse(JSON.stringify(config.items.t8).replaceAll('移行済みにする', '確認済みにする'))
  write(JSON.stringify(config))
  fireEvent.click(apply())
  const same = () => {
    expect(branch(/^受注の受付/).ariaPressed).toBe('true')
    expect(columnOf('与信の照合')).toBe('進行中')
    expect(screen.getByRole('button', { name: '与信の照合を確認済みにする' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '画面の設計を進行中へ' })).toBeTruthy()
  }
  same()
  // サマリーの DOM は作り直されていない
  expect(screen.getByRole('navigation')).toBe(nav)
  cleanup()
  render(<App first={example} storage={storage} />)
  same()
})

test.each([
  ['ないパーツ', '"part":"BranchList"', '"part":"BranchLists"', 'screen[0].left[0]: "BranchLists" というパーツはない'],
  ['Object.prototype の名前', '"part":"BranchList"', '"part":"toString"', 'screen[0].left[0]: "toString" というパーツはない'],
  ['ない Props', '"props":{"text":"$note"}', '"props":{"text":"$note","bold":true}', 'items.default[0].body[0]: Note に bold という Props はない'],
  ['Props の渡し忘れ', '"props":{"text":"$note"}', '"props":{}', 'items.default[0].body[0]: Note の text を渡していない'],
  ['合わない型の値', '"text":"$note"', '"text":"$done"', 'items.default[0].body[0].text: $done（number）は渡せない。必要な型は text'],
  ['合わない型のリテラル', '"max":"$total"', '"max":"7"', 'items.t8[0].body[0].max: "7" は渡せない。必要な型は number'],
  ['ない値', '"text":"$note"', '"text":"$owner"', 'items.default[0].body[0].text: $owner という値はない'],
  ['カードの中で、画面の値', '"rootId":"$id"', '"rootId":"$pickedId"', 'items.default[0].inside[0].rootId: $pickedId という値はない'],
  ['id のリテラル', '"rootId":"$id"', '"rootId":"t1"', 'items.default[0].inside[0].rootId: "t1" は渡せない。必要な型は id'],
  ['合わない条件', '"if":"$upper"', '"if":"$title"', 'items.default[0].actions[1].if: $title（text）は渡せない。必要な型は flag'],
  ['if の書き間違い', '"if":"$upper"', '"fi":"$upper"', 'items.default[0].actions[1]: fi という項目はない'],
  ['共通ライブラリが渡す Props', '"rootId":"$id"', '"renderCard":[],"rootId":"$id"', 'items.default[0].inside[0]: Board に renderCard という Props はない'],
  ['ないタスクの枝', '"t8":', '"t99":', 'items.t99: t99 というタスクはない'],
  ['既定のカードがない', '"default":', '"t2":', 'items.default がない'],
])('間違い：%s', (_, from, to, error) => {
  render(<App first={example} storage={memory()} />)
  write(edited(from, to))
  expect(within(screen.getByRole('alert')).getAllByRole('listitem').map((li) => li.textContent)).toEqual([error])
  // 反映できず、いまの画面はそのまま動く
  expect(apply().disabled).toBe(true)
  press('古いデータの移行を移行済みにする')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
})

test('間違いは、1つ目で止まらずに全部出る。JSON の形が違っても例外にならない', () => {
  expect(read(edited('"text":"$note"', '"text":"$owner","bold":true').replace('"max":"$total"', '"max":"7"')).errors).toHaveLength(3)
  for (const json of ['', '{', 'null', '[]', '{}', '{"items":{}}', '{"screen":[null],"items":{"default":[{"part":"Card"}]}}']) {
    expect(read(json).config).toBeUndefined()
    expect(read(json).errors.length).toBeGreaterThan(0)
  }
})

test('保存した設定が、いまのパーツと合わなくなっていても、最初の設定で開く', () => {
  const storage = memory({ config: JSON.stringify(edited('"part":"Progress"', '"part":"OldBar"')) })
  render(<App first={example} storage={storage} />)
  expect(screen.getByRole('alert').textContent).toBe('items.t8[0].body[0]: "OldBar" というパーツはない')
  expect(screen.getByRole('progressbar', { name: '古いデータの移行' })).toBeTruthy()
  // 直せば、そのまま反映できる
  write(editor().value.replace('OldBar', 'Progress'))
  expect(apply().disabled).toBe(false)
})

test('見つからない間違い：型が同じ値の取り違えと、置き忘れ', () => {
  expect(read(edited('"text":"$note"', '"text":"$title"')).errors).toEqual([])
  const noInside = structuredClone(firstConfig)
  noInside.items.default![0]!.props.inside = []
  expect(read(JSON.stringify(noInside)).errors).toEqual([])
  expect(read(edited('220px 1fr', '220px lfr')).errors).toEqual([])
})

test('Props に渡せるかは、TypeScript と同じく構造で決まる', () => {
  const small = object({ label: text })
  const large = object({ label: text, done: number })
  expect(fits(list(large), list(small))).toBe(true)
  expect(fits(list(small), list(large))).toBe(false)
  expect(fits(fn([], number), fn([id], nothing))).toBe(true)
  expect(fits(fn([id], nothing), fn([], nothing))).toBe(false)
  expect(fits(fn([small], nothing), fn([large], nothing))).toBe(true)
  expect(fits(fn([large], nothing), fn([small], nothing))).toBe(false)
  expect(fits(fn([], nothing), fn([], number))).toBe(false)
})

test('コードで書く部分の間違いは、型エラーになる', () => {
  // @ts-expect-error コンポーネントの Props が、定義と合わない
  void definePart({ title: number }, ({ title }: { title: string }) => title)
  // @ts-expect-error 定義にない Props を、コンポーネントが必須にしている
  void definePart({ title: text }, ({ note }: { title: string; note: string }) => note)
  const { Configured } = createConfigured({ parts: { Card: card, Board: board }, screen: { title: text }, item: { open: flag } })
  const rest = { config: firstConfig, viewOf: () => 'default' }
  // @ts-expect-error 一覧に書いた値を渡していない
  void (<Configured {...rest} values={{}} itemOf={() => ({ open: true })} />)
  // @ts-expect-error 一覧に書いた型と違う値を渡している
  void (<Configured {...rest} values={{ title: 'a' }} itemOf={() => ({ open: 'yes' })} />)
  // @ts-expect-error 型の定義に、違う型を付けている
  void ((): Type<string> => number)
})

test('パーツが1つ例外を出すと、画面の全部が消える', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const Broken = () => {
    throw new Error('壊れたパーツ')
  }
  const { read, Configured } = createConfigured({
    parts: { Broken: definePart({}, Broken) },
    screen: {},
    item: {},
  })
  const { config } = read('{"screen":[{"part":"Broken","props":{}}],"items":{"default":[]}}')
  expect(() =>
    render(<Configured config={config!} values={{}} itemOf={() => ({})} viewOf={() => 'default'} />),
  ).toThrow('壊れたパーツ')
})
```

## ほかの方式との違い

| | [001 引数と戻り値の型](../001-typed-ports/README.md) | [008 render prop](../008-render-props/README.md) | 011 この案 |
| --- | --- | --- | --- |
| 組み立てを書くもの | `assemble.ts` | `App.tsx` の JSX | JSON の設定と、`App.tsx` の registry |
| 組み立てが決まるとき | ビルド | ビルド | 実行時。開いたまま変えられる |
| Props の型を書く場所 | パーツ（TypeScript の型） | パーツ（TypeScript の型） | パーツ（実行時にも読める定義） |
| つなぎ間違いを見つける方法 | 型エラー | 型エラー | 読み込み時の検証 |
| 枝ごとに違うカード | 試していない | 試していない（`renderCard` の中で分ければできる見込み） | 設定の `items` にキーを足す |
| 組み立ての自由さ | 任意の TypeScript | 任意の TypeScript | 置く・渡す・`if` だけ |

検証には、Zod のようなスキーマのライブラリを使う方法もあります。使わなかったのは、技術スタックを増やさないためと、関数の Props どうしが合うかを比べたかったためです。

使い分けの目安は、画面を変えるのが開発者だけなら 001 か 008、枝ごとの違いを管理者が自分で変えるなら 011 です。

## 弱い点とオーナーの指摘

弱い点：

- **間違いに気づくのが遅い。** 001・008 ではビルドが止まる間違いが、設定を読み込むまで分からない。最初の設定は、テストで `read` を通して守っている。
- **型が同じ値の取り違えは見つからない。** 型は `text` や `number` の粗さなので、件数の代わりに名前を渡しても通る。置き忘れと、CSS の値の間違いも通る。
- **設定だけでできるのは、registry にあるものだけ。** 新しい値や操作を足すには、`App.tsx` を直してビルドし直す。
- **パーツの Props や値の名前が、保存した設定との約束になる。** 名前を変えると、保存した設定が読めなくなり、最初の設定に戻る。古い設定を新しい形に直す仕組みはない。
- **JSON を手で書くのは、管理者には難しい。** 間違いの場所は出るが、`$` や slot を知らないと書けない。GUI の編集画面は作っていない。
- **カードの設定が重複する。** 1か所だけ違う枝でも、カードの全部を書く。共通の部分を参照する書き方はない。
- **パーツが1つ例外を出すと、画面の全部が消える。** テストで確かめた。検証は Props の型だけを見るので、パーツの中の例外は防げない。Error Boundary はどの案にもない。
- **1件動かすと、派生状態を全件分再計算し、見えているカードを全部再レンダリングする。** 001・008 と同じ弱い点。

オーナーの指摘：まだない。
