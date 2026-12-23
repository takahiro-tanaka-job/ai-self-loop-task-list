# 004 3種類とも React コンポーネントで作る

## 狙い

store の保持・更新・表示の3つの責務を、それぞれ React コンポーネントに分け、JSX で組み立てるアーキテクチャです。

- **構成**：store を持つ Provider、アクションの Provider、Presentational コンポーネントの3種類。派生状態だけは、純粋関数のセレクターにする
- **状態の持ち方**：`StoreProvider` が Zustand の store を所有し、store と現在の state を別々の Context で渡す
- **データフロー**：store → Context → セレクター（派生状態）→ Props → UI → コールバック → アクション → store の単方向
- **依存の向き**：パーツどうしは import しない。UI は store も Context も知らない。`App.tsx` だけが全体を知り、どの Context をどのパーツに渡すかを決める
- **トレードオフ**：React の仕組みだけで組み立てられ、UI は単独でテストや差し替えができる。一方、Provider の入れ子が深くなり、Provider が抜けていても実行時まで分からない

## 全体の形

```mermaid
flowchart LR
  H["store を持つ Provider<br/>StoreProvider"] -->|"state（Props）"| U["Presentational コンポーネント<br/>Board・BranchList"]
  U -->|"コールバック（onMove・onPick）"| M["アクションの Provider<br/>MoveBranch・SetValue"]
  M -->|"setState"| H
```

単方向データフローです。UI のパーツはコールバックを呼ぶだけで、自分では state を持ちません。store が更新され、新しい Props で再レンダリングされて、初めてカードが動きます。

この案は、オーナーの次の依頼（2026-12-23）から始めました。

> ・（ストアのホストするパーツ）Zustand のストアをホストする非UIのパーツ
> ・（ストアを更新するメソッドのパーツ）Zustand のストア更新する非UIのパーツ
> ・（UIのパーツ）PropsでUIを描画するパーツ（更新はイベントで外部に送出してPropsから入れなおす）
>
> 以上、全部Reactのコントールを核として作れませんか？

決まりは3つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/context`・React・Zustand だけ。Zustand を使うのは、store を持つ Provider とアクションの Provider だけ。
2. UI のパーツは controlled な Presentational コンポーネントにする。Props とコールバックだけを使い、store も Context も知らない。
3. どのパーツをどうつなぐかは、`App.tsx` の JSX だけに書く。

| 分け方 | 中身 | タスク管理を知っているか |
| --- | --- | --- |
| 共通ライブラリ（`library/`） | 型の付いた Context と、それをつなぐコンポーネント。69行 | 知らない |
| パーツ群（`parts/`） | 下の3種類と、派生状態のセレクター | パーツごとに、自分の分だけ |
| 組み立て（`App.tsx`） | どのパーツをどうつなぐか | 全部知っている |

| 依頼の種類 | React での形 | DOM | 受け取る | 渡す |
| --- | --- | --- | --- | --- |
| ストアをホストする | store を持つ Provider | なし | 初期値、保存先 | store と、現在の state（Context） |
| ストアを更新する | アクションの Provider | なし | store（Context） | アクション（Context） |
| UI | Presentational コンポーネント | あり | Props | コールバックの呼び出し |

2種類の Provider は、DOM を足さず `children` だけを返します。

## 共通ライブラリ

**`library/context.tsx`** 型の付いた Context と、Provider・派生状態・Props への接続

```tsx
import { createContext, use, type ComponentType, type Context, type ReactNode } from 'react'

const MISSING = Symbol('Provider がない')

type Named = { name: string; context: Context<unknown> }
// output と input は型だけの印で、実行時には存在しない。Task[] を渡す Context を、
// title を使わないコンポーネントが読めるように、読む側と渡す側の型（変性）を分けている
/** 読む側から見た Context。T を読める。 */
export type Readable<T> = Named & { output?: T }
/** Provider 側から見た Context。T を渡せる。 */
export type Providable<T> = Named & { input?: (value: T) => void }
/** 名前の付いた、既定値のない Context。 */
export type RequiredContext<T> = Readable<T> & Providable<T>

export const createRequiredContext = <T,>(name: string): RequiredContext<T> => {
  return { name, context: createContext<unknown>(MISSING) }
}

/** Context を読む。Provider がなければ、Context の名前を出してエラーにする。 */
export const useRequired = <T,>(source: Readable<T>): T => {
  return required(source, use(source.context))
}

const required = <T,>(source: Readable<T>, value: unknown): T => {
  if (value === MISSING) throw new Error(`「${source.name}」の Provider がない`)
  return value as T
}

export const Provide = <T,>({ to, value, children }: { to: Providable<T>; value: T; children: ReactNode }) => {
  return <to.context value={value}>{children}</to.context>
}

type Sources<Values> = { [K in keyof Values]?: Readable<Values[K]> }

const useAll = <Values,>(from: Sources<Values>): Partial<Values> => {
  const values: Partial<Values> = {}
  // use だけは、ループの中で呼んでよい
  for (const key of Object.keys(from) as (keyof Values)[]) {
    values[key] = required(from[key]!, use(from[key]!.context))
  }
  return values
}

/** Context の値から派生状態を計算し、別の Context で渡す Provider。 */
export const Derive = <Values extends object, T>(props: {
  from: { [K in keyof Values]: Readable<Values[K]> }
  select: (values: Values) => T
  to: Providable<T>
  children: ReactNode
}) => {
  const { from, select, to, children } = props
  const values = useAll<Values>(from) as Values
  return (
    <Provide to={to} value={select(values)}>
      {children}
    </Provide>
  )
}

/** Presentational コンポーネントの Props に、Context の値を渡す。残りの Props はそのまま書く。 */
export const Connect = <Props extends object, From extends Sources<Props>>(
  props: { view: ComponentType<Props>; from: From & { [K in Exclude<keyof From, keyof Props>]: never } } & Omit<
    Props,
    keyof From
  >,
) => {
  const { view: View, from, ...rest } = props
  return <View {...({ ...rest, ...useAll<Props>(from) } as unknown as Props)} />
}
```

| export | 役割 |
| --- | --- |
| `createRequiredContext` | 既定値のない Context を、名前を付けて作る |
| `useRequired` | Context を読むカスタムフック。Provider がなければエラーにする |
| `Provide` | 値を Context で渡す Provider |
| `Derive` | Context の値からセレクターで派生状態を計算し、別の Context で渡す |
| `Connect` | Presentational コンポーネントの Props に、Context の値を渡す。react-redux の `connect` に近い |

Zustand は、共通ライブラリには出てきません。

## パーツ群

### store を持つ Provider

**`parts/StoreProvider.tsx`**

```tsx
import { useEffect, useState, type ReactNode } from 'react'
import { createStore, useStore, type StoreApi } from 'zustand'
import { Provide, type Providable } from '../library/context'

type Props<T> = {
  first: T
  storageKey: string
  storage: Pick<Storage, 'getItem' | 'setItem'>
  /** store そのものを渡す Context。アクションのパーツだけが読む */
  store: Providable<StoreApi<T>>
  /** 現在の state を渡す Context */
  value: Providable<T>
  children: ReactNode
}

export const StoreProvider = <T,>({ first, storageKey, storage, store, value, children }: Props<T>) => {
  const [api] = useState(() => {
    const text = storage.getItem(storageKey)
    return createStore<T>(() => (text === null ? first : JSON.parse(text)))
  })
  const now = useStore(api)
  useEffect(
    () => api.subscribe((next) => storage.setItem(storageKey, JSON.stringify(next))),
    [api, storage, storageKey],
  )
  return (
    <Provide to={store} value={api}>
      <Provide to={value} value={now}>
        {children}
      </Provide>
    </Provide>
  )
}
```

Context を2つに分けたのは、store そのものはアクションの Provider だけに渡し、ほかには現在の state だけを渡すためです。

### アクションの Provider

**`parts/MoveBranch.tsx`** 枝を動かすアクション

```tsx
import type { ReactNode } from 'react'
import type { StoreApi } from 'zustand'
import { Provide, useRequired, type Providable, type Readable } from '../library/context'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }
type Props<T extends Item> = {
  store: Readable<StoreApi<T[]>>
  action: Providable<(id: string, to: Status) => void>
  children: ReactNode
}

export const MoveBranch = <T extends Item>({ store, action, children }: Props<T>) => {
  const { getState, setState } = useRequired(store)
  const move = (id: string, to: Status) => setState(moved(getState(), id, to), true)
  return (
    <Provide to={action} value={move}>
      {children}
    </Provide>
  )
}

const moved = <T extends Item>(all: T[], id: string, to: Status): T[] => {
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

**`parts/SetValue.tsx`** 値を置き換えるアクション

```tsx
import type { ReactNode } from 'react'
import type { StoreApi } from 'zustand'
import { Provide, useRequired, type Providable, type Readable } from '../library/context'

type Props<T> = { store: Readable<StoreApi<T>>; action: Providable<(next: T) => void>; children: ReactNode }

export const SetValue = <T,>({ store, action, children }: Props<T>) => {
  const { setState } = useRequired(store)
  return (
    <Provide to={action} value={(next: T) => setState(next, true)}>
      {children}
    </Provide>
  )
}
```

### Presentational コンポーネント

`BranchList` と `Board` は、001 と同じコンポーネントです。

**`parts/BranchList.tsx`**

```tsx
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
          style={{ display: 'block', width: '100%', textAlign: 'left', paddingLeft: 8 + row.depth * 16 }}
        >
          {row.title} {row.done} / {row.total}
        </button>
      ))}
    </nav>
  )
}
```

**`parts/Board.tsx`**

```tsx
import type { ComponentType } from 'react'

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
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8 }}>
      {columns.map((column) => (
        <section key={column.id} aria-label={column.label} style={{ background: '#eef1f5', padding: 8 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>
            {column.label} {column.cards.length}
          </h3>
          {column.cards.map((card) => (
            <article key={card.id} aria-label={card.title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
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
          ))}
        </section>
      ))}
    </div>
  )
}
```

**`parts/TwoPanes.tsx`**

```tsx
import type { ReactNode } from 'react'

export const TwoPanes = ({ left, right }: { left: ReactNode; right: ReactNode }) => {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
      {left}
      {right}
    </div>
  )
}
```

### 派生状態のセレクター

依頼の3種類に入らないものが1つありました。「下の件数」のような派生状態の計算です。これは React も store も知らない純粋関数にして、`Derive` の `select` に渡します。コンポーネントツリーに入るのは `Derive` なので、組み立ては JSX のままです。

**`parts/count-below.ts`**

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

**`parts/branch-rows.ts`**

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

**`parts/status-columns.ts`**

```ts
type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

export const statusColumns = ({ items, counts }: { items: Item[]; counts: Map<string, Count> }) => {
  const children = Map.groupBy(items, (t) => t.parentId)
  return (rootId: string) => {
    const cards = (children.get(rootId) ?? []).map((t) => {
      const c = counts.get(t.id)!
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
}
```

## 組み立て

**`App.tsx`**

```tsx
import type { StoreApi } from 'zustand'
import { Connect, createRequiredContext, Derive } from './library/context'
import { Board } from './parts/Board'
import { branchRows } from './parts/branch-rows'
import { BranchList } from './parts/BranchList'
import { countBelow } from './parts/count-below'
import { MoveBranch } from './parts/MoveBranch'
import { SetValue } from './parts/SetValue'
import { statusColumns } from './parts/status-columns'
import { StoreProvider } from './parts/StoreProvider'
import { TwoPanes } from './parts/TwoPanes'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }

// Context。パーツどうしは、これだけでつながる
const TaskStore = createRequiredContext<StoreApi<Task[]>>('タスクのストア')
const Tasks = createRequiredContext<Task[]>('タスク')
const PickedStore = createRequiredContext<StoreApi<string>>('選んだ枝のストア')
const Picked = createRequiredContext<string>('選んだ枝')
const Move = createRequiredContext<(id: string, to: Task['status']) => void>('枝を動かす')
const Pick = createRequiredContext<(id: string) => void>('枝を選ぶ')
const Counts = createRequiredContext<ReturnType<typeof countBelow>>('下の件数')
const Rows = createRequiredContext<ReturnType<typeof branchRows>>('枝の行')
const Columns = createRequiredContext<ReturnType<typeof statusColumns>>('状態の列')

export const App = ({ first, storage }: { first: Task[]; storage: Pick<Storage, 'getItem' | 'setItem'> }) => {
  return (
    // 1. store を持つ Provider
    <StoreProvider store={TaskStore} value={Tasks} first={first} storageKey="tasks" storage={storage}>
      <StoreProvider store={PickedStore} value={Picked} first={first[0]!.id} storageKey="picked" storage={storage}>
        {/* 2. アクションを渡す Provider */}
        <MoveBranch store={TaskStore} action={Move}>
          <SetValue store={PickedStore} action={Pick}>
            {/* 派生状態 */}
            <Derive from={{ items: Tasks }} select={countBelow} to={Counts}>
              <Derive from={{ items: Tasks, counts: Counts }} select={branchRows} to={Rows}>
                <Derive from={{ items: Tasks, counts: Counts }} select={statusColumns} to={Columns}>
                  {/* 3. Presentational コンポーネント */}
                  <TwoPanes
                    left={<Connect view={BranchList} from={{ rows: Rows, pickedId: Picked, onPick: Pick }} />}
                    right={
                      <Connect
                        view={Board<Task['status']>}
                        from={{ rootId: Picked, columnsOf: Columns, onMove: Move }}
                        Inside={InnerBoard}
                      />
                    }
                  />
                </Derive>
              </Derive>
            </Derive>
          </SetValue>
        </MoveBranch>
      </StoreProvider>
    </StoreProvider>
  )
}

const InnerBoard = ({ rootId }: { rootId: string }) => {
  return <Connect view={Board<Task['status']>} from={{ columnsOf: Columns, onMove: Move }} rootId={rootId} />
}
```

`StoreProvider` はタスクと選んだ枝の2か所、`Board` は外側と内側の2か所で使っています。store の Context を読むのは `MoveBranch` と `SetValue` だけだと、この1ファイルで分かります。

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

検証したのは、オーナーの依頼の3種類のパーツを、全部 React コンポーネントとして作れるかです。結果は、**作れました**。

`node scripts/try-approach.mjs approaches/004-react-parts /tmp/try` で、このファイルのコードを取り出し、型の確認・下の9つのテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **3種類とも React コンポーネントで作れた。** パーツどうしの import は1つもない。Presentational コンポーネントが import するのは、`react` の型だけだった。
- **UI は controlled になった。** `Board` のボタンを押すとコールバックが呼ばれるだけで、カードは元の列に残った。新しい Props で再レンダリングすると動いた。
- **上位のタスクを動かせる。** 001 と同じ操作で、同じ件数になった。アンマウントして開き直しても残り、`StrictMode` でも同じだった。
- **同じ画面に2つ置いても混ざらない。** store はモジュールではなく `StoreProvider` が持つので、置いた数だけできる。
- **保存に失敗しても、再レンダリングされる。** 001 では画面が古いまま残った。この案では画面が変わり、失敗は例外として出た。
- **関係のない再レンダリングは起きない。** `StoreProvider` を2つ置き、片方だけを更新すると、もう片方を読む `Derive` のセレクターもコンポーネントも動かなかった。
- **React Compiler が効く。** 共通ライブラリの `Provide`・`Derive`・`Connect`、2種類の Provider、UI のコンポーネント、`App` が、どれもコンパイルされた。
- **1,102件でも、速さは 001 と同じくらい。** 001 と同じ例を Chromium で開き、内側のカードを20回動かした。クリックから次の描画までの中央値は17ミリ秒（001 も17ミリ秒）。CPU を4倍スロットリングすると33〜36ミリ秒（001 は37ミリ秒）だった。

作りながら分かったこと：

- Context の型は、読む側（`Readable`、共変）と渡す側（`Providable`、反変）に分ける必要があった。React の `Context<T>` は不変なので、`title` を使わないパーツに `Task[]` の Context を渡すと型エラーになる。
- `InnerBoard` の `Inside` に `InnerBoard` 自身を渡すと再帰になり、枝ごとに違う深さまで全部の階層が開いた。深いほど幅が狭くなるので、この案では 001 と同じ2段にした。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { App } from './App'
import { example } from './example'
import { Connect, createRequiredContext, Derive } from './library/context'
import { Board } from './parts/Board'
import { SetValue } from './parts/SetValue'
import { StoreProvider } from './parts/StoreProvider'

afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel

test('パーツはほかのパーツを import せず、Presentational コンポーネントは store も Context も知らない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).map(([file, text]) => [
    file.replace(/^\.\/parts\/|\.tsx?$/g, ''),
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => m[1]),
  ])
  expect(Object.fromEntries(imports)).toEqual({
    StoreProvider: ['react', 'zustand', '../library/context'],
    MoveBranch: ['react', 'zustand', '../library/context'],
    SetValue: ['react', 'zustand', '../library/context'],
    'count-below': [],
    'branch-rows': [],
    'status-columns': [],
    BranchList: [],
    Board: ['react'],
    TwoPanes: ['react'],
  })
})

test('上位のカードを動かすと、下の作業が動き、サマリーの件数も変わる', () => {
  render(<App first={example} storage={memory()} />)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  fireEvent.click(screen.getByRole('button', { name: '古いデータの移行を終わったへ' }))
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
})

test('内側のボードで動かしても、外側のカードとサマリーが合う', () => {
  render(<App first={example} storage={memory()} />)
  fireEvent.click(screen.getByRole('button', { name: '取引先の移行を終わったへ' }))
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 2')
  expect(columnOf('古いデータの移行')).toBe('進行中')
})

test('選んだ枝にボードが絞られ、開き直しても残っている（StrictMode でも同じ）', () => {
  const app = (
    <StrictMode>
      <App first={example} storage={memory()} />
    </StrictMode>
  )
  render(app)
  fireEvent.click(branch(/^入力の確認/))
  fireEvent.click(screen.getByRole('button', { name: '与信の照合を進行中へ' }))
  cleanup()
  render(app)
  expect(branch(/^入力の確認/).getAttribute('aria-pressed')).toBe('true')
  expect(columnOf('与信の照合')).toBe('進行中')
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
})

test('同じ画面に2つ置いても、混ざらない', () => {
  render(
    <>
      <App first={example} storage={memory()} />
      <App first={example} storage={memory()} />
    </>,
  )
  fireEvent.click(screen.getAllByRole('button', { name: '古いデータの移行を終わったへ' })[0]!)
  const tops = screen.getAllByRole('navigation').map((nav) => within(nav).getAllByRole('button')[0]!.textContent)
  expect(tops).toEqual(['受注システムの入れ替え 4 / 7', '受注システムの入れ替え 2 / 7'])
})

test('Board は controlled。コールバックを呼ぶだけで、Props が変わるまで動かない', () => {
  const onMove = vi.fn()
  const card = { id: 'x', title: '作業', note: '', upper: false }
  const columns = (at: 'left' | 'right') => () =>
    (['left', 'right'] as const).map((id) => ({ id, label: id, cards: id === at ? [card] : [] }))
  const { rerender } = render(<Board rootId="r" columnsOf={columns('left')} onMove={onMove} />)
  fireEvent.click(screen.getByRole('button', { name: '作業をrightへ' }))
  expect(onMove).toHaveBeenCalledWith('x', 'right')
  expect(columnOf('作業')).toBe('left')
  rerender(<Board rootId="r" columnsOf={columns('right')} onMove={onMove} />)
  expect(columnOf('作業')).toBe('right')
})

// ここから下は、小さい例で確かめる
const NumberStore = createRequiredContext<StoreApi<number>>('数のストア')
const Now = createRequiredContext<number>('数')
const Change = createRequiredContext<(next: number) => void>('数を変える')
const Counter = ({ now, onChange }: { now: number; onChange: (next: number) => void }) => (
  <button onClick={() => onChange(now + 1)}>{now}</button>
)

test('store とアクションの Provider は DOM を出さない。保存に失敗しても、再レンダリングされる', () => {
  const failed = vi.fn((e: ErrorEvent) => e.preventDefault())
  window.addEventListener('error', failed)
  const full = {
    getItem: () => null,
    setItem: () => {
      throw new Error('いっぱい')
    },
  }
  const { container } = render(
    <StoreProvider store={NumberStore} value={Now} first={1} storageKey="n" storage={full}>
      <SetValue store={NumberStore} action={Change}>
        <Connect view={Counter} from={{ now: Now, onChange: Change }} />
      </SetValue>
    </StoreProvider>,
  )
  expect(container.innerHTML).toBe('<button>1</button>')
  fireEvent.click(screen.getByRole('button'))
  expect(container.innerHTML).toBe('<button>2</button>')
  expect(failed).toHaveBeenCalledTimes(1)
  window.removeEventListener('error', failed)
})

test('実行時に分かる間違い：Provider がない', () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(() => render(<Connect view={Counter} from={{ now: Now, onChange: Change }} />)).toThrow(
    '「数」の Provider がない',
  )
  quiet.mockRestore()
})

test('型エラーになる間違い：Props の型の違い・渡し忘れ・存在しない Props', () => {
  void [
    // @ts-expect-error now は数なのに、関数の Context を渡している
    <Connect view={Counter} from={{ now: Change, onChange: Change }} />,
    // @ts-expect-error onChange を渡していない
    <Connect view={Counter} from={{ now: Now }} />,
    // @ts-expect-error Counter に title はない
    <Connect view={Counter} from={{ now: Now, onChange: Change, title: Now }} />,
    // @ts-expect-error 派生状態は文字列なのに、数の Context へ渡している
    <Derive from={{ now: Now }} select={({ now }: { now: number }) => String(now)} to={Now} children={null} />,
  ]
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [002 イベント](../002-event-stream/README.md) | [003 signals](../003-shared-table/README.md) | 004 この案 |
| --- | --- | --- | --- | --- |
| 状態やアクションのパーツ | 引数を受け取り、値とメソッドを返す関数 | イベントハンドラー | 派生フィールドの getter・setter を返す関数 | Provider コンポーネント |
| 組み立て | 関数を順に呼ぶ | パーツを登録する | store に派生フィールドを追加し、UI に渡す | JSX の入れ子 |
| UI のパーツが使うもの | Props だけ | 共通ライブラリの `view` | 共通ライブラリの `useField` | Props だけ |
| Zustand を使う所 | 共通ライブラリ | 共通ライブラリ | 共通ライブラリ | store を持つ・更新する Provider |
| 渡し忘れが分かるとき | コンパイル時 | コンパイル時 | コンパイル時 | Provider がないことは実行時 |

001 とのいちばんの違いは、**全部が React のやり方で済む**ことです。コンポーネントをアンマウントすれば、store も購読も React が片付けます（001 には、破棄する方法がありませんでした）。代わりに、Provider が抜けていても、実行するまで分かりません。

## 弱い点とオーナーの指摘

弱い点：

- **Provider が抜けていても、型エラーにならない。** Context の型が合うかはコンパイル時に分かるが、外側に Provider があるかは分からない。レンダリングすると「「数」の Provider がない」と、Context の名前を出してエラーになる。
- **Provider の入れ子が深くなる。** Provider と `Derive` を1つ足すごとに、JSX が1段深くなる。この例で7段。パーツが増えると読みにくくなる見込み。
- **Provider の順番を、人が考える。** `Derive` は、読む Context の Provider より内側に置く必要がある。
- **1件動かすと、派生状態を全件分再計算する。** 001 と同じ弱い点。1,102件では間に合った。
- 派生状態が、依頼の3種類に入らなかった。store を持つ Provider の仲間とみるか、4種類目とするかは、決めきれていない。
- 依存関係の図は出せない（001 の `diagram()` に当たるものがない）。
- 保存したデータが JSON として壊れていると、エラーで開けない。001 と同じ。

オーナーの指摘：

- 2026-12-23：「狙い」で、どのようなアーキテクチャかがテックリードに分かるように、俯瞰してポイントだけを書く。→ 構成・状態の持ち方・データフロー・依存の向き・トレードオフの5項目に書き直した。
- 2026-12-23：3種類のパーツを、全部 React コンポーネントを核に作る。→ この案。
- 2026-12-23：読む人は React のプロなので、React で使われている表現にする。→ 独自の言い方を使わず、React の用語で書いた。
