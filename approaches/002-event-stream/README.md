# 002 出来事を流してつなぐ

## 狙い

アプリを作る人が、後からパーツを足すときに、**組み立ての線を引き直さずに済む**ようにするための方式です。

この案で確かめたいことは1つです。パーツが相手を名指しせず「起きたこと」を流し、聞きたいパーツが聞く形にすると、[001 差し込み口の型でつなぐ](../001-typed-ports/README.md)と比べて、パーツを足す・外すときに直す場所がどう変わるか。

決まりは3つだけです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`framework/part` と React だけ。
2. パーツは、聞く出来事と流す出来事だけを決める。誰が流し、誰が聞くかは知らない。
3. アプリは、出来事の一覧（`events.ts`）を決めて、パーツを並べるだけ。線は引かない。

結果を先に書くと、**足す・外すは 001 より楽になり、途中に割り込むのは 001 より大変になりました**（[確かめたこと](#確かめたこと)）。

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
  subgraph S["流れる出来事（events.ts に名前と型）"]
    direction TB
    E1(["動かすよう頼まれた"])
    E2(["タスクが変わった"])
  end
  B -->|流す| E1
  E1 -->|聞く| M
  M -->|流す| E2
  E2 -->|聞く| C
  E1 -.->|聞く| L
  E2 -.->|聞く| L
```

| 登場するもの | 形 | 知っているもの |
| --- | --- | --- |
| 見た目のないパーツ | 聞いた出来事ごとの関数。要るものは自分で覚える | 自分が聞く・流す出来事の名前と、使う項目だけ |
| 見た目のパーツ | 聞いたことを覚える関数と、それを描くコンポーネント | 同上 |
| 出来事の一覧 | `events.ts` の型1つ | タスクの型 |
| 組み立て | パーツを並べた表 | 全部のパーツ |

パーツは `events.ts` も import しません。出来事の名前と使う項目を自分のファイルに書き、`events.ts` と合っているかは、並べたときに型が確かめます。

## フレームワーク

2ファイル、合わせて126行です。

**`framework/part.ts`** パーツの形と、見た目のパーツの作り方

```ts
import { createElement, type ComponentType } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'

/** 出来事を流す。誰が聞くかは、流す側には分からない。 */
export type Tell<Tells> = <K extends keyof Tells>(event: K, what: Tells[K]) => void
type On<Hears> = { [K in keyof Hears]: (what: Hears[K]) => void }

/** パーツ。聞く出来事と流す出来事の、名前と中身の型だけを決める。 */
export type Part<Hears, Tells> = {
  tells: Record<keyof Tells, true>
  join: (tell: Tell<Tells>) => { on: On<Hears>; Show?: ComponentType }
  place?: string
}

type View<Now, Hears, Tells> = {
  tells: Record<keyof Tells, true>
  first: Now
  /** 聞いたことから、次に覚えておくものを作る。 */
  on: { [K in keyof Hears]: (now: Now, what: Hears[K]) => Now }
  Look: ComponentType<{ now: Now; tell: Tell<Tells> }>
}

/** 見た目のパーツを作る。聞いたことを自分で覚え、それが変わったら描き直す。 */
export function view<Now, Hears, Tells>({ tells, first, on, Look }: View<Now, Hears, Tells>): Part<Hears, Tells> {
  function join(tell: Tell<Tells>) {
    const store = createStore<Now>(() => first)
    const hear = (event: keyof Hears) => (what: Hears[keyof Hears]) =>
      store.setState(on[event](store.getState(), what), true)
    const names = Object.keys(on) as (keyof Hears)[]
    function Show() {
      const now = useStore(store)
      return createElement(Look, { now, tell })
    }
    return { on: Object.fromEntries(names.map((name) => [name, hear(name)])) as unknown as On<Hears>, Show }
  }
  return { tells, join }
}

/** 見た目のパーツを、画面のどの場所に出すかを決める。 */
export function at<Hears, Tells>(place: string, part: Part<Hears, Tells>): Part<Hears, Tells> {
  return { ...part, place }
}
```

**`framework/app.ts`** 出来事を配り、間違いを型で止め、図にする

```ts
import { createElement } from 'react'
import type { Part, Tell } from './part'

type AnyPart = Part<any, any>
type Told<Parts> = { [N in keyof Parts]: Parts[N] extends Part<infer _, infer Tells> ? keyof Tells : never }[keyof Parts]

/** パーツの間違いを、読める文にする。間違いがなければ never。 */
type Wrong<Events, Hears, Tells, AllTold> =
  | Unknown<Exclude<keyof Hears | keyof Tells, keyof Events>>
  | { [K in keyof Tells & keyof Events]: [Tells[K]] extends [Events[K]] ? never : `流す中身が合わない：${K & string}` }[keyof Tells & keyof Events]
  | { [K in keyof Hears & keyof Events]: [Events[K]] extends [Hears[K]] ? never : `聞く中身が合わない：${K & string}` }[keyof Hears & keyof Events]
  | Untold<Exclude<keyof Hears, AllTold>>
type Unknown<K> = K extends string ? `知らない出来事：${K}` : never
type Untold<K> = K extends string ? `誰も流していない：${K}` : never

type Checked<Events, Parts> = {
  [N in keyof Parts]: Parts[N] extends Part<infer Hears, infer Tells>
    ? [Wrong<Events, Hears, Tells, Told<Parts>>] extends [never]
      ? Parts[N]
      : Wrong<Events, Hears, Tells, Told<Parts>>
    : never
}

/** 1回の操作で流れる出来事の上限。超えたら、ぐるぐる回っているとみなす。 */
const LIMIT = 1000

/** 出来事の一覧の型を決めてから、パーツを並べる。並べた順に、出来事を聞かせる。 */
export function createApp<Events>() {
  return <Parts extends Record<string, AnyPart>>(parts: Parts & Checked<Events, Parts>) => {
    const list = Object.entries<AnyPart>(parts)
    let queue: [event: string, what: unknown][] = []
    let made: typeof queue = []
    let busy = true

    /** 1つの出来事を全員に聞かせてから、そこで生まれた出来事へ、残りより先に進む。 */
    function flush() {
      busy = true
      try {
        for (let count = 1; ; count++) {
          queue = [...made, ...queue]
          made = []
          const next = queue.shift()
          if (!next) return
          if (count > LIMIT) throw new Error(`出来事が止まらない：${next[0]}`)
          for (const { on } of joined) on[next[0]]?.(next[1])
        }
      } finally {
        queue = []
        made = []
        busy = false
      }
    }
    const tell = (event: string, what: unknown) => {
      made.push([event, what])
      if (!busy) flush()
    }

    // 全員がそろうまでは、流した出来事をためておく
    const joined = list.map(([name, part]) => ({ name, place: part.place, ...part.join(tell as Tell<any>) }))
    flush()

    return {
      /** その場所に出すと決めた見た目のパーツを、並べた順に出す。 */
      Place({ name }: { name: string }) {
        return joined.map((p) => p.place === name && p.Show && createElement(p.Show, { key: p.name }))
      },
      /** 誰が何を流し、誰が聞くかを、Mermaid の図にする。 */
      diagram(): string {
        const events = [...new Set(list.flatMap(([, part], i) => [...Object.keys(part.tells), ...Object.keys(joined[i]!.on)]))]
        const lines = list.flatMap(([, part], i) => [
          ...Object.keys(part.tells).map((e) => `  p${i + 1} --> e${events.indexOf(e) + 1}`),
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

- **1つの出来事は、全員に聞かせ終わってから次へ進む。** 並べた順に聞かせます。
- **聞いたパーツが流した出来事は、待っている残りより先に配る。** 続けて2つ「動かすよう頼まれた」とき、1つ目で変わったタスクが行き渡ってから、2つ目を配ります。
- **全員がそろうまで、出来事をためておく。** 保存のパーツが最初に流す「タスクが変わった」を、後ろに並べたパーツも聞けます。

## パーツ群

8種類です。はじめの7種類で 001 と同じ画面を作り、最後の `MoveLog` を後から足しました。

| パーツ | 聞く出来事 | 流す出来事 |
| --- | --- | --- |
| `saved-value` 覚えておく | 渡した名前の出来事 | 同じ出来事（開いたときに1回） |
| `move-branch` 枝を動かす | タスクが変わった・動かすよう頼まれた | タスクが変わった |
| `count-below` 下の件数を数える | タスクが変わった | 件数が出た |
| `branch-rows` 枝を行に並べる | 件数が出た | 枝の行が出た |
| `status-columns` 状態の列に分ける | 件数が出た・枝が選ばれた | ボードが出た |
| `BranchList` 枝の一覧 | 枝の行が出た・枝が選ばれた | 枝が選ばれた |
| `Board` 列とカード | ボードが出た | 動かすよう頼まれた |
| `MoveLog` 動かした記録（後から足した） | タスクが変わった・動かすよう頼まれた | なし |

### 見た目のないパーツ

**`parts/saved-value.ts`**

```ts
import type { Part } from '../framework/part'

type Needs<T> = { key: string; first: T; storage: Pick<Storage, 'getItem' | 'setItem'> }

/** 出来事の最後の中身を覚えておき、次に開いたときに、同じ出来事として流す。 */
export function savedValue<K extends string, T>(event: K, { key, first, storage }: Needs<T>): Part<Record<K, T>, Record<K, T>> {
  return {
    tells: { [event]: true } as Record<K, true>,
    join(tell) {
      const text = storage.getItem(key)
      tell(event, text === null ? first : JSON.parse(text))
      const save = (now: T) => storage.setItem(key, JSON.stringify(now))
      return { on: { [event]: save } as Record<K, typeof save> }
    },
  }
}
```

**`parts/move-branch.ts`**

```ts
import type { Part } from '../framework/part'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }
type Hears<T> = { タスクが変わった: T[]; 動かすよう頼まれた: { id: string; to: Status } }

export function moveBranch<T extends Item>(): Part<Hears<T>, { タスクが変わった: T[] }> {
  return {
    tells: { タスクが変わった: true },
    join(tell) {
      let all: T[] = []
      function move({ id, to }: { id: string; to: Status }) {
        const parents = new Set(all.map((t) => t.parentId))
        const branch = new Set([id])
        // 親は子より前に並んでいる
        for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
        const leaves = all.filter((t) => branch.has(t.id) && !parents.has(t.id))
        // 上位を「進行中」にしても、済んだ作業は戻さない
        const keepDone = to === 'doing' && leaves.some((t) => t.status !== 'done')
        const moving = new Set(leaves.filter((t) => !(keepDone && t.status === 'done')).map((t) => t.id))
        tell('タスクが変わった', all.map((t) => (moving.has(t.id) ? { ...t, status: to } : t)))
      }
      return { on: { タスクが変わった: (now) => void (all = now), 動かすよう頼まれた: move } }
    },
  }
}
```

**`parts/count-below.ts`**

```ts
import type { Part } from '../framework/part'

type Item = { id: string; parentId: string | null; status: 'todo' | 'doing' | 'done' }
type Count = { todo: number; doing: number; done: number }

/** 件数だけでなく、数えたタスクも一緒に流す。聞く側で、新しいタスクと古い件数が混ざらないように。 */
export function countBelow<T extends Item>(): Part<{ タスクが変わった: T[] }, { 件数が出た: (T & Count)[] }> {
  return {
    tells: { 件数が出た: true },
    join(tell) {
      function count(all: T[]) {
        const parents = new Set(all.map((t) => t.parentId))
        const byId = new Map<string, Count>(all.map((t) => [t.id, { todo: 0, doing: 0, done: 0 }]))
        // 親は子より前に並んでいるので、後ろから足し上げる
        for (const t of all.toReversed()) {
          const own = byId.get(t.id)!
          if (!parents.has(t.id)) own[t.status] = 1
          const above = t.parentId === null ? undefined : byId.get(t.parentId)
          if (above) for (const s of ['todo', 'doing', 'done'] as const) above[s] += own[s]
        }
        tell('件数が出た', all.map((t) => ({ ...t, ...byId.get(t.id)! })))
      }
      return { on: { タスクが変わった: count } }
    },
  }
}
```

**`parts/branch-rows.ts`**

```ts
import type { Part } from '../framework/part'

type Item = { id: string; parentId: string | null; title: string; todo: number; doing: number; done: number }
type Row = { id: string; title: string; depth: number; done: number; total: number }

export function branchRows(): Part<{ 件数が出た: Item[] }, { 枝の行が出た: Row[] }> {
  return {
    tells: { 枝の行が出た: true },
    join(tell) {
      function lay(all: Item[]) {
        const parents = new Set(all.map((t) => t.parentId))
        const depth = new Map<string | null, number>([[null, -1]])
        for (const t of all) depth.set(t.id, (depth.get(t.parentId) ?? -1) + 1)
        const rows = all
          .filter((t) => parents.has(t.id))
          .map((t) => ({ id: t.id, title: t.title, depth: depth.get(t.id)!, done: t.done, total: t.todo + t.doing + t.done }))
        tell('枝の行が出た', rows)
      }
      return { on: { 件数が出た: lay } }
    },
  }
}
```

**`parts/status-columns.ts`**

```ts
import type { Part } from '../framework/part'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; title: string; todo: number; doing: number; done: number }
type Card = { id: string; title: string; note: string; inside: Column[] }
type Column = { id: Status; label: string; cards: Card[] }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

/** 選ばれた枝の下を、levels 段まで列に分ける。 */
export function statusColumns(levels: number): Part<{ 件数が出た: Item[]; 枝が選ばれた: string }, { ボードが出た: Column[] }> {
  return {
    tells: { ボードが出た: true },
    join(tell) {
      let children = new Map<string | null, Item[]>()
      let picked: string | undefined

      function columnsOf(rootId: string, left: number): Column[] {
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
        if (picked !== undefined) tell('ボードが出た', columnsOf(picked, levels))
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

### 見た目のパーツ

**`parts/BranchList.tsx`**

```tsx
import { view, type Tell } from '../framework/part'

type Row = { id: string; title: string; depth: number; done: number; total: number }
type Now = { rows: Row[]; pickedId: string }
type Hears = { 枝の行が出た: Row[]; 枝が選ばれた: string }
type Tells = { 枝が選ばれた: string }

function BranchList({ now, tell }: { now: Now; tell: Tell<Tells> }) {
  return (
    <nav aria-label="上位のタスク">
      {now.rows.map((row) => (
        <button
          key={row.id}
          aria-pressed={row.id === now.pickedId}
          onClick={() => tell('枝が選ばれた', row.id)}
          style={{ display: 'block', width: '100%', textAlign: 'left', paddingLeft: 8 + row.depth * 16 }}
        >
          {row.title} {row.done} / {row.total}
        </button>
      ))}
    </nav>
  )
}

export const branchList = view<Now, Hears, Tells>({
  tells: { 枝が選ばれた: true },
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
import { view, type Tell } from '../framework/part'

type Status = 'todo' | 'doing' | 'done'
type Card = { id: string; title: string; note: string; inside: Column[] }
type Column = { id: Status; label: string; cards: Card[] }
type Tells = { 動かすよう頼まれた: { id: string; to: Status } }

export function Board({ now: columns, tell }: { now: Column[]; tell: Tell<Tells> }) {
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
                      onClick={() => tell('動かすよう頼まれた', { id: card.id, to: to.id })}
                    >
                      {to.label}へ
                    </button>
                  ))}
              </div>
              {card.inside.length > 0 && <Board now={card.inside} tell={tell} />}
            </article>
          ))}
        </section>
      ))}
    </div>
  )
}

export const board = view<Column[], { ボードが出た: Column[] }, Tells>({
  tells: { 動かすよう頼まれた: true },
  first: [],
  on: { ボードが出た: (_, columns) => columns },
  Look: Board,
})
```

**`parts/MoveLog.tsx`** 後から足したパーツ

```tsx
import { view } from '../framework/part'

type Status = 'todo' | 'doing' | 'done'
type Now = { titles: Map<string, string>; lines: string[] }
type Hears = { タスクが変わった: { id: string; title: string }[]; 動かすよう頼まれた: { id: string; to: Status } }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

function MoveLog({ now }: { now: Now }) {
  return (
    <ol aria-label="動かした記録">
      {now.lines.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ol>
  )
}

export const moveLog = view<Now, Hears, {}>({
  tells: {},
  first: { titles: new Map(), lines: [] },
  on: {
    タスクが変わった: (now, all) => ({ ...now, titles: new Map(all.map((t) => [t.id, t.title])) }),
    動かすよう頼まれた: (now, { id, to }) => ({ ...now, lines: [...now.lines, `${now.titles.get(id)}を${LABELS[to]}へ`] }),
  },
  Look: MoveLog,
})
```

## 組み立て

まず、このアプリで流れる出来事を決めます。

**`events.ts`**

```ts
export type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status }
type Counted = Task & { todo: number; doing: number; done: number }
type Row = { id: string; title: string; depth: number; done: number; total: number }
type Card = { id: string; title: string; note: string; inside: Column[] }
type Column = { id: Status; label: string; cards: Card[] }

/** このアプリで流れる出来事の全部。名前と、中身の型。 */
export type Events = {
  タスクが変わった: Task[]
  枝が選ばれた: string
  動かすよう頼まれた: { id: string; to: Status }
  件数が出た: Counted[]
  枝の行が出た: Row[]
  ボードが出た: Column[]
}
```

次に、パーツを並べます。`at` は、見た目のパーツを画面のどこに出すかです。

**`assemble.tsx`**

```tsx
import type { Events, Task } from './events'
import { createApp } from './framework/app'
import { at } from './framework/part'
import { board } from './parts/Board'
import { branchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { moveLog } from './parts/MoveLog'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'

export function assemble(first: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>) {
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

  function Screen() {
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

「動かした記録」を足したときに直したのは、`import` の1行と、並べる1行だけです。

`diagram()` が、この並びから出した図です（手では書いていません）。丸い箱が出来事です。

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

`node scripts/try-approach.mjs approaches/002-event-stream /tmp/try` で、このファイルのコードを取り出し、型の確認・下の11のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 001 と、直す行数を比べる

001 と、この案から「動かした記録」を除いたものに、同じ変更を3つしました。どれも型の確認を通り、同じテストで狙いどおりに動きました。数字は、**前からあるファイル**で足した行と消した行です（新しいパーツのファイルは数えない）。

| 変更 | 001（口をつなぐ） | 002（出来事を流す） |
| --- | --- | --- |
| 「動かした記録」を足す | 組み立てに +9 −3。ボード2か所の線を、記録のパーツを通るように引き直した | 組み立てに **+2**。引き直しはない |
| サマリーと枝の行を外す | 組み立てに +1 −7 | 組み立てに **−4** |
| 動かす前に「動かしますか」と確かめるパーツを、間に入れる | 組み立てに **+4 −2**。ほかのパーツは直さない | 組み立てに +2、`events.ts` に +1、**前からある `move-branch.ts` に +2 −2** |

- **足す・外すは、線がない分だけ楽になる。** 001 で「動かした記録」に要った新しいパーツは3つ（記録を取る・描く・上下に並べる）、この案では1つだった。
- **間に入るのは、逆に大変になる。** 流れた出来事は止められないので、「動かすよう頼まれた」と「動かすと決まった」の2つに分け、前からあるパーツが聞く名前を変えた。確かめるパーツと「動かした記録」を両方入れると、断った操作まで記録に残った。記録のパーツも直さないといけない。
- **外した後の残りに、気づきにくい。** サマリーだけを外すと、001 では使われなくなった `rows` を型の確認が教えた。この案では「枝の行」が、誰も聞かない出来事を流し続け、間違いは出なかった。

### そのほか

- **パーツは独立している。** 8種類のパーツの import は、`framework/part` だけだった。
- **間違いは、日本語の文で出る。** 知らない出来事・流す中身の違い・聞く中身の違い・誰も流していない出来事の4つが、並べたときに型の間違いになった。たとえば「下の件数」を並べ忘れると、`誰も流していない：件数が出た` と出る。
- **上位のタスクを動かせる。** 上位のカードを動かすと下の作業が全部動き、内側のボードで動かすと外側のカードとサマリーの件数が合った。Chromium でも、動かした後に開き直して、選んだ枝と件数が残っていた。
- **配る順番が大事だった。** 生まれた出来事を列の後ろに並べる書き方に変えると、続けて2つ頼まれたときに1つ目が消え、テストが落ちた。
- **React Compiler が効く。** 見た目の3つのパーツと、フレームワークがつなぐコンポーネントが変換された。
- **1,102件での速さは、001 とほぼ同じ。** 同じ例（1,102件、サマリー251行、カード27枚）を Chromium で開き、内側のカードを30回動かすのを、2回ずつ測った。押してから次の描画までの真ん中の値は、001 が20ミリ秒、この案が20ミリ秒。CPU を4分の1に遅くすると、001 が31〜32ミリ秒、この案が32〜41ミリ秒だった。

作りながら分かったこと：

- 001 は「変わる値」を口に渡すので、2つの値を同時に受け取れる。この案では、出来事は1つずつ届く。タスクと件数を別々の出来事にすると、聞く側で新しいタスクと古い件数が混ざる。そこで「件数が出た」に、数えたタスクも一緒に入れた。**一緒に変わるものは、1つの出来事に入れる**のがこつになる。
- 保存のパーツは「聞いたら覚える。開いたら、覚えていた同じ出来事を流す」だけで書けた。タスクにも選んだ枝にも、同じパーツを使えた。
- ボードの中のボードは、部品ではなくデータの入れ子にした。段の数は `statusColumns(2)` の数字で変わる。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import type { Events, Task } from './events'
import { example } from './example'
import { createApp } from './framework/app'
import type { Part } from './framework/part'
import { Board } from './parts/Board'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'

afterEach(cleanup)

function memory() {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel

test('パーツは、フレームワークと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(8)
  expect(imports.filter((x) => !/ (react|\.\.\/framework\/part)$/.test(x))).toEqual([])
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

test('計算のパーツは、出来事を1つ聞かせるだけで確かめられる', () => {
  const tell = vi.fn()
  const task = (id: string, parentId: string | null, status: Task['status']) => ({ id, parentId, title: id, status })
  countBelow<Task>().join(tell).on.タスクが変わった([task('a', null, 'todo'), task('b', 'a', 'done'), task('c', 'a', 'todo')])
  expect(tell).toHaveBeenCalledExactlyOnceWith('件数が出た', expect.any(Array))
  expect(tell.mock.calls[0]![1][0]).toMatchObject({ id: 'a', todo: 1, doing: 0, done: 1 })
})

test('見た目のパーツは、覚えているものを渡すだけで確かめられる', () => {
  const tell = vi.fn()
  const card = { id: 'x', title: '作業', note: '', inside: [] }
  render(<Board now={[{ id: 'todo', label: '左', cards: [card] }, { id: 'done', label: '右', cards: [] }]} tell={tell} />)
  fireEvent.click(screen.getByRole('button', { name: '作業を右へ' }))
  expect(tell).toHaveBeenCalledWith('動かすよう頼まれた', { id: 'x', to: 'done' })
})

/** 出来事を続けて流すだけのパーツと、聞いたことを順に書き留めるだけのパーツ。 */
const says = <E,>(tells: Record<keyof E, true>, all: [keyof E, E[keyof E]][]): Part<{}, E> => ({
  tells,
  join: (tell) => (all.forEach(([event, what]) => tell(event, what)), { on: {} }),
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
    見る: { tells: {}, join: () => ({ on: { タスクが変わった: (now) => void seen.push(now) } }) } as Part<Pick<Events, 'タスクが変わった'>, {}>,
  })
  expect(seen).toHaveLength(3)
  expect(seen[2]!.filter((t) => t.id === 't9' || t.id === 't10').map((t) => t.status)).toEqual(['done', 'done'])
})

test('出来事がぐるぐる回ったら、固まらずに止まる', () => {
  type Ball = { 右へ: number; 左へ: number }
  const right: Part<Pick<Ball, '右へ'>, Pick<Ball, '左へ'>> = { tells: { 左へ: true }, join: (tell) => ({ on: { 右へ: (n) => tell('左へ', n) } }) }
  const left: Part<Pick<Ball, '左へ'>, Pick<Ball, '右へ'>> = { tells: { 右へ: true }, join: (tell) => (tell('右へ', 1), { on: { 左へ: (n) => tell('右へ', n) } }) }
  expect(() => createApp<Ball>()({ right, left })).toThrow('出来事が止まらない')
})

test('間違いは、型の間違いになる', () => {
  const tasks = savedValue('タスクが変わった', { key: 'tasks', first: example, storage: memory() })
  const make = createApp<Events>()
  // @ts-expect-error 知らない出来事：タスクが変った（打ち間違い）
  void (() => make({ 保存: savedValue('タスクが変った', { key: 'tasks', first: example, storage: memory() }) }))
  // @ts-expect-error 流す中身が合わない：枝が選ばれた
  void (() => make({ 選ぶ: says<{ 枝が選ばれた: number }>({ 枝が選ばれた: true }, []) }))
  // @ts-expect-error 聞く中身が合わない：タスクが変わった
  void (() => make({ tasks, 記録: { tells: {}, join: () => ({ on: { タスクが変わった: () => {} } }) } as Part<{ タスクが変わった: string[] }, {}> }))
  // @ts-expect-error 誰も流していない：件数が出た
  void (() => make({ tasks, 枝の行: branchRows() }))
  // 流した出来事を誰も聞いていないのは、間違いにならない
  void (() => make({ tasks, 下の件数: countBelow<Task>() }))
})

test('つながりの図が、パーツの並びからできる', () => {
  expect(assemble(example, memory()).diagram()).toMatch(/e\d+ --> p\d+/)
})
```

## ほかの方式との違い

| 方式 | パーツが知っているもの | この案との違い |
| --- | --- | --- |
| [001 差し込み口の型でつなぐ](../001-typed-ports/README.md) | 自分の口だけ | 001 は、組み立てを読めば誰と誰がつながるか分かり、線の途中に割り込める。この案は、線がない代わりに、足す・外すが並びの行だけで済む |
| ふつうのイベントバス（名前を文字で書いて流す） | 出来事の名前 | 打ち間違いや、誰も流さない出来事に気づけない。この案は、並べたときに型が確かめる |
| Redux（1つの store に action を流す） | action と、store の形 | 状態は1か所に集まり、読む側は store の形を知る。この案は、パーツがそれぞれ要るものだけを覚える |

001 と 002 の使い分けは、**どんな変更が多いか**で決まります。画面や記録のように「聞くだけ」のパーツを増やすなら 002、確認や権限のように「途中に入る」パーツを増やすなら 001 が向いています。

## 弱い点とオーナーの指摘

弱い点：

- **途中に割り込めない。** 確認や取り消しを間に入れるには、出来事の名前を分け、前からあるパーツも直す。→ A-005（#242）で、「頼みごと」と「知らせ」を分けて試す。
- **誰も聞かない出来事に、気づけない。** 間違いにはならず、図に行き先のない箱として出るだけ。
- **コードを読んでも、つながりが分からない。** 「動かすよう頼まれた」を誰が聞くかは、図を出すか、名前で検索しないと分からない。
- **流すと書いて、流し忘れても分からない。** 型が確かめるのは、パーツの `tells` に書いてあるかまで。
- 同じ出来事を、2つのパーツが別々の考えで流せる。「タスクが変わった」を流すパーツが2つになったら、後から流したほうが残る。
- 1つのパーツの中で例外が起きると、その操作の残りの出来事は捨てられる。ほかのパーツの間で、覚えているものが食い違うことがある。
- ぐるぐる回る組み合わせを、並べたときには止められない。1,000回で止めるだけ。001 では、そもそも書けなかった。
- パーツがそれぞれ覚えるので、同じタスクの一覧を複数のパーツが持つ。
- 1件動かすと、全件を数え直して配るのは 001 と同じ。→ A-003（#239）で試す。
- 見た目のパーツもフレームワークの `view` を使う。001 では、ふつうの React コンポーネントのままだった。
- 途中でパーツを足したり外したりはできない。並べるのは最初の1回だけ。

オーナーの指摘：まだない。
