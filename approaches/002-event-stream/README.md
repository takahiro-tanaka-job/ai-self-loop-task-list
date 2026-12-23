# 002 イベントでつなぐ

## 狙い

パーツどうしを、型付きのイベントの Pub/Sub だけで連携させるイベント駆動のアーキテクチャです。

- **構成**：非UI のパーツはイベントハンドラー、UI のパーツは reducer とコンポーネントの組。共通ライブラリのイベントバスが、その間でイベントを配信する
- **状態の持ち方**：アプリ全体の store はない。各パーツが、購読したイベントから自分に必要な state を作って持つ
- **データフロー**：UI がイベントを発行 → アクションのパーツが受け取り、更新後のタスクをイベントで発行 → 派生状態のパーツが計算結果をイベントで発行 → UI の reducer が state を更新
- **依存の向き**：パーツどうしは import せず、互いの存在も知らない。各パーツは、イベントの名前と payload の型だけに依存する。`assemble.tsx` は、パーツを登録するだけ
- **トレードオフ**：購読するだけのパーツは、登録の1行で追加・削除できる。一方、ミドルウェアがないので、確認ダイアログのような処理を途中に入れるには既存のパーツも直す。処理の流れもコードから追いにくい

## 全体の形

```mermaid
flowchart LR
  subgraph P["パーツ群（parts/）"]
    direction TB
    B["ボード"]
    M["枝を動かす"]
    C["下の件数"]
    L["動かした記録<br/>（後から足した）"]
  end
  subgraph S["イベント（events.ts に名前と型）"]
    direction TB
    E1(["動かすよう頼まれた"])
    E2(["タスクが変わった"])
  end
  B -->|発行| E1
  E1 -->|購読| M
  M -->|発行| E2
  E2 -->|購読| C
  E1 -.->|購読| L
  E2 -.->|購読| L
```

決まりは3つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/part` と React だけ。
2. パーツは、購読するイベントと発行するイベントだけを決める。発行元も購読先も知らない。
3. アプリは、イベントの型の一覧（`events.ts`）を決めて、パーツを登録するだけ。

| 登場するもの | 形 | 知っているもの |
| --- | --- | --- |
| 非UI のパーツ | イベントごとのハンドラー。必要な state はクロージャーに持つ | 自分が購読・発行するイベントの名前と、使うプロパティだけ |
| UI のパーツ | イベントから state を作る関数（reducer）と、それを表示するコンポーネント | 同上 |
| イベントの一覧 | `events.ts` の型1つ | タスクの型 |
| 組み立て | パーツを登録したオブジェクト | 全部のパーツ |

パーツは `events.ts` も import しません。イベントの名前と使うプロパティを自分のファイルに書き、`events.ts` と合っているかは、登録したときに型が確かめます。

## 共通ライブラリ

2ファイル、合わせて126行です。

**`library/part.ts`** パーツの型と、UI のパーツの作り方

```ts
import { createElement, type ComponentType } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'

/** イベントを発行する関数。誰が購読しているかは、発行する側には分からない。 */
export type Emit<Emits> = <K extends keyof Emits>(event: K, payload: Emits[K]) => void
type On<Listens> = { [K in keyof Listens]: (payload: Listens[K]) => void }

/** パーツ。購読するイベントと発行するイベントの、名前と payload の型だけを決める。 */
export type Part<Listens, Emits> = {
  emits: Record<keyof Emits, true>
  join: (emit: Emit<Emits>) => { on: On<Listens>; Show?: ComponentType }
  place?: string
}

type View<Now, Listens, Emits> = {
  emits: Record<keyof Emits, true>
  first: Now
  /** いまの state とイベントから、次の state を作る（reducer）。 */
  on: { [K in keyof Listens]: (now: Now, payload: Listens[K]) => Now }
  Look: ComponentType<{ now: Now; emit: Emit<Emits> }>
}

/** UI のパーツを作る。イベントから作った state を自分で持ち、変わったら再レンダリングする。 */
export const view = <Now, Listens, Emits>({ emits, first, on, Look }: View<Now, Listens, Emits>): Part<Listens, Emits> => {
  const join = (emit: Emit<Emits>) => {
    const store = createStore<Now>(() => first)
    const handle = (event: keyof Listens) => (payload: Listens[keyof Listens]) =>
      store.setState(on[event](store.getState(), payload), true)
    const names = Object.keys(on) as (keyof Listens)[]
    const Show = () => {
      const now = useStore(store)
      return createElement(Look, { now, emit })
    }
    return { on: Object.fromEntries(names.map((name) => [name, handle(name)])) as unknown as On<Listens>, Show }
  }
  return { emits, join }
}

/** UI のパーツを、画面のどの場所に出すかを決める。 */
export const at = <Listens, Emits>(place: string, part: Part<Listens, Emits>): Part<Listens, Emits> => {
  return { ...part, place }
}
```

**`library/app.ts`** イベントを配信し、間違いを型エラーにし、図を出す

```ts
import { createElement } from 'react'
import type { Part, Emit } from './part'

type AnyPart = Part<any, any>
type Emitted<Parts> = { [N in keyof Parts]: Parts[N] extends Part<infer _, infer Emits> ? keyof Emits : never }[keyof Parts]

/** パーツの間違いを、読めるエラーメッセージにする。間違いがなければ never。 */
type Wrong<Events, Listens, Emits, AllEmitted> =
  | Unknown<Exclude<keyof Listens | keyof Emits, keyof Events>>
  | { [K in keyof Emits & keyof Events]: [Emits[K]] extends [Events[K]] ? never : `発行する payload の型が違う：${K & string}` }[keyof Emits & keyof Events]
  | { [K in keyof Listens & keyof Events]: [Events[K]] extends [Listens[K]] ? never : `購読する payload の型が違う：${K & string}` }[keyof Listens & keyof Events]
  | NoEmitter<Exclude<keyof Listens, AllEmitted>>
type Unknown<K> = K extends string ? `定義にないイベント：${K}` : never
type NoEmitter<K> = K extends string ? `発行するパーツがない：${K}` : never

type Checked<Events, Parts> = {
  [N in keyof Parts]: Parts[N] extends Part<infer Listens, infer Emits>
    ? [Wrong<Events, Listens, Emits, Emitted<Parts>>] extends [never]
      ? Parts[N]
      : Wrong<Events, Listens, Emits, Emitted<Parts>>
    : never
}

/** 1回の操作で配信するイベントの上限。超えたら、循環しているとみなす。 */
const LIMIT = 1000

/** イベント一覧の型を決めてから、パーツを登録する。登録した順に、イベントを配信する。 */
export const createApp = <Events>() => {
  return <Parts extends Record<string, AnyPart>>(parts: Parts & Checked<Events, Parts>) => {
    const list = Object.entries<AnyPart>(parts)
    let queue: [event: string, payload: unknown][] = []
    let made: typeof queue = []
    let busy = true

    /** 1つのイベントを全部のパーツに配信してから、その中で発行されたイベントを、残りより先に配信する。 */
    const flush = () => {
      busy = true
      try {
        for (let count = 1; ; count++) {
          queue = [...made, ...queue]
          made = []
          const next = queue.shift()
          if (!next) return
          if (count > LIMIT) throw new Error(`イベントが止まらない：${next[0]}`)
          for (const { on } of joined) on[next[0]]?.(next[1])
        }
      } finally {
        queue = []
        made = []
        busy = false
      }
    }
    const emit = (event: string, payload: unknown) => {
      made.push([event, payload])
      if (!busy) flush()
    }

    // 全部のパーツを登録し終わるまで、発行されたイベントをキューにためる
    const joined = list.map(([name, part]) => ({ name, place: part.place, ...part.join(emit as Emit<any>) }))
    flush()

    return {
      /** その場所に出すと決めた UI のパーツを、登録した順に出す。 */
      Place: ({ name }: { name: string }) => {
        return joined.map((p) => p.place === name && p.Show && createElement(p.Show, { key: p.name }))
      },
      /** どのパーツが何を発行し、購読するかを、Mermaid の図にする。 */
      diagram: (): string => {
        const events = [...new Set(list.flatMap(([, part], i) => [...Object.keys(part.emits), ...Object.keys(joined[i]!.on)]))]
        const lines = list.flatMap(([, part], i) => [
          ...Object.keys(part.emits).map((e) => `  p${i + 1} --> e${events.indexOf(e) + 1}`),
          ...Object.keys(joined[i]!.on).map((e) => `  e${events.indexOf(e) + 1} --> p${i + 1}`),
        ])
        return [
          'flowchart LR',
          ...list.map(([name], i) => `  p${i + 1}["${name}"]`),
          ...events.map((e, i) => `  e${i + 1}(["${e}"])`),
          ...lines,
        ].join('\n')
      },
    }
  }
}
```

動きの決まりは3つです。

- **1つのイベントを全部のパーツに配信し終わってから、次へ進む。** 登録した順に配信します。
- **ハンドラーの中で発行されたイベントは、待っている残りより先に配信する。** 続けて2つ「動かすよう頼まれた」とき、1つ目で変わったタスクが行き渡ってから、2つ目を配信します。
- **全部のパーツを登録し終わるまで、イベントをためておく。** 保存のパーツが最初に発行する「タスクが変わった」を、後ろに登録したパーツも受け取れます。

## パーツ群

8種類です。はじめの7種類で 001 と同じ画面を作り、最後の `MoveLog` を後から足しました。

| パーツ | 購読するイベント | 発行するイベント |
| --- | --- | --- |
| `saved-value` 状態の永続化 | 渡した名前のイベント | 同じイベント（開いたときに1回） |
| `move-branch` 枝を動かす | タスクが変わった・動かすよう頼まれた | タスクが変わった |
| `count-below` 下の件数を数える | タスクが変わった | 件数が出た |
| `branch-rows` 枝を行に並べる | 件数が出た | 枝の行が出た |
| `status-columns` 状態の列に分ける | 件数が出た・枝が選ばれた | ボードが出た |
| `BranchList` 枝の一覧 | 枝の行が出た・枝が選ばれた | 枝が選ばれた |
| `Board` 列とカード | ボードが出た | 動かすよう頼まれた |
| `MoveLog` 動かした記録（後から足した） | タスクが変わった・動かすよう頼まれた | なし |

### 非UI のパーツ

**`parts/saved-value.ts`**

```ts
import type { Part } from '../library/part'

type Needs<T> = { key: string; first: T; storage: Pick<Storage, 'getItem' | 'setItem'> }

/** イベントの最後の payload を保存しておき、次に開いたときに、同じイベントとして発行する。 */
export const savedValue = <K extends string, T>(event: K, { key, first, storage }: Needs<T>): Part<Record<K, T>, Record<K, T>> => {
  return {
    emits: { [event]: true } as Record<K, true>,
    join: (emit) => {
      const text = storage.getItem(key)
      emit(event, text === null ? first : JSON.parse(text))
      const save = (now: T) => storage.setItem(key, JSON.stringify(now))
      return { on: { [event]: save } as Record<K, typeof save> }
    },
  }
}
```

**`parts/move-branch.ts`**

```ts
import type { Part } from '../library/part'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }
type Listens<T> = { タスクが変わった: T[]; 動かすよう頼まれた: { id: string; to: Status } }

export const moveBranch = <T extends Item>(): Part<Listens<T>, { タスクが変わった: T[] }> => {
  return {
    emits: { タスクが変わった: true },
    join: (emit) => {
      let all: T[] = []
      const move = ({ id, to }: { id: string; to: Status }) => {
        const parents = new Set(all.map((t) => t.parentId))
        const branch = new Set([id])
        // 親は子より前に並んでいる
        for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
        const leaves = all.filter((t) => branch.has(t.id) && !parents.has(t.id))
        // 上位を「進行中」にしても、済んだ作業は戻さない
        const keepDone = to === 'doing' && leaves.some((t) => t.status !== 'done')
        const moving = new Set(leaves.filter((t) => !(keepDone && t.status === 'done')).map((t) => t.id))
        emit('タスクが変わった', all.map((t) => (moving.has(t.id) ? { ...t, status: to } : t)))
      }
      return { on: { タスクが変わった: (now) => void (all = now), 動かすよう頼まれた: move } }
    },
  }
}
```

**`parts/count-below.ts`**

```ts
import type { Part } from '../library/part'

type Item = { id: string; parentId: string | null; status: 'todo' | 'doing' | 'done' }
type Count = { todo: number; doing: number; done: number }

/** 件数だけでなく、数えたタスクも payload に入れる。購読する側で、新しいタスクと古い件数が混ざらないように。 */
export const countBelow = <T extends Item>(): Part<{ タスクが変わった: T[] }, { 件数が出た: (T & Count)[] }> => {
  return {
    emits: { 件数が出た: true },
    join: (emit) => {
      const count = (all: T[]) => {
        const parents = new Set(all.map((t) => t.parentId))
        const byId = new Map<string, Count>(all.map((t) => [t.id, { todo: 0, doing: 0, done: 0 }]))
        // 親は子より前に並んでいるので、後ろから足し上げる
        for (const t of all.toReversed()) {
          const own = byId.get(t.id)!
          if (!parents.has(t.id)) own[t.status] = 1
          const above = t.parentId === null ? undefined : byId.get(t.parentId)
          if (above) for (const s of ['todo', 'doing', 'done'] as const) above[s] += own[s]
        }
        emit('件数が出た', all.map((t) => ({ ...t, ...byId.get(t.id)! })))
      }
      return { on: { タスクが変わった: count } }
    },
  }
}
```

**`parts/branch-rows.ts`**

```ts
import type { Part } from '../library/part'

type Item = { id: string; parentId: string | null; title: string; todo: number; doing: number; done: number }
type Row = { id: string; title: string; depth: number; done: number; total: number }

export const branchRows = (): Part<{ 件数が出た: Item[] }, { 枝の行が出た: Row[] }> => {
  return {
    emits: { 枝の行が出た: true },
    join: (emit) => {
      const lay = (all: Item[]) => {
        const parents = new Set(all.map((t) => t.parentId))
        const depth = new Map<string | null, number>([[null, -1]])
        for (const t of all) depth.set(t.id, (depth.get(t.parentId) ?? -1) + 1)
        const rows = all
          .filter((t) => parents.has(t.id))
          .map((t) => ({ id: t.id, title: t.title, depth: depth.get(t.id)!, done: t.done, total: t.todo + t.doing + t.done }))
        emit('枝の行が出た', rows)
      }
      return { on: { 件数が出た: lay } }
    },
  }
}
```

**`parts/status-columns.ts`**

```ts
import type { Part } from '../library/part'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; title: string; todo: number; doing: number; done: number }
type Card = { id: string; title: string; note: string; inside: Column[] }
type Column = { id: Status; label: string; cards: Card[] }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

/** 選ばれた枝の下を、levels 段まで列に分ける。 */
export const statusColumns = (levels: number): Part<{ 件数が出た: Item[]; 枝が選ばれた: string }, { ボードが出た: Column[] }> => {
  return {
    emits: { ボードが出た: true },
    join: (emit) => {
      let children = new Map<string | null, Item[]>()
      let picked: string | undefined

      const columnsOf = (rootId: string, left: number): Column[] => {
        const cards = (children.get(rootId) ?? []).map((t) => {
          const total = t.todo + t.doing + t.done
          const status = t.done === total ? 'done' : t.todo === total ? 'todo' : 'doing'
          const upper = children.has(t.id)
          const inside = upper && left > 1 ? columnsOf(t.id, left - 1) : []
          return { id: t.id, title: t.title, note: upper ? `${t.done} / ${total}` : '', inside, status }
        })
        return (['todo', 'doing', 'done'] as const).map((id) => ({
          id,
          label: LABELS[id],
          cards: cards.filter((card) => card.status === id),
        }))
      }
      const lay = () => {
        if (picked !== undefined) emit('ボードが出た', columnsOf(picked, levels))
      }
      return {
        on: {
          件数が出た: (all) => {
            children = Map.groupBy(all, (t) => t.parentId)
            lay()
          },
          枝が選ばれた: (id) => {
            picked = id
            lay()
          },
        },
      }
    },
  }
}
```

### UI のパーツ

**`parts/BranchList.tsx`**

```tsx
import { view, type Emit } from '../library/part'

type Row = { id: string; title: string; depth: number; done: number; total: number }
type Now = { rows: Row[]; pickedId: string }
type Listens = { 枝の行が出た: Row[]; 枝が選ばれた: string }
type Emits = { 枝が選ばれた: string }

const BranchList = ({ now, emit }: { now: Now; emit: Emit<Emits> }) => {
  return (
    <nav aria-label="上位のタスク">
      {now.rows.map((row) => (
        <button
          key={row.id}
          aria-pressed={row.id === now.pickedId}
          onClick={() => emit('枝が選ばれた', row.id)}
          style={{ display: 'block', width: '100%', textAlign: 'left', paddingLeft: 8 + row.depth * 16 }}
        >
          {row.title} {row.done} / {row.total}
        </button>
      ))}
    </nav>
  )
}

export const branchList = view<Now, Listens, Emits>({
  emits: { 枝が選ばれた: true },
  first: { rows: [], pickedId: '' },
  on: {
    枝の行が出た: (now, rows) => ({ ...now, rows }),
    枝が選ばれた: (now, pickedId) => ({ ...now, pickedId }),
  },
  Look: BranchList,
})
```

**`parts/Board.tsx`**

```tsx
import { view, type Emit } from '../library/part'

type Status = 'todo' | 'doing' | 'done'
type Card = { id: string; title: string; note: string; inside: Column[] }
type Column = { id: Status; label: string; cards: Card[] }
type Emits = { 動かすよう頼まれた: { id: string; to: Status } }

export const Board = ({ now: columns, emit }: { now: Column[]; emit: Emit<Emits> }) => {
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
                    <button
                      key={to.id}
                      aria-label={`${card.title}を${to.label}へ`}
                      onClick={() => emit('動かすよう頼まれた', { id: card.id, to: to.id })}
                    >
                      {to.label}へ
                    </button>
                  ))}
              </div>
              {card.inside.length > 0 && <Board now={card.inside} emit={emit} />}
            </article>
          ))}
        </section>
      ))}
    </div>
  )
}

export const board = view<Column[], { ボードが出た: Column[] }, Emits>({
  emits: { 動かすよう頼まれた: true },
  first: [],
  on: { ボードが出た: (_, columns) => columns },
  Look: Board,
})
```

**`parts/MoveLog.tsx`** 後から足したパーツ

```tsx
import { view } from '../library/part'

type Status = 'todo' | 'doing' | 'done'
type Now = { titles: Map<string, string>; lines: string[] }
type Listens = { タスクが変わった: { id: string; title: string }[]; 動かすよう頼まれた: { id: string; to: Status } }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

const MoveLog = ({ now }: { now: Now }) => {
  return (
    <ol aria-label="動かした記録">
      {now.lines.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ol>
  )
}

export const moveLog = view<Now, Listens, {}>({
  emits: {},
  first: { titles: new Map(), lines: [] },
  on: {
    タスクが変わった: (now, all) => ({ ...now, titles: new Map(all.map((t) => [t.id, t.title])) }),
    動かすよう頼まれた: (now, { id, to }) => ({ ...now, lines: [...now.lines, `${now.titles.get(id)}を${LABELS[to]}へ`] }),
  },
  Look: MoveLog,
})
```

## 組み立て

まず、このアプリのイベントを決めます。

**`events.ts`**

```ts
export type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status }
type Counted = Task & { todo: number; doing: number; done: number }
type Row = { id: string; title: string; depth: number; done: number; total: number }
type Card = { id: string; title: string; note: string; inside: Column[] }
type Column = { id: Status; label: string; cards: Card[] }

/** このアプリのイベントの全部。名前と payload の型。 */
export type Events = {
  タスクが変わった: Task[]
  枝が選ばれた: string
  動かすよう頼まれた: { id: string; to: Status }
  件数が出た: Counted[]
  枝の行が出た: Row[]
  ボードが出た: Column[]
}
```

次に、パーツを登録します。`at` は、UI のパーツを画面のどこに出すかです。

**`assemble.tsx`**

```tsx
import type { Events, Task } from './events'
import { createApp } from './library/app'
import { at } from './library/part'
import { board } from './parts/Board'
import { branchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { moveLog } from './parts/MoveLog'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'

export const assemble = (first: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>) => {
  const { Place, diagram } = createApp<Events>()({
    タスクの保存: savedValue('タスクが変わった', { key: 'tasks', first, storage }),
    選んだ枝の保存: savedValue('枝が選ばれた', { key: 'picked', first: first[0]!.id, storage }),
    枝を動かす: moveBranch<Task>(),
    下の件数: countBelow<Task>(),
    枝の行: branchRows(),
    状態の列: statusColumns(2),
    サマリー: at('左', branchList),
    ボード: at('右', board),
    動かした記録: at('右', moveLog),
  })

  const Screen = () => {
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <div><Place name="左" /></div>
        <div><Place name="右" /></div>
      </div>
    )
  }
  return { Screen, diagram }
}
```

「動かした記録」を足したときに直したのは、`import` の1行と、登録する1行だけです。

`diagram()` が、この登録から出した図です（手では書いていません）。丸い箱がイベントです。

```mermaid
flowchart LR
  p1["タスクの保存"]
  p2["選んだ枝の保存"]
  p3["枝を動かす"]
  p4["下の件数"]
  p5["枝の行"]
  p6["状態の列"]
  p7["サマリー"]
  p8["ボード"]
  p9["動かした記録"]
  e1(["タスクが変わった"])
  e2(["枝が選ばれた"])
  e3(["動かすよう頼まれた"])
  e4(["件数が出た"])
  e5(["枝の行が出た"])
  e6(["ボードが出た"])
  p1 --> e1
  e1 --> p1
  p2 --> e2
  e2 --> p2
  p3 --> e1
  e1 --> p3
  e3 --> p3
  p4 --> e4
  e1 --> p4
  p5 --> e5
  e4 --> p5
  p6 --> e6
  e4 --> p6
  e2 --> p6
  p7 --> e2
  e5 --> p7
  e2 --> p7
  p8 --> e3
  e6 --> p8
  e1 --> p9
  e3 --> p9
```

動かすための残りのファイルです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 例のデータ。001 と同じ、いちばん下の作業が7件のもの

```ts
import type { Task } from './events'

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

検証したのは、Pub/Sub にすると、[001](../001-typed-ports/README.md) と比べて、パーツを追加・削除するときに直す場所がどう変わるかです。結果は、**追加・削除は 001 より楽になり、既存の処理の途中に別の処理を入れるのは 001 より大変になりました**。

`node scripts/try-approach.mjs approaches/002-event-stream /tmp/try` で、このファイルのコードを取り出し、型の確認・下の11のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 001 と、直す行数を比べる

001 と、この案から「動かした記録」を除いたものに、同じ変更を3つしました。どれも型の確認を通り、同じテストで狙いどおりに動きました。数字は、**前からあるファイル**で足した行と消した行です（新しいパーツのファイルは数えない）。

| 変更 | 001（引数と戻り値をつなぐ） | 002（イベントを発行・購読する） |
| --- | --- | --- |
| 「動かした記録」を足す | 組み立てに +9 −3。ボード2か所の `onMove` を、記録のパーツを通るようにつなぎ直した | 組み立てに **+2**。つなぎ直しはない |
| サマリーと枝の行を外す | 組み立てに +1 −7 | 組み立てに **−4** |
| 動かす前に確認ダイアログを出すパーツを入れる | 組み立てに **+4 −2**。ほかのパーツは直さない | 組み立てに +2、`events.ts` に +1、**前からある `move-branch.ts` に +2 −2** |

- **追加・削除は、パーツどうしの依存がない分だけ楽になる。** 001 で「動かした記録」に要った新しいパーツは3つ（記録を取る・描く・上下に並べる）、この案では1つだった。
- **既存の処理の途中に別の処理を入れるのは、逆に大変になる。** 発行されたイベントは止められないので、「動かすよう頼まれた」と「動かすと決まった」の2つに分け、前からあるパーツが購読するイベントを変えた。確認ダイアログのパーツと「動かした記録」を両方入れると、キャンセルした操作まで記録に残った。記録のパーツも直さないといけない。
- **不要になったパーツに、気づきにくい。** サマリーだけを外すと、001 では使われなくなった `rows` を型の確認が教えた。この案では「枝の行」が、誰も購読していないイベントを発行し続け、エラーは出なかった。

### そのほか

- **パーツは独立している。** 8種類のパーツの import は、`library/part` だけだった。
- **間違いは、日本語のエラーメッセージで出る。** 定義にないイベント・発行する payload の型の違い・購読する payload の型の違い・発行するパーツのないイベントの4つが、登録したときに型エラーになった。たとえば「下の件数」を登録し忘れると、`発行するパーツがない：件数が出た` と出る。
- **上位のタスクを動かせる。** 上位のカードを動かすと下の作業が全部動き、内側のボードで動かすと外側のカードとサマリーの件数が合った。Chromium でも、動かした後に開き直して、選んだ枝と件数が残っていた。
- **配信する順番が大事だった。** ハンドラーの中で発行されたイベントをキューの最後に入れる書き方に変えると、続けて2つ頼まれたときに1つ目が消え、テストが落ちた。
- **React Compiler が効く。** UI の3つのパーツと、共通ライブラリがつなぐコンポーネントが変換された。
- **1,102件での速さは、001 とほぼ同じ。** 同じ例（1,102件、サマリー251行、カード27枚）を Chromium で開き、内側のカードを30回動かすのを、2回ずつ測った。押してから次の描画までの中央値は、001 が20ミリ秒、この案が20ミリ秒。CPU を4倍スロットリングすると、001 が31〜32ミリ秒、この案が32〜41ミリ秒だった。

作りながら分かったこと：

- 001 は `Value` を引数で渡すので、2つの値を同時に受け取れる。この案では、イベントは1つずつ届く。タスクと件数を別々のイベントにすると、購読する側で新しいタスクと古い件数が混ざる。そこで「件数が出た」に、数えたタスクも一緒に入れた。**一緒に変わるものは、1つのイベントに入れる**のがこつになる。
- 保存のパーツは「受け取ったら保存する。開いたら、保存した内容で同じイベントを発行する」だけで書けた。タスクにも選んだ枝にも、同じパーツを使えた。
- ボードの中のボードは、部品ではなくデータの入れ子にした。段の数は `statusColumns(2)` の数字で変わる。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import type { Events, Task } from './events'
import { example } from './example'
import { createApp } from './library/app'
import type { Part } from './library/part'
import { Board } from './parts/Board'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'

afterEach(cleanup)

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
  expect(Object.keys(files)).toHaveLength(8)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/part)$/.test(x))).toEqual([])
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

test('後から足した「動かした記録」に、動かしたことが出る', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  fireEvent.click(screen.getByRole('button', { name: '古いデータの移行を終わったへ' }))
  fireEvent.click(screen.getByRole('button', { name: '取引先の移行を進行中へ' }))
  const lines = within(screen.getByRole('list', { name: '動かした記録' })).getAllByRole('listitem')
  expect(lines.map((li) => li.textContent)).toEqual(['古いデータの移行を終わったへ', '取引先の移行を進行中へ'])
})

test('計算のパーツは、イベントを1つ渡すだけで確かめられる', () => {
  const emit = vi.fn()
  const task = (id: string, parentId: string | null, status: Task['status']) => ({ id, parentId, title: id, status })
  countBelow<Task>().join(emit).on.タスクが変わった([task('a', null, 'todo'), task('b', 'a', 'done'), task('c', 'a', 'todo')])
  expect(emit).toHaveBeenCalledExactlyOnceWith('件数が出た', expect.any(Array))
  expect(emit.mock.calls[0]![1][0]).toMatchObject({ id: 'a', todo: 1, doing: 0, done: 1 })
})

test('UI のパーツは、state を渡すだけで確かめられる', () => {
  const emit = vi.fn()
  const card = { id: 'x', title: '作業', note: '', inside: [] }
  render(<Board now={[{ id: 'todo', label: '左', cards: [card] }, { id: 'done', label: '右', cards: [] }]} emit={emit} />)
  fireEvent.click(screen.getByRole('button', { name: '作業を右へ' }))
  expect(emit).toHaveBeenCalledWith('動かすよう頼まれた', { id: 'x', to: 'done' })
})

/** イベントを続けて発行するだけのパーツと、受け取ったイベントを順に記録するだけのパーツ。 */
const says = <E,>(emits: Record<keyof E, true>, all: [keyof E, E[keyof E]][]): Part<{}, E> => ({
  emits,
  join: (emit) => (all.forEach(([event, payload]) => emit(event, payload)), { on: {} }),
})

test('続けて2つ頼まれても、1つ目で変わったタスクに2つ目が重なる', () => {
  const seen: Task[][] = []
  type Asks = Pick<Events, 'タスクが変わった' | '動かすよう頼まれた'>
  createApp<Events>()({
    頼む: says<Asks>({ タスクが変わった: true, 動かすよう頼まれた: true }, [
      ['タスクが変わった', example],
      ['動かすよう頼まれた', { id: 't9', to: 'done' }],
      ['動かすよう頼まれた', { id: 't10', to: 'done' }],
    ]),
    動かす: moveBranch<Task>(),
    見る: { emits: {}, join: () => ({ on: { タスクが変わった: (now) => void seen.push(now) } }) } as Part<Pick<Events, 'タスクが変わった'>, {}>,
  })
  expect(seen).toHaveLength(3)
  expect(seen[2]!.filter((t) => t.id === 't9' || t.id === 't10').map((t) => t.status)).toEqual(['done', 'done'])
})

test('イベントが循環したら、固まらずに止まる', () => {
  type Ball = { 右へ: number; 左へ: number }
  const right: Part<Pick<Ball, '右へ'>, Pick<Ball, '左へ'>> = { emits: { 左へ: true }, join: (emit) => ({ on: { 右へ: (n) => emit('左へ', n) } }) }
  const left: Part<Pick<Ball, '左へ'>, Pick<Ball, '右へ'>> = { emits: { 右へ: true }, join: (emit) => (emit('右へ', 1), { on: { 左へ: (n) => emit('右へ', n) } }) }
  expect(() => createApp<Ball>()({ right, left })).toThrow('イベントが止まらない')
})

test('間違いは、型エラーになる', () => {
  const tasks = savedValue('タスクが変わった', { key: 'tasks', first: example, storage: memory() })
  const make = createApp<Events>()
  // @ts-expect-error 定義にないイベント：タスクが変った（打ち間違い）
  void (() => make({ 保存: savedValue('タスクが変った', { key: 'tasks', first: example, storage: memory() }) }))
  // @ts-expect-error 発行する payload の型が違う：枝が選ばれた
  void (() => make({ 選ぶ: says<{ 枝が選ばれた: number }>({ 枝が選ばれた: true }, []) }))
  // @ts-expect-error 購読する payload の型が違う：タスクが変わった
  void (() => make({ tasks, 記録: { emits: {}, join: () => ({ on: { タスクが変わった: () => {} } }) } as Part<{ タスクが変わった: string[] }, {}> }))
  // @ts-expect-error 発行するパーツがない：件数が出た
  void (() => make({ tasks, 枝の行: branchRows() }))
  // 発行したイベントを誰も購読していないのは、型エラーにならない
  void (() => make({ tasks, 下の件数: countBelow<Task>() }))
})

test('依存関係の図が、パーツの登録からできる', () => {
  expect(assemble(example, memory()).diagram()).toMatch(/e\d+ --> p\d+/)
})
```

## ほかの方式との違い

| 方式 | パーツが知っているもの | この案との違い |
| --- | --- | --- |
| [001 引数と戻り値の型でつなぐ](../001-typed-ports/README.md) | 自分の引数・Props と戻り値だけ | 001 は、組み立てを読めばどれとどれがつながるか分かり、処理の途中にパーツを入れられる。この案は、依存がコードに現れない代わりに、追加・削除が登録の行だけで済む |
| ふつうのイベントバス（名前を文字列で書いて発行する） | イベントの名前 | 打ち間違いや、発行元のないイベントに気づけない。この案は、登録したときに型が確かめる |
| Redux（1つの store に action を dispatch する） | action と、store の形 | 状態は1か所に集まり、読む側は store の形を知る。この案は、パーツがそれぞれ要るものだけを state に持つ |

001 と 002 の使い分けは、**どんな変更が多いか**で決まります。画面や記録のように「購読するだけ」のパーツを増やすなら 002、確認や権限のように、既存の処理の途中に入るパーツを増やすなら 001 が向いています。

## 弱い点とオーナーの指摘

弱い点：

- **ミドルウェアがない。** 確認や取り消しを途中に入れるには、イベントを分け、前からあるパーツも直す。→ A-005（#242）で、コマンドとイベントを分けて試す。
- **誰も購読していないイベントに、気づけない。** エラーにはならず、図に行き先のない箱として出るだけ。
- **コードを読んでも、依存関係が分からない。** 「動かすよう頼まれた」をどのパーツが購読しているかは、図を出すか、名前で検索しないと分からない。
- **発行すると宣言して、発行し忘れても分からない。** 型が確かめるのは、パーツの `emits` に書いてあるかまで。
- 同じイベントを、2つのパーツが別々に発行できる。「タスクが変わった」を発行するパーツが2つになったら、後から発行したほうが残る。
- 1つのパーツの中で例外が起きると、その操作の残りのイベントは捨てられる。パーツの間で、state が食い違うことがある。
- 循環する組み合わせを、登録したときには止められない。1,000回で止めるだけ。001 では、そもそも書けなかった。
- パーツがそれぞれ state を持つので、同じタスクの一覧を複数のパーツが持つ。
- 1件動かすと、全件を数え直して配信するのは 001 と同じ。→ A-003（#239）で試す。
- UI のパーツも共通ライブラリの `view` を使う。001 では、ふつうの React コンポーネントのままだった。
- 実行中にパーツを追加・削除できない。登録は最初の1回だけ。

オーナーの指摘：

- 2026-12-23：「狙い」で、どのようなアーキテクチャかがテックリードに分かるように、俯瞰してポイントだけを書く。→ 構成・状態の持ち方・データフロー・依存の向き・トレードオフの5項目に書き直した。
- 2026-12-23：呼び名と用語を、001 と同じように React で使われている表現に直す。→ 直した。「出来事を流す・聞く」は「イベントを発行・購読する」にした。
