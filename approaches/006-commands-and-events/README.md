# 006 コマンドとイベントを分けてつなぐ

## 狙い

パーツ間のやり取りを、実行を頼むコマンドと、結果を知らせるイベントに分け、コマンドにはミドルウェアを挟めるようにしたメッセージ駆動のアーキテクチャです。

- **構成**：コマンドを処理するハンドラー、その前に入るミドルウェア、イベントを購読するパーツ、Presentational コンポーネント。共通ライブラリが、コマンドの dispatch とイベントの配信を受け持つ
- **状態の持ち方**：アプリ全体の store はない。タスクと選んだ枝は `saved-value` が1つずつ持って保存し、ほかのパーツは、購読したイベントから要る state を作る
- **データフロー**：UI がコマンドを dispatch → ミドルウェア → ハンドラー（1つだけ）が state を更新 → イベントを発行 → 購読するパーツが派生状態と Props を更新
- **依存の向き**：パーツどうしは import せず、互いの存在も知らない。各パーツは、コマンドとイベントの名前と payload の型だけに依存する。`assemble.tsx` は、パーツを登録するだけ
- **トレードオフ**：購読するパーツも、途中に入るパーツも、登録の1行で足せる。一方、メッセージの種類と型の宣言が増え、ミドルウェアの順番が登録の順番で決まる。処理の流れは、コードからは追いにくい

## 全体の形

```mermaid
flowchart LR
  B["Board"] -->|dispatch| C[/"コマンド<br/>枝を動かす"/]
  C --> M["ConfirmMove<br/>（ミドルウェア）"]
  M -->|next| H["move-branch<br/>（ハンドラー）"]
  H -->|dispatch| C2[/"コマンド<br/>タスクを置き換える"/]
  C2 --> S["saved-value<br/>（ハンドラー）"]
  S -->|発行| E(["イベント<br/>タスクが変わった"])
  H -->|発行| E2(["イベント<br/>枝が動いた"])
  E --> N["count-below"]
  E --> L["MoveLog"]
  E2 --> L
```

| | コマンド | イベント |
| --- | --- | --- |
| 意味 | これから実行を頼むこと | もう起きたこと |
| 名前の例 | `枝を動かす` | `枝が動いた` |
| 送る関数 | `dispatch` | `emit` |
| 受け取るパーツ | ハンドラーが必ず1つ | 購読するパーツがいくつでも（0でもよい） |
| 送るパーツ | いくつでも | 1つだけ |
| 途中で止める・変える | ミドルウェアでできる | できない |

決まりは3つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/part` と React だけ。
2. 頼むときはコマンド、結果を知らせるときはイベントを使う。ハンドラーは、処理が終わったことをイベントで発行する。
3. アプリは、コマンドとイベントの型（`messages.ts`）を決めて、パーツを登録するだけ。ミドルウェアは、登録した順に通る。

パーツは `messages.ts` も import しません。使うコマンドとイベントの名前と型を自分のファイルに書き、`messages.ts` と合っているかは、登録したときに型が確かめます。

## 共通ライブラリ

2ファイル、合わせて167行です。

**`library/part.ts`** パーツの型と、コンポーネントを store につなぐ関数

```ts
import { createElement, type FC } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'

/** パーツが使うコマンドとイベントの、名前と payload の型。使うものだけを書く。 */
export type Ports = {
  /** 処理するコマンド */
  handles?: {}
  /** ハンドラーの前に入って、止めたり変えたりするコマンド */
  middleware?: {}
  /** 実行を頼むコマンド */
  dispatches?: {}
  /** 購読するイベント */
  on?: {}
  /** 発行するイベント */
  emits?: {}
}
export type Of<P, K extends keyof Ports> = P extends Record<K, infer T> ? T : {}

type Send<T> = <K extends keyof T>(name: K, payload: T[K]) => void
type Receive<T> = { [K in keyof T]: (payload: T[K]) => void }
type Middleware<T> = { [K in keyof T]: (payload: T[K], next: (payload: T[K]) => void) => void }

type Joined<P> = { [K in keyof P & ('handles' | 'on')]: Receive<P[K]> } & {
  [K in keyof P & 'middleware']: Middleware<P[K]>
} & { Show?: FC }

export type Part<P extends Ports> = {
  /** 型を取り出すためだけのもの。値は入れない。 */
  ports?: P
  /** 図に出すための、dispatch するコマンドと発行するイベントの名前 */
  sends: { [K in keyof P & ('dispatches' | 'emits')]: Record<keyof P[K], true> }
  join: (bus: { dispatch: Send<Of<P, 'dispatches'>>; emit: Send<Of<P, 'emits'>> }) => Joined<P>
  place?: string
}

/** Presentational コンポーネントの Props を store に置く。set で一部を変えると、再レンダリングする。 */
export const connect = <Props extends object>(View: FC<Props>, first: NoInfer<Props>) => {
  const store = createStore<Props>(() => first)
  const Show = () => {
    const props = useStore(store)
    return createElement(View, props)
  }
  return { Show, set: (next: Partial<Props>) => store.setState(next) }
}

/** UI のパーツを、画面のどの場所に出すかを決める。 */
export const at = <P extends Ports>(place: string, part: Part<P>): Part<P> => ({ ...part, place })
```

**`library/app.ts`** コマンドをミドルウェアとハンドラーに渡し、イベントを配信し、間違いを型エラーにする

```ts
import { createElement, type FC } from 'react'
import type { Of, Ports } from './part'

type PortsOf<T> = T extends { ports?: infer P } ? NonNullable<P> : never
/** ほかのパーツも含めて、その種類に書かれた名前の全部 */
type Names<Parts, K extends keyof Ports> = { [N in keyof Parts]: keyof Of<PortsOf<Parts[N]>, K> }[keyof Parts]

/** 名前ごとのエラーメッセージ。名前がなければ never。 */
type Say<Message extends string, K> = K extends string ? `${Message}：${K}` : never
/** Sent を、Received の型で受け取れない名前 */
type Mismatch<Sent, Received> = {
  [K in keyof Sent & keyof Received]: [Sent[K]] extends [Received[K]] ? never : K
}[keyof Sent & keyof Received]

/** 1つのパーツの間違い。間違いがなければ never。 */
type Wrong<Commands, Events, P, Parts, Others> =
  | Say<'定義にないコマンド', Exclude<keyof Of<P, 'handles'> | keyof Of<P, 'middleware'> | keyof Of<P, 'dispatches'>, keyof Commands>>
  | Say<'定義にないイベント', Exclude<keyof Of<P, 'on'> | keyof Of<P, 'emits'>, keyof Events>>
  | Say<
      'コマンドの payload の型が違う',
      | Mismatch<Commands, Of<P, 'handles'>>
      | Mismatch<Commands, Of<P, 'middleware'>>
      | Mismatch<Of<P, 'middleware'>, Commands>
      | Mismatch<Of<P, 'dispatches'>, Commands>
    >
  | Say<'イベントの payload の型が違う', Mismatch<Events, Of<P, 'on'>> | Mismatch<Of<P, 'emits'>, Events>>
  | Say<'ハンドラーがない', Exclude<keyof Of<P, 'dispatches'> | keyof Of<P, 'middleware'>, Names<Parts, 'handles'>>>
  | Say<'ハンドラーが2つある', keyof Of<P, 'handles'> & Names<Others, 'handles'>>
  | Say<'発行するパーツがない', Exclude<keyof Of<P, 'on'>, Names<Parts, 'emits'>>>
  | Say<'発行するパーツが2つある', keyof Of<P, 'emits'> & Names<Others, 'emits'>>

type Checked<Commands, Events, Parts> = {
  [N in keyof Parts]: [Wrong<Commands, Events, PortsOf<Parts[N]>, Parts, Omit<Parts, N>>] extends [never]
    ? Parts[N]
    : Wrong<Commands, Events, PortsOf<Parts[N]>, Parts, Omit<Parts, N>>
}

/** どの payload の型も受け入れる、実行時の形 */
type Receivers = Record<string, (payload: unknown, next: (payload: unknown) => void) => void>
type AnyPart = {
  sends: { dispatches?: object; emits?: object }
  join: (bus: any) => { handles?: Receivers; middleware?: Receivers; on?: Receivers; Show?: FC }
  place?: string
}

/** 1回の操作で実行する処理の上限。超えたら、循環しているとみなす。 */
const LIMIT = 1000

/** コマンドとイベントの型を決めてから、パーツを登録する。 */
export const createApp = <Commands, Events>() => {
  return <Parts extends Record<string, { sends: object }>>(parts: Parts & Checked<Commands, Events, Parts>) => {
    const list = Object.entries(parts as unknown as Record<string, AnyPart>)
    let queue: [name: string, run: () => void][] = []
    let made: typeof queue = []
    let busy = true

    /** 1つ実行し、その中で頼まれた処理を、残りより先に実行する。 */
    const flush = () => {
      busy = true
      try {
        for (let count = 1; ; count++) {
          queue = [...made, ...queue]
          made = []
          const next = queue.shift()
          if (!next) return
          if (count > LIMIT) throw new Error(`処理が止まらない：${next[0]}`)
          next[1]()
        }
      } finally {
        queue = []
        made = []
        busy = false
      }
    }
    const later = (name: string, run: () => void) => {
      made.push([name, run])
      if (!busy) flush()
    }

    /** ミドルウェアを登録した順に通し、最後にハンドラーを1つだけ呼ぶ。 */
    const pass = (name: string, payload: unknown, layer: number) =>
      later(name, () => {
        const layers = joined.flatMap((p) => p.middleware?.[name] ?? [])
        const next = (changed: unknown) => pass(name, changed, layer + 1)
        const receive = layers[layer] ?? joined.find((p) => p.handles?.[name])?.handles?.[name]
        receive?.(payload, next)
      })
    const dispatch = (name: string, payload: unknown) => pass(name, payload, 0)
    const emit = (name: string, payload: unknown) =>
      later(name, () => joined.forEach((p) => p.on?.[name]?.(payload, () => {})))

    // 全部のパーツを登録し終わるまで、キューにためる
    const joined = list.map(([name, part]) => ({ name, place: part.place, ...part.join({ dispatch, emit }) }))
    flush()

    return {
      /** その場所に出すと決めた UI のパーツを、登録した順に出す。 */
      Place: ({ name }: { name: string }) =>
        joined.map((p) => p.place === name && p.Show && createElement(p.Show, { key: p.name })),
      /** コマンドの行き先を、Mermaid の図にする。ミドルウェアは通る順に並ぶ。 */
      commandDiagram: (): string => {
        const id = (name: string) => `p${list.findIndex(([x]) => x === name) + 1}`
        const names = [...new Set(joined.flatMap((p) => Object.keys(p.handles ?? {})))]
        const lines = names.flatMap((command, i) => {
          const path = [
            ...joined.filter((p) => p.middleware?.[command]),
            ...joined.filter((p) => p.handles?.[command]),
          ].map((p) => `${id(p.name)}["${p.name}"]`)
          const from = list.filter(([, part]) => command in (part.sends.dispatches ?? {}))
          return [
            ...from.map(([name]) => `  ${id(name)}["${name}"] --> c${i + 1}`),
            `  c${i + 1}[/"${command}"/] --> ${path.join(' -->|next| ')}`,
          ]
        })
        return ['flowchart LR', ...lines].join('\n')
      },
    }
  }
}
```

動きの決まりは3つです。

- **ミドルウェアは `(payload, next) => void`。** `next(payload)` を呼ぶと次へ進み、呼ばなければそこで止まる。別の payload を渡せば、その後ろには変わった payload が届く。`next` は後から呼んでもよいので、ダイアログの答えを待てる。
- **処理の中で頼まれたコマンドとイベントは、待っている残りより先に実行する。** 続けて2つ「枝を動かす」と、1つ目で変わったタスクが行き渡ってから、2つ目を実行する。
- **全部のパーツを登録し終わるまで、キューにためる。** 002 と同じ。

`connect` は、Props を Zustand の store に置き、`set` で一部を変えられるようにします。`Board` などのコンポーネント自体は、Props とコールバックだけのふつうの React コンポーネントのままです。

## パーツ群

9種類です。はじめの7種類で 001 と同じ画面を作り、`MoveLog` と `ConfirmMove` を後から足しました。

| パーツ | 受け取るコマンド | dispatch するコマンド | 購読するイベント | 発行するイベント |
| --- | --- | --- | --- | --- |
| `saved-value` 値を1つ持って保存する | 渡した名前のコマンド | | | 渡した名前のイベント |
| `move-branch` 枝を動かす | 枝を動かす | タスクを置き換える | タスクが変わった | 枝が動いた |
| `count-below` 下の件数を数える | | | タスクが変わった | 件数が出た |
| `branch-rows` 枝を行に並べる | | | 件数が出た | 枝の行が出た |
| `status-columns` 状態の列に分ける | | | 件数が出た・枝が選ばれた | ボードが出た |
| `BranchList` 枝の一覧 | | 枝を選ぶ | 枝の行が出た・枝が選ばれた | |
| `Board` 列とカード | | 枝を動かす | ボードが出た | |
| `MoveLog` 動かした記録（後から足した） | | | タスクが変わった・枝が動いた | |
| `ConfirmMove` 動かす前の確認（後から足した） | 枝を動かす（ミドルウェア） | | 件数が出た | |

### ハンドラー

**`parts/saved-value.ts`**

```ts
import type { Part } from '../library/part'

type Needs<T> = { key: string; first: T; storage: Pick<Storage, 'getItem' | 'setItem'> }

/** 値を1つ持つ。コマンドで置き換えて保存し、置き換えた値をイベントで発行する。 */
export const savedValue = <C extends string, E extends string, T>(
  command: C,
  event: E,
  { key, first, storage }: Needs<T>,
): Part<{ handles: Record<C, T>; emits: Record<E, T> }> => ({
  sends: { emits: { [event]: true } as Record<E, true> },
  join: ({ emit }) => {
    const text = storage.getItem(key)
    emit(event, text === null ? first : JSON.parse(text))
    const replace = (next: T) => {
      storage.setItem(key, JSON.stringify(next))
      emit(event, next)
    }
    return { handles: { [command]: replace } as Record<C, typeof replace> }
  },
})
```

**`parts/move-branch.ts`**

```ts
import type { Part } from '../library/part'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }
type Move = { id: string; to: Status }
type Ports<T> = {
  handles: { 枝を動かす: Move }
  dispatches: { タスクを置き換える: T[] }
  on: { タスクが変わった: T[] }
  emits: { 枝が動いた: Move }
}

export const moveBranch = <T extends Item>(): Part<Ports<T>> => ({
  sends: { dispatches: { タスクを置き換える: true }, emits: { 枝が動いた: true } },
  join: ({ dispatch, emit }) => {
    let all: T[] = []
    const move = ({ id, to }: Move) => {
      const parents = new Set(all.map((t) => t.parentId))
      const branch = new Set([id])
      // 親は子より前に並んでいる
      for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
      const leaves = all.filter((t) => branch.has(t.id) && !parents.has(t.id))
      // 上位を「進行中」にしても、済んだ作業は戻さない
      const keepDone = to === 'doing' && leaves.some((t) => t.status !== 'done')
      const moving = new Set(leaves.filter((t) => !(keepDone && t.status === 'done')).map((t) => t.id))
      dispatch('タスクを置き換える', all.map((t) => (moving.has(t.id) ? { ...t, status: to } : t)))
      emit('枝が動いた', { id, to })
    }
    return { handles: { 枝を動かす: move }, on: { タスクが変わった: (now) => void (all = now) } }
  },
})
```

### ミドルウェア

**`parts/ConfirmMove.tsx`** 後から足したパーツ。ダイアログを出し、答えを待ってから `next` を呼ぶ

```tsx
import { connect, type Part } from '../library/part'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; title: string; todo: number; doing: number; done: number }
type Move = { id: string; to: Status }
type Ports = { middleware: { 枝を動かす: Move }; on: { 件数が出た: Item[] } }
type Props = { message: string | null; onOk: () => void; onCancel: () => void }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

const ConfirmDialog = ({ message, onOk, onCancel }: Props) => {
  if (message === null) return null
  return (
    <div style={{ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', background: '#0006' }}>
      <div role="alertdialog" aria-modal aria-label="動かす前の確認" style={{ background: '#fff', padding: 16 }}>
        <p style={{ marginTop: 0 }}>{message}</p>
        <button onClick={onOk}>動かす</button> <button onClick={onCancel}>やめる</button>
      </div>
    </div>
  )
}

/** 子を持つタスクを動かすときだけ、確認を出す。「動かす」を押すまで next を呼ばない。 */
export const confirmMove: Part<Ports> = {
  sends: {},
  join: () => {
    const close = () => set({ message: null })
    const { Show, set } = connect(ConfirmDialog, { message: null, onOk: close, onCancel: close })
    let all: Item[] = []
    return {
      Show,
      on: { 件数が出た: (now) => void (all = now) },
      middleware: {
        枝を動かす: (move, next) => {
          const task = all.find((t) => t.id === move.id)
          if (!task || !all.some((t) => t.parentId === move.id)) return next(move)
          const total = task.todo + task.doing + task.done
          set({
            message: `「${task.title}」を「${LABELS[move.to]}」へ動かします。下に作業が${total}件あります。`,
            onOk: () => {
              close()
              next(move)
            },
          })
        },
      },
    }
  },
}
```

### 派生状態

計算は 002 と同じです。

**`parts/count-below.ts`**

```ts
import type { Part } from '../library/part'

type Item = { id: string; parentId: string | null; status: 'todo' | 'doing' | 'done' }
type Count = { todo: number; doing: number; done: number }

/** 件数だけでなく、数えたタスクも payload に入れる。購読する側で、新しいタスクと古い件数が混ざらないように。 */
export const countBelow = <T extends Item>(): Part<{
  on: { タスクが変わった: T[] }
  emits: { 件数が出た: (T & Count)[] }
}> => ({
  sends: { emits: { 件数が出た: true } },
  join: ({ emit }) => {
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
})
```

**`parts/branch-rows.ts`**

```ts
import type { Part } from '../library/part'

type Item = { id: string; parentId: string | null; title: string; todo: number; doing: number; done: number }
type Row = { id: string; title: string; depth: number; done: number; total: number }

export const branchRows = (): Part<{ on: { 件数が出た: Item[] }; emits: { 枝の行が出た: Row[] } }> => ({
  sends: { emits: { 枝の行が出た: true } },
  join: ({ emit }) => {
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
})
```

**`parts/status-columns.ts`**

```ts
import type { Part } from '../library/part'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; title: string; todo: number; doing: number; done: number }
type Card = { id: string; title: string; note: string; inside: Column[] }
type Column = { id: Status; label: string; cards: Card[] }
type Ports = { on: { 件数が出た: Item[]; 枝が選ばれた: string }; emits: { ボードが出た: Column[] } }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

/** 選ばれた枝の下を、levels 段まで列に分ける。 */
export const statusColumns = (levels: number): Part<Ports> => ({
  sends: { emits: { ボードが出た: true } },
  join: ({ emit }) => {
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
})
```

### UI

**`parts/BranchList.tsx`**

```tsx
import { connect, type Part } from '../library/part'

type Row = { id: string; title: string; depth: number; done: number; total: number }
type Props = { rows: Row[]; pickedId: string; onPick: (id: string) => void }
type Ports = { dispatches: { 枝を選ぶ: string }; on: { 枝の行が出た: Row[]; 枝が選ばれた: string } }

const BranchList = ({ rows, pickedId, onPick }: Props) => {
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

export const branchList: Part<Ports> = {
  sends: { dispatches: { 枝を選ぶ: true } },
  join: ({ dispatch }) => {
    const { Show, set } = connect(BranchList, { rows: [], pickedId: '', onPick: (id) => dispatch('枝を選ぶ', id) })
    return { Show, on: { 枝の行が出た: (rows) => set({ rows }), 枝が選ばれた: (pickedId) => set({ pickedId }) } }
  },
}
```

**`parts/Board.tsx`**

```tsx
import { connect, type Part } from '../library/part'

type Status = 'todo' | 'doing' | 'done'
type Card = { id: string; title: string; note: string; inside: Column[] }
type Column = { id: Status; label: string; cards: Card[] }
type Props = { columns: Column[]; onMove: (id: string, to: Status) => void }
type Ports = { dispatches: { 枝を動かす: { id: string; to: Status } }; on: { ボードが出た: Column[] } }

export const Board = ({ columns, onMove }: Props) => {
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
              {card.inside.length > 0 && <Board columns={card.inside} onMove={onMove} />}
            </article>
          ))}
        </section>
      ))}
    </div>
  )
}

export const board: Part<Ports> = {
  sends: { dispatches: { 枝を動かす: true } },
  join: ({ dispatch }) => {
    const { Show, set } = connect(Board, { columns: [], onMove: (id, to) => dispatch('枝を動かす', { id, to }) })
    return { Show, on: { ボードが出た: (columns) => set({ columns }) } }
  },
}
```

**`parts/MoveLog.tsx`** 後から足したパーツ

```tsx
import { connect, type Part } from '../library/part'

type Status = 'todo' | 'doing' | 'done'
type Ports = { on: { タスクが変わった: { id: string; title: string }[]; 枝が動いた: { id: string; to: Status } } }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

const MoveLog = ({ lines }: { lines: string[] }) => {
  return (
    <ol aria-label="動かした記録">
      {lines.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ol>
  )
}

export const moveLog: Part<Ports> = {
  sends: {},
  join: () => {
    const { Show, set } = connect(MoveLog, { lines: [] })
    let titles = new Map<string, string>()
    let lines: string[] = []
    return {
      Show,
      on: {
        タスクが変わった: (all) => void (titles = new Map(all.map((t) => [t.id, t.title]))),
        枝が動いた: ({ id, to }) => {
          lines = [...lines, `${titles.get(id)}を${LABELS[to]}へ`]
          set({ lines })
        },
      },
    }
  },
}
```

## 組み立て

まず、このアプリのコマンドとイベントを決めます。

**`messages.ts`**

```ts
export type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status }
type Move = { id: string; to: Status }
type Counted = Task & { todo: number; doing: number; done: number }
type Row = { id: string; title: string; depth: number; done: number; total: number }
type Card = { id: string; title: string; note: string; inside: Column[] }
type Column = { id: Status; label: string; cards: Card[] }

/** コマンド：実行を頼むもの。ハンドラーは1つだけ。 */
export type Commands = {
  枝を選ぶ: string
  枝を動かす: Move
  タスクを置き換える: Task[]
}

/** イベント：起きた後に知らせるもの。発行するパーツは1つだけで、購読はいくつでもよい。 */
export type Events = {
  枝が選ばれた: string
  枝が動いた: Move
  タスクが変わった: Task[]
  件数が出た: Counted[]
  枝の行が出た: Row[]
  ボードが出た: Column[]
}
```

次に、パーツを登録します。

**`assemble.tsx`**

```tsx
import { createApp } from './library/app'
import { at } from './library/part'
import type { Commands, Events, Task } from './messages'
import { board } from './parts/Board'
import { branchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { confirmMove } from './parts/ConfirmMove'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { moveLog } from './parts/MoveLog'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'

export const assemble = (first: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>) => {
  const { Place, commandDiagram } = createApp<Commands, Events>()({
    タスクの保存: savedValue('タスクを置き換える', 'タスクが変わった', { key: 'tasks', first, storage }),
    選んだ枝の保存: savedValue('枝を選ぶ', '枝が選ばれた', { key: 'picked', first: first[0]!.id, storage }),
    枝を動かす: moveBranch<Task>(),
    下の件数: countBelow<Task>(),
    枝の行: branchRows(),
    状態の列: statusColumns(2),
    サマリー: at('左', branchList),
    ボード: at('右', board),
    動かした記録: at('右', moveLog),
    動かす前の確認: at('右', confirmMove),
  })

  const Screen = () => {
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <div><Place name="左" /></div>
        <div><Place name="右" /></div>
      </div>
    )
  }
  return { Screen, commandDiagram }
}
```

`commandDiagram()` が、この登録から出した図です（手では書いていません）。コマンドごとに、dispatch するパーツ、ミドルウェア、ハンドラーが並びます。

```mermaid
flowchart LR
  p3["枝を動かす"] --> c1
  c1[/"タスクを置き換える"/] --> p1["タスクの保存"]
  p7["サマリー"] --> c2
  c2[/"枝を選ぶ"/] --> p2["選んだ枝の保存"]
  p8["ボード"] --> c3
  c3[/"枝を動かす"/] --> p10["動かす前の確認"] -->|next| p3["枝を動かす"]
```

動かすための残りのファイルです。例のデータは 001 と同じです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`**

```ts
import type { Task } from './messages'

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

検証したのは、コマンドとイベントに分けると、002 で直しにくかった「途中に処理を入れる」変更が、登録だけで済むかです。結果は、**済みました。前からあるパーツは1行も直していません**。

`node scripts/try-approach.mjs approaches/006-commands-and-events /tmp/try` で、このファイルのコードを取り出し、型の確認・下の13のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 001・002 と、直す行数を比べる

`MoveLog` と `ConfirmMove` を除いたものに、同じ変更を3つしました。数字は、**前からあるファイル**で足した行と消した行です。006 はどれも型の確認を通りました。001 と 002 の数字は、[002 の表](../002-event-stream/README.md#確かめたこと)のものです。

| 変更 | 001 | 002 | 006 |
| --- | --- | --- | --- |
| 「動かした記録」を足す | +9 −3 | +2 | **+2** |
| サマリーと枝の行を外す | +1 −7 | −4 | **−4** |
| 動かす前に確認ダイアログを出す | +4 −2 | +5 −2（`move-branch.ts` と `events.ts` も直す） | **+2** |

- 「動かした記録」が +2 で済むのは、`move-branch` が `枝が動いた` を最初から発行していたからです。発行していなければ、`move-branch.ts` と `messages.ts` も直します。
- 確認と記録を両方入れても、キャンセルした操作は記録に残りませんでした。002 では残りました。記録のパーツが、頼まれたこと（コマンド）ではなく、起きたこと（イベント）を購読しているからです。

### そのほか

- **パーツは独立している。** 9種類のパーツの import は、`library/part` だけだった。
- **上位のタスクを動かせる。** 確認で「動かす」を押すと下の作業が全部動き、内側のボードで動かすと外側のカードとサマリーの件数が合った。Chromium でも、キャンセル・移動・リロード後の復元を確かめた。
- **ミドルウェアは重ねられる。** 登録した順に通り、payload を変えることも、止めることもできた。
- **間違いは、日本語のエラーメッセージで出る。** 定義にない名前、payload の型の違い、ハンドラーがない、ハンドラーが2つある、発行するパーツがない、発行するパーツが2つある、の6種類が型エラーになった。ハンドラーと発行元の重なりは、002 では見つけられなかった。
- **React Compiler が効く。** UI の4つのコンポーネントと、`connect` が作るコンポーネントがコンパイルされた。
- **速さは 001・002 とあまり変わらない。** 作った例（1,102件、サマリー283行、カード31枚）を Chromium で開き、内側の作業を30回動かすのを2回ずつ測った。クリックから次の描画までの中央値は次のとおり。

| | スロットリングなし | CPU を4倍スロットリング |
| --- | --- | --- |
| 001 | 9ミリ秒 | 38ミリ秒 |
| 002 | 10〜11ミリ秒 | 44〜45ミリ秒 |
| 006 | 10〜11ミリ秒 | 42〜49ミリ秒 |

作りながら分かったこと：

- state の書き換えもコマンド（`タスクを置き換える`）にすると、「タスクが変わった」を発行するパーツが `saved-value` だけになった。002 では、保存のパーツと `move-branch` の2つが発行していた。
- `next` を後から呼べる形にしたので、確認の答えを待つ間、ほかの処理は止まらない。その間にタスクが変わっても、ハンドラーは `next` が呼ばれた時点のタスクを使う。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import type { Part } from './library/part'
import type { Commands, Events, Task } from './messages'
import { Board } from './parts/Board'
import { branchRows } from './parts/branch-rows'
import { confirmMove } from './parts/ConfirmMove'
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
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const log = () => within(screen.getByRole('list', { name: '動かした記録' })).queryAllByRole('listitem').map((li) => li.textContent)

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(9)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/part)$/.test(x))).toEqual([])
})

test('上位のカードは、確認で「動かす」を押すまで動かず、押すと下の作業とサマリーの件数が変わる', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  press('古いデータの移行を終わったへ')
  expect(screen.getByRole('alertdialog').textContent).toContain('下に作業が2件あります')
  expect(columnOf('古いデータの移行')).toBe('これから')
  press('動かす')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(log()).toEqual(['古いデータの移行を終わったへ'])
})

test('確認で「やめる」を押すと、タスクにも、動かした記録にも、保存にも残らない', () => {
  const storage = memory()
  const { Screen } = assemble(example, storage)
  render(<Screen />)
  press('古いデータの移行を終わったへ')
  press('やめる')
  expect(columnOf('古いデータの移行')).toBe('これから')
  expect(log()).toEqual([])
  expect(storage.getItem('tasks')).toBeNull()
})

test('確認の答えを待つ間にタスクが変わっても、変わった後のタスクに対して動かす', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  press('古いデータの移行を進行中へ')
  press('取引先の移行を終わったへ')
  press('動かす')
  expect([columnOf('取引先の移行'), columnOf('受注の移行')]).toEqual(['終わった', '進行中'])
})

test('内側のボードの作業は確認なしで動き、外側のカードとサマリーが合う', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  press('取引先の移行を終わったへ')
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 2')
  expect(columnOf('古いデータの移行')).toBe('進行中')
})

test('選んだ枝にボードが絞られ、作り直しても残っている', () => {
  const storage = memory()
  const first = assemble(example, storage)
  render(<first.Screen />)
  fireEvent.click(branch(/^入力の確認/))
  press('与信の照合を進行中へ')
  cleanup()
  const second = assemble(example, storage)
  render(<second.Screen />)
  expect(branch(/^入力の確認/).getAttribute('aria-pressed')).toBe('true')
  expect(columnOf('与信の照合')).toBe('進行中')
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
})

test('ハンドラーのパーツは、コマンドを1つ渡すだけで確かめられる', () => {
  const dispatch = vi.fn()
  const emit = vi.fn()
  const { handles, on } = moveBranch<Task>().join({ dispatch, emit })
  on.タスクが変わった(example)
  handles.枝を動かす({ id: 't8', to: 'done' })
  const next: Task[] = dispatch.mock.calls[0]![1]
  expect(next.filter((t) => t.parentId === 't8').map((t) => t.status)).toEqual(['done', 'done'])
  expect(emit).toHaveBeenCalledExactlyOnceWith('枝が動いた', { id: 't8', to: 'done' })
})

test('Board は、共通ライブラリを使わず、Props を渡すだけで確かめられる', () => {
  const onMove = vi.fn()
  const card = { id: 'x', title: '作業', note: '', inside: [] }
  render(<Board columns={[{ id: 'todo', label: '左', cards: [card] }, { id: 'done', label: '右', cards: [] }]} onMove={onMove} />)
  press('作業を右へ')
  expect(onMove).toHaveBeenCalledWith('x', 'done')
})

type Say = { 言う: string }
type Said = { 言った: string }
/** 登録し終わったら、続けて dispatch するだけのパーツ */
const asks = (...all: string[]): Part<{ dispatches: Say }> => ({
  sends: { dispatches: { 言う: true } },
  join: ({ dispatch }) => (all.forEach((text) => dispatch('言う', text)), {}),
})
const speaker: Part<{ handles: Say; emits: Said }> = {
  sends: { emits: { 言った: true } },
  join: ({ emit }) => ({ handles: { 言う: (text) => emit('言った', text) } }),
}
const silent: Part<{ handles: Say }> = { sends: {}, join: () => ({ handles: { 言う: () => {} } }) }
const layer = (change: (text: string) => string | null): Part<{ middleware: Say }> => ({
  sends: {},
  join: () => ({
    middleware: {
      言う: (text, next) => {
        const changed = change(text)
        if (changed !== null) next(changed)
      },
    },
  }),
})
const hears = (seen: string[]): Part<{ on: Said }> => ({ sends: {}, join: () => ({ on: { 言った: (text) => void seen.push(text) } }) })

test('ミドルウェアは登録した順に通り、payload を変えることも、止めることもできる', () => {
  const seen: string[] = []
  createApp<Say, Said>()({
    頼む: asks('a', '秘密', 'b'),
    足す1: layer((text) => `${text}1`),
    止める: layer((text) => (text.startsWith('秘密') ? null : text)),
    足す2: layer((text) => `${text}2`),
    speaker,
    聞く: hears(seen),
  })
  expect(seen).toEqual(['a12', 'b12'])
})

test('続けて2つ頼まれても、1つ目で変わったタスクに2つ目が重なる', () => {
  const seen: Task[][] = []
  const both: Part<{ dispatches: Pick<Commands, '枝を動かす'> }> = {
    sends: { dispatches: { 枝を動かす: true } },
    join: ({ dispatch }) => {
      for (const id of ['t9', 't10']) dispatch('枝を動かす', { id, to: 'done' })
      return {}
    },
  }
  const see: Part<{ on: Pick<Events, 'タスクが変わった'> }> = { sends: {}, join: () => ({ on: { タスクが変わった: (now) => void seen.push(now) } }) }
  createApp<Commands, Events>()({
    保存: savedValue('タスクを置き換える', 'タスクが変わった', { key: 'tasks', first: example, storage: memory() }),
    動かす: moveBranch<Task>(),
    see,
    both,
  })
  expect(seen).toHaveLength(3)
  expect(seen[2]!.filter((t) => t.id === 't9' || t.id === 't10').map((t) => t.status)).toEqual(['done', 'done'])
})

test('循環したら、固まらずに止まる', () => {
  const echo: Part<{ on: Said; dispatches: Say }> = {
    sends: { dispatches: { 言う: true } },
    join: ({ dispatch }) => ({ on: { 言った: (text) => dispatch('言う', text) } }),
  }
  expect(() => createApp<Say, Said>()({ 頼む: asks('a'), speaker, echo })).toThrow('処理が止まらない')
})

test('間違いは、型エラーになる', () => {
  const needs = { key: 'tasks', first: example, storage: memory() }
  const tasks = savedValue('タスクを置き換える', 'タスクが変わった', needs)
  const make = createApp<Commands, Events>()
  const wrongEvent: Part<{ on: { タスクが変わった: string[] } }> = { sends: {}, join: () => ({ on: { タスクが変わった: () => {} } }) }
  const wrongCommand: Part<{ handles: { 枝を選ぶ: number } }> = { sends: {}, join: () => ({ handles: { 枝を選ぶ: () => {} } }) }
  // @ts-expect-error 定義にないコマンド：タスクを置換える（打ち間違い）
  void (() => make({ 保存: savedValue('タスクを置換える', 'タスクが変わった', needs) }))
  // @ts-expect-error 定義にないイベント：タスクが変った（打ち間違い）
  void (() => make({ 保存: savedValue('タスクを置き換える', 'タスクが変った', needs) }))
  // @ts-expect-error コマンドの payload の型が違う：枝を選ぶ
  void (() => make({ wrongCommand }))
  // @ts-expect-error イベントの payload の型が違う：タスクが変わった
  void (() => make({ tasks, wrongEvent }))
  // @ts-expect-error ハンドラーがない：言う
  void (() => createApp<Say, Said>()({ 頼む: asks('a') }))
  // @ts-expect-error ハンドラーがない：枝を動かす（ミドルウェアだけがある）
  void (() => make({ tasks, 下の件数: countBelow<Task>(), confirmMove }))
  // @ts-expect-error ハンドラーが2つある：言う
  void (() => createApp<Say, Said>()({ speaker, silent }))
  // @ts-expect-error 発行するパーツがない：件数が出た
  void (() => make({ tasks, 枝の行: branchRows() }))
  // @ts-expect-error 発行するパーツが2つある：件数が出た
  void (() => make({ tasks, 下の件数: countBelow<Task>(), もう1つ: countBelow<Task>() }))
  // 発行したイベントを誰も購読していないのは、型エラーにならない
  void (() => make({ tasks, 下の件数: countBelow<Task>() }))
})

test('コマンドの行き先の図に、通る順のミドルウェアと、1つのハンドラーが出る', () => {
  expect(assemble(example, memory()).commandDiagram()).toContain('[/"枝を動かす"/] --> p10["動かす前の確認"] -->|next| p3["枝を動かす"]')
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [002 イベント](../002-event-stream/README.md) | 006 この案 |
| --- | --- | --- | --- |
| パーツのつなぎ方 | 組み立てで、戻り値を引数に渡す | イベントの名前 | コマンドとイベントの名前 |
| 途中に処理を入れる | つなぎ先を変える | イベントを分け、既存のパーツも直す | ミドルウェアを登録する |
| 1つの操作を処理するパーツ | 渡した関数1つ | いくつでも。重なっても分からない | 必ず1つ。重なると型エラー |
| 流れを追う | `assemble.ts` を読む | 図を出す | コマンドは図に順番も出る。イベントは名前で検索する |

Redux のミドルウェアとの違いは、2つあります。Redux のミドルウェアは全部の action を受け取り、自分で種類を見分けますが、この案では、対象のコマンドを名前で宣言します。また、Redux は1つの store に state を集めますが、この案では、パーツがそれぞれ持ちます。

画面や記録のように購読するパーツと、確認や権限のように途中に入るパーツの、両方を増やしていくなら、002 よりこの案が向いています。途中に入るものがないなら、002 のほうが種類が少なくて済みます。

## 弱い点とオーナーの指摘

弱い点：

- **ミドルウェアの順番が、登録の順番で決まる。** 並べ替えると動きが変わるが、型エラーにはならない。`commandDiagram()` の図で確かめるしかない。
- **`next` を呼び忘れると、操作が黙って消える。** 2回呼べば、2回実行される。どちらもエラーにならない。
- **動かした枝を、元に戻せない。** 保存するのは最後のタスクの一覧だけで、下の作業の前の状態は残らない。→ A-009（#251）で試す。
- **dispatch した側に、結果が返らない。** 止められたのか、実行されたのかは、イベントを待たないと分からない。
- **メッセージの種類と、型の宣言が増える。** 002 はイベント6つ、この案はコマンド3つとイベント6つ。どちらのパーツも、名前と型を自分のファイルと `messages.ts` の両方に書く。
- **共通ライブラリの型が複雑。** 167行のうち、多くが間違いを見つけるための型。
- **不要になったハンドラーと、誰も購読していないイベントに、気づけない。** サマリーを外すと `枝を選ぶ` を dispatch するパーツはなくなるが、エラーは出なかった。
- **コードを読んでも、依存関係が分からない。** 002 と同じ。
- **確認ダイアログは最小限。** フォーカスを閉じ込めず、Esc でも閉じない。確認を待つ間に別の上位のタスクを動かすと、前の確認は捨てられる。
- 1件動かすと、全件を数え直して配信する。001・002 と同じ。
- 1つの処理で例外が起きると、その操作の残りは捨てられる。実行中にパーツを追加・削除できない。どちらも 002 と同じ。

オーナーの指摘：まだない。
