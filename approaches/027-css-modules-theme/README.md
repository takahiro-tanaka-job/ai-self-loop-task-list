# 027 見た目をパーツごとの CSS Modules に書き、色と余白はテーマから受け取る

## 狙い

パーツの見た目を、パーツごとの CSS Modules に閉じ込め、色・余白・文字の値は design tokens（CSS カスタムプロパティ）として組み立てから渡すアーキテクチャです。

- **構成**：001 の依存性注入のまま、UI のパーツを TSX と同じ名前の CSS Modules の2ファイルにする。使ってよいトークンの名前は共通ライブラリの `theme.ts` に、値は組み立ての `theme.ts` に書く。明暗は `light-dark()` で1つの値に両方を書く
- **状態の持ち方**：タスクと選んだ枝は 001 と同じ Zustand の store。選んだ明暗も、同じ `saved-value` で保存する。ホバー・フォーカス・幅に応じた並べ方は、state にせず CSS に任せる
- **データフロー**：データは 001 と同じ単方向。見た目は、テーマ → `<html>` の CSS カスタムプロパティ → 各パーツの CSS の `var()`。React を通らないので、明暗を切り替えてもパーツは再レンダリングされない
- **依存の向き**：パーツどうしは import しない。パーツが import するのは、共通ライブラリ・React と、自分と同じ名前の CSS だけ。CSS は、共通ライブラリが決めたトークンの名前だけに依存する
- **トレードオフ**：パーツの CSS が互いに影響せず、アプリ全体の見た目を1ファイルで変えられる。一方、CSS とトークンのつながりは型で確かめられないので、CSS の決まりをテストで守る必要がある

## 全体の形

```mermaid
flowchart LR
  subgraph L["共通ライブラリ"]
    N["theme.ts<br/>トークンの名前"]
  end
  subgraph A["組み立て"]
    V["theme.ts<br/>トークンの値"]
    S[("明暗の store")]
  end
  subgraph P["パーツ群"]
    T["apply-theme"]
    B["Board.tsx"] --- BC["Board.module.css"]
    R["BranchList.tsx"] --- RC["BranchList.module.css"]
  end
  H["html 要素<br/>--surface: …<br/>color-scheme: dark"]
  N -->|型| V
  V -->|theme| T
  S -->|scheme| T
  T -->|setProperty| H
  H -->|"var(--surface)"| BC
  H -->|"var(--surface)"| RC
```

決まりは5つです。どれも `app.test.tsx` が、全部のパーツの CSS を読んで確かめます。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value`・React と、自分と同じ名前の `.module.css` だけ。
2. CSS のセレクターは、自分のクラスから始め、子結合子 `>` だけでつなぐ。要素名・ID・子孫結合子・`:global` は使わない。
3. 色は直接書かず、トークンを使う。使ってよいカスタムプロパティは、トークンと、自分の TSX が `style` で渡すもの（`--depth`）だけ。
4. TSX が使うクラス名と、CSS にあるクラス名は、ちょうど一致させる。
5. 共通ライブラリに並べたトークンは、どこかで使う。

もう1つ、テストでは見ていない決まりがあります。UI のパーツは `className` を Props で受け取りません。受け取ると、CSS を読み込む順番で見た目が変わるためです（「確かめたこと」）。

## 共通ライブラリ

3ファイル、合わせて134行です。`value.ts` と `app.ts` は 001 のままで、`theme.ts`（19行）を足しました。

**`library/theme.ts`** 使ってよいトークンの名前（この案で足したもの）

```ts
/** パーツの CSS が var(--名前) で使ってよい design tokens と、その役割。 */
export const TOKENS = {
  page: '画面の背景',
  surface: 'カードやボタンの背景',
  sunken: 'カードを並べる場所の背景',
  text: '文字',
  'text-dim': '補足の文字',
  line: '枠線',
  accent: '選んでいるものの背景と、フォーカスの枠',
  'on-accent': 'accent の上の文字',
  space: '余白の単位。calc() で何倍かにして使う',
  radius: '角の丸み',
  font: '文字の種類',
  'text-size': '文字の大きさ',
  'small-size': '見出しと補足の文字の大きさ',
} as const

/** 全部のトークンの値。1つでも抜けると型エラーになる。 */
export type Theme = Record<keyof typeof TOKENS, string>
```

- **名前と値を分ける。** パーツを作る人は名前の役割だけを見て書き、値はアプリごとに決める。`Theme` は全部の名前を必須にした型なので、値を1つ書き忘れると型エラーになる。
- **名前は、色ではなく役割で付ける。** `white` ではなく `surface` にしておくと、暗いテーマでも意味が変わらない。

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

11個です。非UI の5個は 001 のコードを1文字も直していません。001 の UI の3個は、Props を変えず、見た目だけを CSS に移しました。

| パーツ | 種類 | 引数（UI は Props） |
| --- | --- | --- |
| `apply-theme` | 副作用（テーマを要素に置く、**足した**） | `theme` `scheme` `root` |
| `SchemePicker` | UI（明暗の切り替え、**足した**） | `options` `pickedId` `onPick` |
| `Stacked` | レイアウト（上下に並べる、**足した**） | `Top` `Bottom` |
| `Board` `BranchList` `TwoPanes` | UI（**見た目を CSS に移した**） | 001 と同じ |
| `saved-value` `move-branch` `count-below` `branch-rows` `status-columns` | 001 と同じ | |

### テーマを置くパーツ

**`parts/apply-theme.ts`**

```ts
import type { Value } from '../library/value'

type Needs = {
  theme: Record<string, string>
  scheme: Value<string>
  /** トークンを置く要素。この要素の中の全部のパーツに効く。 */
  root: { style: Pick<CSSStyleDeclaration, 'setProperty'> }
}

/** テーマの値を CSS カスタムプロパティとして置き、明暗を color-scheme に反映する。 */
export const applyTheme = ({ theme, scheme, root }: Needs) => {
  for (const [name, value] of Object.entries(theme)) root.style.setProperty(`--${name}`, value)
  const apply = () => root.style.setProperty('color-scheme', scheme.getState())
  apply()
  scheme.subscribe(apply)
  return {}
}
```

明暗を変えたときに書き換えるのは、`color-scheme` の1つだけです。`light-dark(明, 暗)` と書いた色は、ブラウザーが `color-scheme` に合わせて選びます。`light dark` にすると、OS の設定に従います。

### UI のパーツ

`Board` は、画面の幅ではなく、自分の幅で列の並べ方を決めます（container queries）。同じパーツが、広い外側では横に、狭いカードの中では縦に並びます。

**`parts/Board.tsx`**

```tsx
import type { ComponentType } from 'react'
import css from './Board.module.css'

type Card = { id: string; title: string; note: string; upper: boolean }
type Column<Id extends string> = { id: Id; label: string; cards: Card[] }
type Props<Id extends string> = {
  rootId: string
  columnsOf: (rootId: string) => Column<Id>[]
  onMove: (cardId: string, to: Id) => void
  /** 上位のカードの中に出すもの。渡さなければ何も出ない。 */
  Inside?: ComponentType<{ rootId: string }>
}

export const Board = <Id extends string>({ rootId, columnsOf, onMove, Inside }: Props<Id>) => {
  const columns = columnsOf(rootId)
  return (
    <div className={css.board}>
      <div className={css.columns}>
        {columns.map((column) => (
          <section key={column.id} aria-label={column.label} className={css.column}>
            <h3 className={css.title}>
              {column.label} {column.cards.length}
            </h3>
            {column.cards.map((card) => (
              <article key={card.id} aria-label={card.title} className={css.card}>
                {card.title} <span className={css.count}>{card.note}</span>
                <div className={css.moves}>
                  {columns
                    .filter((to) => to.id !== column.id)
                    .map((to) => (
                      <button
                        key={to.id}
                        aria-label={`${card.title}を${to.label}へ`}
                        onClick={() => onMove(card.id, to.id)}
                        className={css.button}
                      >
                        {to.label}へ
                      </button>
                    ))}
                </div>
                {card.upper && Inside && <Inside rootId={card.id} />}
              </article>
            ))}
          </section>
        ))}
      </div>
    </div>
  )
}
```

**`parts/Board.module.css`**

```css
/* 列の並べ方は、画面ではなく、このボードの幅で決める */
.board {
  container-type: inline-size;
}

.columns {
  display: grid;
  gap: calc(var(--space) * 2);

  @container (min-width: 400px) {
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
  }
}

.column {
  padding: calc(var(--space) * 2);
  border-radius: var(--radius);
  background: var(--sunken);
  color: var(--text);
  font: var(--text-size) var(--font);
}

.title {
  margin: 0;
  color: var(--text-dim);
  font: bold var(--small-size) var(--font);
}

.card {
  margin-top: calc(var(--space) * 1.5);
  padding: calc(var(--space) * 2);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);

  /* 子結合子 > を使う。子孫結合子では、内側のボードのボタンにも当たる */
  &:hover > .moves > .button {
    border-color: var(--line);
  }
}

.count {
  color: var(--text-dim);
}

.moves {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space);
  margin: var(--space) 0;
}

.button {
  padding: 0 var(--space);
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-dim);
  font: var(--small-size) var(--font);

  &:hover {
    background: var(--sunken);
    color: var(--text);
  }

  &:focus-visible {
    outline: 2px solid var(--accent);
  }
}
```

**`parts/BranchList.tsx`** 階層の深さは、データなので `style` で渡す

```tsx
import type { CSSProperties } from 'react'
import css from './BranchList.module.css'

type Row = { id: string; title: string; depth: number; done: number; total: number }
type Props = { rows: Row[]; pickedId: string; onPick: (id: string) => void }

export const BranchList = ({ rows, pickedId, onPick }: Props) => {
  return (
    <nav aria-label="上位のタスク">
      {rows.map((row) => (
        <button
          key={row.id}
          aria-pressed={row.id === pickedId}
          onClick={() => onPick(row.id)}
          className={css.row}
          style={{ '--depth': row.depth } as CSSProperties}
        >
          {row.title} <span className={css.count}>{row.done} / {row.total}</span>
        </button>
      ))}
    </nav>
  )
}
```

**`parts/BranchList.module.css`**

```css
.row {
  display: flex;
  justify-content: space-between;
  gap: calc(var(--space) * 2);
  width: 100%;
  padding: calc(var(--space) * 1.5) calc(var(--space) * 2);
  padding-left: calc(var(--space) * (2 + 4 * var(--depth)));
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text);
  font: var(--text-size) var(--font);
  text-align: left;

  &:hover {
    background: var(--sunken);
  }

  &:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  &[aria-pressed='true'] {
    background: var(--accent);
    color: var(--on-accent);

    > .count {
      color: inherit;
    }
  }
}

.count {
  flex: none;
  color: var(--text-dim);
}
```

**`parts/SchemePicker.tsx`**

```tsx
import css from './SchemePicker.module.css'

type Props = {
  options: { id: string; label: string }[]
  pickedId: string
  onPick: (id: string) => void
}

export const SchemePicker = ({ options, pickedId, onPick }: Props) => {
  return (
    <div role="group" aria-label="明暗" className={css.group}>
      {options.map((option) => (
        <button
          key={option.id}
          aria-pressed={option.id === pickedId}
          onClick={() => onPick(option.id)}
          className={css.button}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
```

**`parts/SchemePicker.module.css`** `.button` は `Board` にもあるが、ビルドで別の名前になる

```css
.group {
  display: flex;
  gap: var(--space);
}

.button {
  padding: var(--space) calc(var(--space) * 2);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font: var(--small-size) var(--font);

  &:hover {
    border-color: var(--accent);
  }

  &:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  &[aria-pressed='true'] {
    background: var(--accent);
    color: var(--on-accent);
  }
}
```

**`parts/TwoPanes.tsx`**

```tsx
import type { ComponentType } from 'react'
import css from './TwoPanes.module.css'

export const TwoPanes = ({ Left, Right }: { Left: ComponentType; Right: ComponentType }) => {
  return (
    <div className={css.panes}>
      <Left />
      <Right />
    </div>
  )
}
```

**`parts/TwoPanes.module.css`**

```css
.panes {
  display: grid;
  gap: calc(var(--space) * 4);
  align-items: start;

  @media (min-width: 720px) {
    grid-template-columns: 260px minmax(0, 1fr);
  }
}
```

**`parts/Stacked.tsx`**

```tsx
import type { ComponentType } from 'react'
import css from './Stacked.module.css'

export const Stacked = ({ Top, Bottom }: { Top: ComponentType; Bottom: ComponentType }) => {
  return (
    <div className={css.stack}>
      <Top />
      <Bottom />
    </div>
  )
}
```

**`parts/Stacked.module.css`**

```css
.stack {
  display: grid;
  gap: calc(var(--space) * 4);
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

見た目の値は、`theme.ts` の1か所にあります。

**`theme.ts`**

```ts
import type { Theme } from './library/theme'

/** アプリの見た目は、ここだけで決める。light-dark() は、color-scheme に合わせてどちらかの色になる。 */
export const theme: Theme = {
  page: 'light-dark(#ffffff, #14171c)',
  surface: 'light-dark(#ffffff, #262b33)',
  sunken: 'light-dark(#e9edf2, #1b1f26)',
  text: 'light-dark(#1b2430, #e6eaf0)',
  'text-dim': 'light-dark(#556070, #a3adba)',
  line: 'light-dark(#c3cbd6, #465060)',
  accent: 'light-dark(#1f5fbf, #8ab8ff)',
  'on-accent': 'light-dark(#ffffff, #10233f)',
  space: '4px',
  radius: '6px',
  font: 'system-ui, sans-serif',
  'text-size': '14px',
  'small-size': '12px',
}
```

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { applyTheme } from './parts/apply-theme'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'
import { SchemePicker } from './parts/SchemePicker'
import { Stacked } from './parts/Stacked'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'
import { theme } from './theme'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

const SCHEMES = [
  { id: 'light dark', label: 'OS に合わせる' },
  { id: 'light', label: '明るい' },
  { id: 'dark', label: '暗い' },
]

export const assemble = (
  first: Task[],
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  root: Parameters<typeof applyTheme>[0]['root'],
) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })
  const scheme = app.use('明暗の保存', savedValue<string>, { key: 'scheme', first: SCHEMES[0]!.id, storage })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // 見た目
  app.use('テーマの反映', applyTheme, { theme, scheme: scheme.value, root })

  // UI。同じ Board を、外側と内側の2か所で使う
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move })
  const Outside = app.show('外側のボード', Board<Status>, { columnsOf, onMove: move, rootId: picked.value, Inside })
  const Schemes = app.show('明暗の切り替え', SchemePicker, { options: SCHEMES, pickedId: scheme.value, onPick: scheme.set })
  const Side = app.show('左側', Stacked, { Top: Schemes, Bottom: Summary })
  const Screen = app.show('画面', TwoPanes, { Left: Side, Right: Outside })

  return { Screen, diagram: app.diagram }
}
```

**`base.css`** どのパーツにも入らない、ページの背景と余白

```css
body {
  margin: 0;
  padding: calc(var(--space) * 4);
  background: var(--page);
}
```

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import './base.css'
import { example } from './example'

const { Screen } = assemble(example, localStorage, document.documentElement)
createRoot(document.getElementById('root')!).render(<Screen />)
```

`apply-theme` は最初の描画より前に動くので、保存した明暗と違う色が一瞬出ることはありません。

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

検証したのは、別々に作ったパーツの CSS が互いに影響せず、見た目を1か所で変えられるかです。結果は、**できました。ただし、CSS Modules だけでは足りず、セレクターの決まりが要りました**。

`node scripts/try-approach.mjs approaches/027-css-modules-theme /tmp/try` で、このファイルのコードを取り出し、型の確認・下の12のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。このスクリプトは CSS を扱っていなかったので、md の CSS を取り出し、テストでも CSS を処理するように直しました。

次は Chromium で、11件の例（要素74個）を開いて調べた結果です。

### 3つの書き方とふつうの CSS を比べる

同じ見た目を4通りで書きました。`@scope` の形は、各パーツのルートに `data-part` を付け、`@scope ([data-part="Board"]) to (:scope [data-part])` で、入れ子のパーツを範囲から外しています。1行目は、全部の CSS を読み込んだときと、そのパーツの CSS だけを残したときの computed style を比べた数です（幅・高さのような、置く場所で決まるものは除く）。

| | ふつうの CSS | CSS Modules（この案） | `@scope` | インラインの `style` |
| --- | --- | --- | --- | --- |
| ほかのパーツの CSS で見た目が変わった要素 | `Board` の59個のうち21個 | 0個 | 0個 | なし（CSS がない） |
| CSS 6ファイルを読み込む720通りの順番でできる見た目 | 2通り | 1通り | 1通り | なし（CSS がない） |
| `Board` を後から読み込んだとき | 変わる | 変わらない | 変わらない | 試していない |
| 外側のカードのホバーが、内側のカードに当たるか | 確かめられない（ぶつかった `.button` のせいで、枠が常に出る） | 当たらない（`>` を使った場合） | 当たらない（`to` を書いた場合） | ホバーを書けない |
| `:hover`・`:focus-visible`・container queries | 書ける | 書ける | 書ける | 書けない |
| トークンの名前の間違い | テスト | テスト | テスト | 型エラー |
| CSS（gzip） | 0.65 KB | 0.72 KB | 0.72 KB | 0.08 KB（JavaScript が約0.3 KB 増える） |

- **ふつうの CSS がぶつかったのは、`.button` と `.count`。** 2人が別々に付けても、同じになりやすい名前だった。
- **CSS Modules でも、入れ子の同じパーツには漏れる。** `.card:hover .button` と子孫結合子で書くと、外側のカードにマウスを乗せただけで、内側のボードの2枚のカードのボタンにも枠が付いた。内側のボードも同じクラス名を持つため。`.card:hover > .moves > .button` にすると直った。`@scope` でも、`to` を書かないと同じことが起きる。
- **`className` を Props で渡すと、順番に依存する。** CSS Modules の形で、`SchemePicker` の `.button` を `Board` のボタンにも付けると、720通りが半分ずつ2つの見た目に分かれた。詳細度が同じなので、後から読み込んだほうが勝つ。
- **CSS Modules を選んだ理由。** 漏れと順番の結果は `@scope` と同じだった。CSS Modules は名前をビルドが重ならないようにするが、`@scope` は `data-part` の名前を人が重ならないように付け、全部のパーツが付けている必要がある。対応も、`@scope` が主なブラウザーでそろったのは2026年3月（[MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/@scope)）。入れ子を外す範囲を言語の機能で書けるのは `@scope` の利点。

### テーマ

- **明暗を切り替えても、再レンダリングされるのは `SchemePicker` だけ。** `SchemePicker` と、それをつなぐコンポーネントの2つだけがレンダリングされた。変わった DOM の属性は、`<html>` の `style` と、2つのボタンの `aria-pressed` の3つ。
- **リロードしても、選んだ明暗で開く。**
- **1か所で全体が変わる。** `--space` を 2px にすると、サマリー・明暗の切り替え・ボードの全部の余白が変わった。

### そのほか

- **速さは 001 と変わらない。** 作った例（1,098件、サマリー233行、カード59枚）で内側のカードを動かし、クリックからレイアウトまでの中央値は、001 が2.2ミリ秒、この案が2.4ミリ秒。CPU を4倍スロットリングすると、9.6ミリ秒と9.7ミリ秒。明暗の切り替えは5.1ミリ秒、スロットリングすると22.1ミリ秒だった。
- **上位のタスクを動かせる。** 枝を選び、外側と内側の2つの階層を見ながら、上位のカードを動かせた。幅390px でも、列が縦に並んで使えた。

作りながら分かったこと：

- **Vitest は、CSS を処理しない設定が既定。** そのままだと、`css.nope` のようにないクラスでも名前が返り、`?raw` で読んでも中身が得られない。テストの設定に `css: true` が要る。
- **Vite の型では、CSS Modules のクラス名の間違いは型エラーにならない。** どんな名前も受け付ける型になっている。そのため、クラス名の一致をテストで確かめている。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { assemble } from './assemble'
import base from './base.css?raw'
import { example } from './example'
import { TOKENS, type Theme } from './library/theme'
import { state } from './library/value'
import { applyTheme } from './parts/apply-theme'
import { theme } from './theme'

afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const fakeRoot = () => {
  const set = new Map<string, string | null>()
  return { set, style: { setProperty: (name: string, value: string | null) => void set.set(name, value) } }
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel

const code = import.meta.glob<string>('./parts/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true })
const styles = import.meta.glob<string>('./parts/*.css', { query: '?raw', import: 'default', eager: true })
const all = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((m) => m[1]!))].sort()

/** 1つのパーツの CSS と TSX を照らし、決まりに合わないところを全部返す。 */
const problems = (css: string, tsx: string) => {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const found: string[] = []

  // 選択子は、自分のクラスから始め、子結合子 > だけでつなぐ
  const one = String.raw`(?:::?[\w-]+|\[[^\]]+\])*`
  const chain = String.raw`(?:\s*>\s*\.[\w-]+${one})*`
  const top = new RegExp(String.raw`^\.[\w-]+${one}${chain}$`)
  const nested = new RegExp(String.raw`^(?:&${one}${chain}|>\s*\.[\w-]+${one}${chain})$`)
  const open: string[] = []
  for (const [, before = '', mark] of text.matchAll(/([^{};]*)([{};])/g)) {
    if (mark === '}') open.pop()
    if (mark !== '{') continue
    const selector = before.trim()
    const inside = open.some((s) => !s.startsWith('@'))
    if (!selector.startsWith('@') && !selector.split(',').every((s) => (inside ? nested : top).test(s.trim())))
      found.push(`選択子 ${selector}`)
    open.push(selector)
  }

  // 使ってよいのは、共通のトークンと、自分の TSX が style で渡す変数だけ
  for (const name of all(text, /var\(--([\w-]+)/g))
    if (!Object.hasOwn(TOKENS, name) && !tsx.includes(`'--${name}'`)) found.push(`トークン ${name}`)
  for (const color of all(text, /(#[\da-f]{3,8}\b|\b(?:rgb|hsl|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\()/gi))
    found.push(`色 ${color}`)

  // クラス名は、TSX と CSS でちょうど一致する
  const made = all(text, /\.([a-z][\w-]*)/gi)
  const used = all(tsx, /\bcss\.(\w+)/g)
  for (const name of made) if (!used.includes(name)) found.push(`使っていないクラス ${name}`)
  for (const name of used) if (!made.includes(name)) found.push(`CSS にないクラス ${name}`)
  return found
}

test('パーツは、共通ライブラリ・React と、自分と同じ名前の CSS のほかを import していない', () => {
  const imports = Object.entries(code).flatMap(([file, text]) => {
    const own = `${file.replace('./parts/', './').replace(/\.tsx?$/, '')}.module.css`
    return all(text, /(?:from|import)\s*\(?'([^']+)'/g)
      .filter((x) => !['react', '../library/value', own].includes(x))
      .map((x) => `${file} ${x}`)
  })
  expect(Object.keys(code)).toHaveLength(11)
  expect(imports).toEqual([])
})

test.each(Object.entries(styles))('%s は、CSS の決まりを守っている', (file, css) => {
  expect(problems(css, code[file.replace('.module.css', '.tsx')]!)).toEqual([])
})

test('CSS の決まりに合わないところを見つける', () => {
  const tsx = "css.a css.b css.c style={{ '--own': 1 }}"
  const good = '.a { color: var(--text); &:hover > .b { gap: calc(var(--own) * 1px) } } .c { @container (width > 1px) { gap: 0 } }'
  expect(problems(good, tsx)).toEqual([])
  expect(problems('.a:hover .b {} .c {}', tsx)).toEqual(['選択子 .a:hover .b'])
  expect(problems('.a { .b {} } .c {}', tsx)).toEqual(['選択子 .b'])
  expect(problems('.a, button {} .b {} .c {}', tsx)).toEqual(['選択子 .a, button'])
  expect(problems('.a { color: var(--txet) } .b {} .c {}', tsx)).toEqual(['トークン txet'])
  expect(problems('.a { color: #fff } .b {} .c {}', tsx)).toEqual(['色 #fff'])
  expect(problems('.a {} .b {} .d {}', tsx)).toEqual(['使っていないクラス d', 'CSS にないクラス c'])
})

test('どのトークンも、どこかの CSS で使われている', () => {
  const used = all([base, ...Object.values(styles)].join(), /var\(--([\w-]+)/g)
  expect(Object.keys(TOKENS).filter((name) => !used.includes(name))).toEqual([])
})

test('テーマの値が全部置かれ、明暗を変えると color-scheme だけが変わる', () => {
  const root = fakeRoot()
  const scheme = state('light')
  applyTheme({ theme, scheme: scheme.value, root })
  expect(root.set.get('--surface')).toBe(theme.surface)
  expect(root.set.size).toBe(Object.keys(TOKENS).length + 1)
  root.set.clear()
  scheme.set('dark')
  expect([...root.set]).toEqual([['color-scheme', 'dark']])
})

test('選んだ明暗は、作り直しても残っている', () => {
  const storage = memory()
  const first = assemble(example, storage, fakeRoot())
  render(<first.Screen />)
  fireEvent.click(screen.getByRole('button', { name: '暗い' }))
  cleanup()
  const root = fakeRoot()
  const second = assemble(example, storage, root)
  render(<second.Screen />)
  expect(root.set.get('color-scheme')).toBe('dark')
  expect(screen.getByRole('button', { name: '暗い' }).ariaPressed).toBe('true')
})

test('トークンの渡し忘れと、ないトークンは、型エラーになる', () => {
  const { surface: _, ...rest } = theme
  // @ts-expect-error surface の値がない
  void (rest satisfies Theme)
  // @ts-expect-error shadow というトークンはない
  void ({ ...theme, shadow: 'none' } satisfies Theme)
})

test('枝を選び、2つの階層を見ながら、上位のタスクを動かせる', () => {
  const { Screen } = assemble(example, memory(), fakeRoot())
  render(<Screen />)
  fireEvent.click(screen.getByRole('button', { name: '古いデータの移行を終わったへ' }))
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  fireEvent.click(screen.getByRole('button', { name: '取引先の移行をこれからへ' }))
  expect(columnOf('古いデータの移行')).toBe('進行中')
  fireEvent.click(branch(/^受注の受付/))
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
  expect(columnOf('在庫との照合')).toBe('進行中')
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [011 JSON の設定](../011-json-config/README.md) | [024 コード分割](../024-lazy-parts/README.md) | 027 この案 |
| --- | --- | --- | --- | --- |
| 見た目の書き方 | インラインの `style` | インラインの `style` | インラインの `style` | CSS Modules と design tokens |
| 1か所で変えられるもの | データと操作のつなぎ方 | 置くパーツと Props | いつ読み込むか | 色・余白・文字・明暗 |
| パーツが暗黙に頼るもの | なし | registry の名前 | なし | トークンの名前 |

Tailwind CSS や CSS-in-JS のライブラリでも、トークンを共有できます。技術スタックを変えないため、Vite が標準で扱える CSS Modules を使いました。

**使うとよい場合**：UI のパーツを複数の人が作るか、アプリごとに見た目を変えたいとき。値が決まった小さいアプリで、ホバーも幅の対応も要らなければ、インラインの `style` で足ります。

## 弱い点とオーナーの指摘

弱い点：

- **トークンへの依存が、引数にも `diagram()` にも出ない。** パーツを別のアプリへ持って行くと、トークンの値を渡し忘れても、色が付かないだけでエラーにならない。この案の `Theme` 型とテストを一緒に使う必要がある。
- **継承するプロパティは漏れる。** 外側の要素に `text-align`・`letter-spacing`・`text-transform`・`cursor`・`white-space`・`word-spacing` を付けると、`Board` の中も変わった。`color` と `font` は、`Board` が自分で決めているので変わらない。
- **CSS の決まりは、正規表現で確かめている。** `white` のような色の名前や、`:not()` のような引数のある擬似クラスは扱えない（色の名前は見逃し、引数のある擬似クラスは正しくても失敗にする）。長く使うなら Stylelint に移すほうがよい見込み。
- **`className` を受け取らない決まりは、テストしていない。** 1か所だけ見た目を変えたいときは、パーツに Props を足すことになる。
- **トークンを足すには、共通ライブラリを直す。** 1つのパーツしか使わない値でも、全部のアプリのテーマに値が要る。
- **文字と背景の明暗差は測っていない。** 明るいテーマも暗いテーマも、目で見ただけ。
- **Safari と Firefox では動かしていない。** `light-dark()` に対応していない古いブラウザーでは、色が付かない見込み。

オーナーの指摘：まだありません。
