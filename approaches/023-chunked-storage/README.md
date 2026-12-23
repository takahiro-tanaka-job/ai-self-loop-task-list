# 023 配列をチャンクに分け、変わったチャンクだけを保存する

## 狙い

state は1つの配列のまま、`localStorage` への保存だけをチャンクに分け、変わったチャンクだけを copy-on-write で書くアーキテクチャです。

- **構成**：001 の依存性注入のまま、タスクを保存するパーツを `saved-value` から `saved-chunks` に差し替える。保存できていないことを知らせる `WithNotice` も足す
- **状態の持ち方**：タスクは 001 と同じく、1つの Zustand の store に全件を持つ。保存データは、256件ずつのチャンクと、どのチャンクが正しいかを示す目次に分ける
- **データフロー**：store → 参照が変わったチャンクだけを、使っていないキーに書く → 目次を1回書いて切り替える → 古いチャンクを消す。画面までの流れは 001 と同じ
- **依存の向き**：パーツどうしは import しない。チャンクのことを知っているのは `saved-chunks` だけで、ほかのパーツは差し替えに気づかない
- **トレードオフ**：33,031件で、1件の変更の保存が約22ミリ秒から約0.6ミリ秒に減り、途中で止まっても前の state が残る。一方、全件をまとめて変えるときは、容量に保存データと同じ大きさの空きが要る

## 全体の形

```mermaid
flowchart LR
  M["move-branch"] -->|"set(tasks)"| V["store<br/>タスク全件"]
  V --> D["派生状態と UI<br/>001 と同じ"]
  V -->|"1. 変わったチャンクだけ"| C["tasks.3.b<br/>使っていないほうのキー"]
  V -->|"2. 目次を1回書く"| I["tasks<br/>slots: aaab…"]
  I -.->|"指している"| C
  V -->|"3. 古いほうを消す"| O["tasks.3.a"]
```

`localStorage` には、複数のキーを一度に書く方法がありません。そこで、チャンクごとに `a` と `b` の2つのキーを用意し、いま使っていないほうに書いてから、目次を書きかえます。

| キー | 値 | 例 |
| --- | --- | --- |
| `tasks` | 目次。`slots` の i 文字目が、i 番目のチャンクの正しいキー | `{"rev":12,"slots":"aaab"}` |
| `tasks.3.b` | 3番目（0から数える）のチャンク。タスクの配列 | `[{"id":"t769",…},…]` |

決まりは4つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value` と React だけ。
2. 目次が指しているチャンクは、上書きも削除もしない。必ず反対側のキーに書く。
3. 目次の `setItem` 1回で、変わったチャンクが全部同時に切り替わる。その前に止まれば前の state、後に止まれば新しい state になる。
4. 変わったかどうかは、要素の参照で比べる。変えないタスクは、同じオブジェクトのまま渡す（`move-branch` は、もともとそうなっている）。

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

10個です。8個は 001 のままで、足したのは `saved-chunks`（78行）と `WithNotice`（14行）の2個です。`saved-value` は、選んだ枝の保存に使い続けます。

| パーツ | 引数（UI は Props） | 戻り値 |
| --- | --- | --- |
| **`saved-chunks` 配列をチャンクに分けて永続化** | `key` `first` `storage` `size` | `value` `set` `unsaved` |
| **`WithNotice` 保存できていないことを知らせる** | `unsaved` `Body` | （UI） |
| `saved-value` 状態の永続化 | `key` `first` `storage` | `value` `set` |
| `move-branch` 枝を動かすアクション | `items` `save` | `move` |
| `count-below` 下の件数を数える | `items` | `counts` |
| `branch-rows` 枝を行に並べる | `items` `counts` | `rows` |
| `status-columns` 状態の列に分ける | `items` `counts` | `columnsOf` |
| `BranchList` 枝の一覧 | `rows` `pickedId` `onPick` | （UI） |
| `Board` 列とカード | `rootId` `columnsOf` `onMove` `Inside` | （UI） |
| `TwoPanes` 左右に並べる | `Left` `Right` | （UI） |

### 足したパーツ

**`parts/saved-chunks.ts`**

```ts
import { state } from '../library/value'

type Needs<T> = {
  key: string
  first: T[]
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  /** 1つのチャンクに入れる件数。 */
  size?: number
}
/** `key` に入れる目次。slots の i 文字目（a か b）が、i 番目のチャンクの、いま正しいほうのキーを表す。 */
type Index = { rev: number; slots: string }

const EMPTY: Index = { rev: 0, slots: '' }
const other = (slot: string | undefined) => (slot === 'a' ? 'b' : 'a')
const same = (a: unknown[], b: unknown[] | undefined) =>
  a.length === b?.length && a.every((item, i) => Object.is(item, b[i]))

export const savedChunks = <T>({ key, first, storage, size = 256 }: Needs<T>) => {
  const keyOf = (i: number, slot: string) => `${key}.${i}.${slot}`
  const readChunk = (slot: string, i: number): T[] => {
    const text = storage.getItem(keyOf(i, slot))
    if (text === null) throw new Error(`保存データの「${keyOf(i, slot)}」がない`)
    return JSON.parse(text)
  }
  /** 目次を読む。配列がそのまま入っていれば、saved-value で保存したデータなので、チャンクはまだない。 */
  const readIndex = (text: string | null): { index: Index; whole?: T[] } => {
    const found: Index | T[] | null = text === null ? null : JSON.parse(text)
    return Array.isArray(found) ? { index: EMPTY, whole: found } : { index: found ?? EMPTY }
  }

  let written = storage.getItem(key)
  const { index: opened, whole } = readIndex(written)
  let index = opened
  let saved = [...index.slots].map(readChunk)
  const { value, set } = state<T[]>(whole ?? (written === null ? first : saved.flat()))
  const unsaved = state(false)

  /** 目次が指していないチャンクを消す。途中で止まった書き込みの残りも、ここで消える。 */
  const sweep = () => {
    const exists = (i: number) => ['a', 'b'].some((slot) => storage.getItem(keyOf(i, slot)) !== null)
    let end = index.slots.length
    while (exists(end)) end += 1
    for (let i = end - 1; i >= 0; i -= 1) {
      for (const slot of ['a', 'b']) if (slot !== index.slots[i]) storage.removeItem(keyOf(i, slot))
    }
  }

  value.subscribe((now) => {
    const found = storage.getItem(key)
    if (found !== written) {
      // 別のタブが保存していた。混ざらないように、全部のチャンクを書き直す
      written = found
      index = readIndex(found).index
      saved = []
    }
    const chunks = Array.from({ length: Math.ceil(now.length / size) }, (_, i) => now.slice(i * size, (i + 1) * size))
    const slots = chunks.map((chunk, i) => (same(chunk, saved[i]) ? index.slots[i]! : other(index.slots[i])))
    try {
      // 変わったチャンクを、使っていないほうのキーに書く。ここで止まっても、目次は前のチャンクを指している
      chunks.forEach((chunk, i) => {
        if (slots[i] !== index.slots[i]) storage.setItem(keyOf(i, slots[i]!), JSON.stringify(chunk))
      })
      const next = { rev: index.rev + 1, slots: slots.join('') }
      const text = JSON.stringify(next)
      // 目次の1回の書き込みで、全部のチャンクが同時に切り替わる
      storage.setItem(key, text)
      index = next
      written = text
      saved = chunks
      unsaved.set(false)
    } catch {
      unsaved.set(true)
    }
    sweep()
  })

  return { value, set, unsaved: unsaved.value }
}
```

- **目次が、最後に自分が書いたものと違えば、別のタブが保存しています。** 自分の `saved` は当てにならないので、全部のチャンクを書き直します。混ざることはなく、001 と同じく最後に保存したタブの state になります。`rev` を毎回増やすので、`slots` がたまたま同じでも見分けられます。
- **書けなかったときは、`saved` を更新しません。** 次の変更では、書けなかった分も含めて差を取り直します。
- **途中で止まって残ったチャンクは、開くときではなく、次に保存するときに消します。** 開くときに消すと、別のタブが保存している途中のチャンクを消すおそれがあるためです。

**`parts/WithNotice.tsx`**

```tsx
import type { ComponentType } from 'react'

export const WithNotice = ({ unsaved, Body }: { unsaved: boolean; Body: ComponentType }) => {
  return (
    <>
      {unsaved && (
        <p role="alert" style={{ margin: 0 }}>
          変更を保存できていません。このタブを閉じると、最後に保存できたところまで戻ります。
        </p>
      )}
      <Body />
    </>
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

001 の `assemble.ts` から、足した行が3行、書きかえた行が3行です。保存の差し替えだけなら、`savedValue<Task[]>` を `savedChunks<Task>` に変え、import と `storage` の型（`removeItem`）を直せば済みます。残りは `WithNotice` をつなぐためのものです。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { savedChunks } from './parts/saved-chunks'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'
import { WithNotice } from './parts/WithNotice'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

export const assemble = (first: Task[], storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedChunks<Task>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // UI。同じ Board を、外側と内側の2か所で使う
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move })
  const Outside = app.show('外側のボード', Board<Status>, { columnsOf, onMove: move, rootId: picked.value, Inside })
  const Panes = app.show('左右の配置', TwoPanes, { Left: Summary, Right: Outside })
  const Screen = app.show('画面', WithNotice, { unsaved: tasks.unsaved, Body: Panes })

  return { Screen, diagram: app.diagram }
}
```

`main.tsx` と `example.ts` は、001 と同じです。

**`main.tsx`**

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

検証したのは、保存のパーツを差し替えるだけで1件の変更の保存を軽くでき、途中で止まってもデータが混ざらないかです。結果は、**どちらもできました。ただし、全件をまとめて変える操作は速くならず、保存できる件数の上限は 001 の約半分になりました**。

`node scripts/try-approach.mjs approaches/023-chunked-storage /tmp/try` で、このファイルのコードを取り出し、型の確認・下の14のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。速さは、作った例（1,102・11,011・33,031件）を Chromium で測りました。測った環境と例の作り方が違うので、020 に載せた数字とは直接比べられません。

### 保存にかかる時間とチャンクの大きさ

保存のパーツだけを動かした中央値です。33,031件は2回測り、2回の値を並べました。単位はミリ秒です。

| 33,031件 | キーの数 | 1件の変更 | 全件の変更 | 先頭近くに1件追加 | 開く |
| --- | --- | --- | --- | --- | --- |
| 001（分けない） | 1 | 21.9 / 24.0 | 25.6 / 23.0 | 29.1 / 24.6 | 8.3 / 5.5 |
| 16件ずつ | 2,066 | 1.0 / 1.0 | 37.3 / 33.0 | 34.3 / 43.7 | 8.7 / 7.9 |
| 64件ずつ | 518 | 0.6 / 0.5 | 24.6 / 16.8 | 17.9 / 21.7 | 7.3 / 8.2 |
| **256件ずつ（この案）** | 131 | 0.7 / 0.5 | 18.3 / 22.0 | 21.6 / 24.3 | 7.4 / 9.6 |
| 1,024件ずつ | 34 | 1.0 / 0.9 | 13.3 / 12.7 | 17.3 / 14.2 | 6.4 / 7.2 |
| 4,096件ずつ | 10 | 2.5 / 2.3 | 16.9 / 16.4 | 17.6 / 16.3 | 6.1 / 6.0 |

- **1件の変更は、33,031件で約22ミリ秒から約0.6ミリ秒になった。** 11,011件では5.6から0.4、1,102件では0.4から0.2ミリ秒で、1,000件ほどなら差は感じられない。
- **64〜1,024件なら、大きさはほとんど効かない。** 小さすぎるとキーの数が、大きすぎると1つのチャンクの文字数が効いた。
- **追加と削除では速くならない。** 途中に1件入ると、後ろのチャンクが全部ずれて書き直しになる。

### アプリ全体の時間

ボードにカードが56枚出ている状態で、内側のカードを動かしました。「止まる」は、メインスレッドが続けて止まったいちばん長い時間、「画面まで」は、件数が変わって次の描画が終わるまでです。12回の中央値を、案の順番を逆にして2回測りました。単位はミリ秒です。

| | 1,102件 止まる | 1,102件 画面まで | 11,011件 止まる | 11,011件 画面まで | 33,031件 止まる | 33,031件 画面まで |
| --- | --- | --- | --- | --- | --- | --- |
| 001 | 5.5 / 5.5 | 9.4 / 9.6 | 30.1 / 27.5 | 38.2 / 33.4 | 69.3 / 68.7 | 81.4 / 80.7 |
| 020（Worker） | 4.2 / 4.3 | 12.9 / 12.9 | 9.9 / 11.4 | 38.7 / 41.5 | 29.5 / 33.9 | 91.8 / 99.3 |
| **023 この案** | 5.7 / 4.7 | 10.7 / 9.1 | 23.0 / 21.0 | 25.3 / 25.5 | 53.5 / 55.9 | 55.3 / 57.5 |
| 020 ＋ この案の保存 | 4.7 / 4.6 | 14.2 / 20.8 | 6.5 / 7.1 | 25.8 / 31.1 | 14.7 / 14.1 | 56.8 / 55.1 |

- **33,031件で、画面に出るまでが約3割短くなった。** 残りの約55ミリ秒は、派生状態の計算と再レンダリング。
- **020 と組み合わせると、止まる時間が約14ミリ秒になり、60fps の1フレーム（約17ミリ秒）に収まった。** 020 の `assemble.ts` で、同じ差し替えをしただけ。画面に出るまでの時間は、この案だけの場合と変わらない。
- **1,102件では、効果がない。**

### 途中で止まったとき

- **書き込みのどこで止めても、前か後の state と完全に一致した。** 変更・追加・削除を1,000回行い、書き込みと削除の1回ごとに止めた9,396通りを開き直した。止まった所から続けて動かしても正しく保存され、余分なキーも残らなかった。
- **Chromium で、保存中にタブのプロセスを強制終了しても、混ざらなかった。** 11,011件を書き続けている途中で終了させ、25回とも1つの時点の state だけが読めた。
- **同じキーへ上書きすると、混ざる。** 目次を使わない形では、同じ強制終了で25回のうち4回、2つの時点のタスクが混ざった。追加と削除を含む1,000回の操作では、途中で止まる1,609通りがすべて混ざり、うち168通りで、親のいないタスクか、ID が重なったタスクが出た。

### 容量が足りないとき

| Chromium 1オリジンあたり | 001 | この案 |
| --- | --- | --- |
| 全件の状態を一度に変えて保存できた件数 | 約67,000件 | 約34,000件 |

- **上限は約524万文字だった。** 全件を変えると、切り替えるまで古いチャンクと新しいチャンクの両方を置くので、半分しか使えない。1件ずつの変更なら、空きは1チャンク分で足りる。
- **足りないときは画面に出て、保存できていたデータは残った。** 空きを作って次の操作をすると、保存できていなかった分も一緒に保存された。001 では、`setItem` の例外のために再レンダリングもされなかった。

### 保存をアイドル時まで遅らせる形との比較

`requestIdleCallback` で保存をまとめ、`pagehide` と `visibilitychange` でも保存する形を、001 とこの案の両方に入れました。33,031件で4〜11回続けて動かし、直後にタブを閉じるか、タブのプロセスを強制終了して、失った操作を数えました。それぞれ、続けて押す間隔が0ミリ秒と30ミリ秒で8回ずつです。

| | 止まる（ミリ秒） | タブを閉じる | 強制終了 |
| --- | --- | --- | --- |
| 001 | 69.7 / 74.8 | （測っていない） | （測っていない） |
| 001 ＋ アイドル時（閉じるときは保存しない） | （測っていない） | 1〜11回分を失う | 1〜11回分を失う |
| 001 ＋ アイドル時 ＋ 閉じるときに保存 | 40.6 / 41.2 | 失わない | 1〜11回分を失う |
| **この案（すぐ保存）** | 43.1 / 43.1 | 失わない | 失わない |
| この案 ＋ アイドル時 ＋ 閉じるときに保存 | 41.3 / 42.9 | 失わない | 1〜11回分を失う |

- **遅らせても、この案より速くならない。** 保存が約0.6ミリ秒なので、遅らせて減る時間がほとんどない。
- **操作が続くと、アイドル時がなかなか来ない。** 間隔が0ミリ秒のときは、強制終了で、動かした分を全部失った。

「止まる」は上の表とは別に測ったので、同じ案でも値が違います。比べるのは、表の中だけにしてください。

### そのほか

- **パーツを直さずに差し替えられた。** 001 の8個のパーツと共通ライブラリの2ファイルは、1文字も変えていない。
- **001 で保存したデータを、そのまま開ける。** 開いただけでは書きかえず、最初の操作でチャンクに分かれる。
- **テストが、間違いを見つける。** 別のタブの確認・`unsaved` の更新・古いチャンクの削除を1つずつ外すと、どれもテストが失敗した。
- **2つのタブで交互に動かしても混ざらない。** Chromium でも、最後に動かしたタブの state になった。
- **リロードしても続けられる。** 選んだ枝と、動かした結果が残った。

作りながら分かったこと：

- **チャンクが欠けていても、`JSON.parse(null)` は例外にならない。** そのままでは、`null` が1件混ざった配列で開いてしまう。欠けていたら例外にした。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { savedChunks } from './parts/saved-chunks'
import { savedValue } from './parts/saved-value'
import { WithNotice } from './parts/WithNotice'

afterEach(cleanup)

/** 書き込みを順番に記録する localStorage。容量（キーと値の文字数の合計）を超えると、本物と同じく例外を投げる。 */
const memory = (kept = new Map<string, string>()) => {
  const room = { limit: Infinity }
  const log: ((to: Map<string, string>) => void)[] = []
  const change = (write: (to: Map<string, string>) => void) => {
    log.push(write)
    write(kept)
  }
  return {
    kept,
    room,
    log,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => {
      const used = [...kept].reduce((sum, [key, text]) => sum + (key === k ? 0 : key.length + text.length), 0)
      if (used + k.length + v.length > room.limit) throw new DOMException('容量不足', 'QuotaExceededError')
      change((to) => to.set(k, v))
    },
    removeItem: (k: string) => change((to) => to.delete(k)),
  }
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(10)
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

const open = (storage: ReturnType<typeof memory>, first: Task[] = [], size = 4) =>
  savedChunks<Task>({ key: 'tasks', first, storage, size })
const many = (n: number): Task[] =>
  Array.from({ length: n }, (_, i) => ({ id: `t${i}`, parentId: i ? `t${(i - 1) >> 1}` : null, title: `作業${i}`, status: 'todo' }))

/** 種を決めた乱数。失敗したときに、同じ順番でもう一度動かせる。 */
const random = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2 ** 32
}
/** 1件の変更・まとめての変更・途中への追加・削除・全部の削除のどれか。 */
const edit = (all: Task[], next: () => number, id: string): Task[] => {
  const at = Math.floor(next() * all.length)
  const dice = next()
  if (dice < 0.4) return all.map((t, i) => (i === at ? { ...t, title: id } : t))
  if (dice < 0.55) return all.map((t, i) => (i >= at ? { ...t, status: 'done' } : t))
  if (dice < 0.8) return all.toSpliced(at, 0, ...many(5).map((t) => ({ ...t, id: `${id}-${t.id}` })))
  if (dice < 0.97) return all.toSpliced(at, 7)
  return []
}

test('書き込みをどこで止めても、開き直すと、操作の前か後の state と完全に一致する', () => {
  let stops = 0
  for (let seed = 0; seed < 40; seed += 1) {
    const next = random(seed)
    const storage = memory()
    const { value, set } = open(storage, many(20))
    for (let step = 0; step < 25; step += 1) {
      const before = value.getState()
      const kept = new Map(storage.kept)
      storage.log.length = 0
      const after = edit(before, next, `s${step}`)
      set(after)
      const cut = Math.floor(next() * (storage.log.length + 1))
      for (let count = 0; count <= storage.log.length; count += 1) {
        const stopped = new Map(kept)
        storage.log.slice(0, count).forEach((write) => write(stopped))
        const opened = open(memory(stopped), many(20))
        const shown = JSON.stringify(opened.value.getState())
        expect([JSON.stringify(before), JSON.stringify(after)]).toContain(shown)
        if (count === storage.log.length) expect(shown).toBe(JSON.stringify(after))
        // 止まった所から続けて動かしても、次に開いたときに同じになる
        if (count === cut) {
          const again = edit(opened.value.getState(), next, `r${step}`)
          opened.set(again)
          const last = memory(stopped)
          expect(open(last, many(20)).value.getState()).toEqual(again)
          expect(last.kept.size).toBe(1 + Math.ceil(again.length / 4))
        }
        stops += 1
      }
    }
  }
  expect(stops).toBeGreaterThan(5000)
})

test('1件の変更で書くのは、1つのチャンクと目次だけ', () => {
  const storage = memory()
  const { value, set } = open(storage, many(20))
  set([...value.getState()])
  const before = new Map(storage.kept)
  set(value.getState().map((t) => (t.id === 't9' ? { ...t, status: 'done' } : t)))
  expect([...storage.kept].filter(([k, v]) => before.get(k) !== v).map(([k]) => k)).toEqual(['tasks', 'tasks.2.b'])
  expect(storage.kept.size).toBe(before.size)
})

test('容量が足りないと知らせ、保存できていたデータは残り、空きができれば次の操作で全部を保存する', () => {
  const storage = memory()
  const { value, set, unsaved } = open(storage, many(20))
  set(value.getState().with(0, { ...value.getState()[0]!, title: 'はじめ' }))
  const kept = new Map(storage.kept)
  storage.room.limit = [...kept].reduce((sum, [k, v]) => sum + k.length + v.length, 0) + 400
  set(value.getState().map((t) => ({ ...t, status: 'done' })))
  expect(unsaved.getState()).toBe(true)
  expect(value.getState().every((t) => t.status === 'done')).toBe(true)
  expect(storage.kept).toEqual(kept)
  storage.room.limit = Infinity
  set(value.getState().with(3, { ...value.getState()[3]!, title: '次の操作' }))
  expect(unsaved.getState()).toBe(false)
  expect(open(storage).value.getState()).toEqual(value.getState())
})

test('容量が足りないことは画面に出て、操作は続けられる', () => {
  const storage = memory()
  const { Screen } = assemble(example, storage)
  render(<Screen />)
  storage.room.limit = 10
  press('古いデータの移行を終わったへ')
  expect(screen.getByRole('alert').textContent).toContain('保存できていません')
  expect(columnOf('古いデータの移行')).toBe('終わった')
  storage.room.limit = Infinity
  press('利用者への案内を終わったへ')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('2つのタブで交互に動かしても混ざらず、最後に保存したタブの state になる', () => {
  for (let seed = 0; seed < 40; seed += 1) {
    const next = random(seed)
    const storage = memory()
    const tabs = [open(storage, many(20)), open(storage, many(20))]
    for (let step = 0; step < 30; step += 1) {
      const { value, set } = tabs[next() < 0.5 ? 0 : 1]!
      set(edit(value.getState(), next, `s${step}`))
      expect(open(storage).value.getState()).toEqual(value.getState())
    }
  }
})

test('saved-value で保存したデータを開け、最初の保存でチャンクに分かれる', () => {
  const storage = memory()
  const old = savedValue<Task[]>({ key: 'tasks', first: many(20), storage })
  old.set(many(10))
  const { value, set } = open(storage, many(20))
  expect(value.getState()).toEqual(many(10))
  expect(storage.kept.size).toBe(1)
  set(value.getState().with(0, { ...value.getState()[0]!, title: '変更' }))
  expect(storage.kept.size).toBe(4)
  expect(open(storage).value.getState()).toEqual(value.getState())
})

test('チャンクの大きさを変えても、前のデータを開ける', () => {
  const storage = memory()
  open(storage, many(20), 4).set(many(21))
  const { value, set } = open(storage, [], 8)
  expect(value.getState()).toEqual(many(21))
  set(value.getState().slice(1))
  expect(storage.kept.size).toBe(4)
  expect(open(storage).value.getState()).toEqual(many(21).slice(1))
})

test('チャンクが欠けていたら、減ったまま開かずに例外にする', () => {
  const storage = memory()
  open(storage, []).set(many(20))
  storage.removeItem('tasks.2.a')
  expect(() => open(storage)).toThrow('tasks.2.a')
})

test('つなぎ間違いは、型エラーになる', () => {
  const app = createApp()
  // @ts-expect-error チャンクに分けられるのは配列だけ
  void (() => app.use('保存', savedChunks<Task>, { key: 'k', first: 'a', storage: memory() }))
  const { removeItem: _, ...noRemove } = memory()
  // @ts-expect-error 消すメソッドがない storage は渡せない
  void (() => app.use('保存', savedChunks<Task>, { key: 'k', first: [], storage: noRemove }))
  // @ts-expect-error 文字列は、保存できていないかの Props に渡せない
  void (() => app.show('画面', WithNotice, { unsaved: 'はい' }))
})

test('依存関係の図に、保存できていないことの表示が出る', () => {
  const text = assemble(example, memory()).diagram()
  expect(text).toContain('-->|unsaved|')
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [003 signals](../003-shared-table/README.md) | [015 スナップショット](../015-snapshots/README.md) | 023 この案 |
| --- | --- | --- | --- | --- |
| 保存するもの | state の全体 | フィールドの値を1つずつ | スナップショットと、その後のイベント | 変わったチャンクと目次 |
| 1回の操作で書く量 | 全件 | 変わったフィールドの数だけ | イベント1件 | 変わったタスクを含むチャンク |
| まとめて動かす途中で止まったとき | 前の state が残る | 確かめていない | イベント1件なので、途中がない | 前の state が残る |
| 001 のパーツ | — | 書き直す | 操作と保存のパーツを書き直す | そのまま使える |

目次を最後に書いて切り替えるのは、データベースの shadow paging と同じ考え方です。IndexedDB にはトランザクションがあるので、目次を自分で作る必要はありません。ただし読み書きが非同期になり、読み込み中の表示が要ります。この案は、技術スタックの `localStorage` のまま、同期で済ませる形です。

**使うとよい場合**：1万件を超え、1件ずつ動かす操作が多く、001 のパーツをそのまま使いたいとき。1,000件ほどなら、`saved-value` のままで足ります。

## 弱い点とオーナーの指摘

弱い点：

- **保存できる件数の上限が、約半分になる。** 例のタスク（1件が約77文字）では、約34,000件を超えると、最上位のタスクを動かしたときに保存できないことがある。知らせるだけで、自動では直らない。空きを作るか、元に戻すまで、その後の操作も保存されない。
- **追加・削除・並べ替えには効かない。** 位置で区切っているので、後ろのチャンクが全部書き直しになる。末尾への追加なら1チャンクで済む。
- **2つのタブが、まったく同時に保存すると壊れるおそれがある。** 目次を読んでから書き終わるまで（1件なら1ミリ秒ほど）に、別のプロセスのタブが書くと、目次が指すチャンクを消されうる。起こしてはいないが、防ぐ仕組みもない。防ぐには、018 のように1つのタブだけが保存する。
- **1つのチャンクが欠けると、全体が開けない。** 例外で止まり、残りのチャンクも読まない。017 のように、読める分だけで続ける処理は入れていない。
- **チャンクに分けた後は、001 のアプリで開けない。** 例外（`map is not a function`）で止まる。データは上書きされずに残る。
- **変えないタスクも新しいオブジェクトにするパーツをつなぐと、毎回全件を書く。** 動作は正しいので、遅いことにしか現れず、型エラーにもならない。
- **計算と再レンダリングは減らない。** 33,031件では約55ミリ秒が残る。
- **選んだ枝の保存は `saved-value` のまま。** 容量がまったく残っていないと、枝を選んでも画面が変わらない見込み。
- **電源が切れたときは確かめていない。** 強制終了したのはタブのプロセスだけで、ブラウザーや OS が止まった場合は試していない。Safari と Firefox でも動かしていない。

オーナーの指摘：まだありません。
