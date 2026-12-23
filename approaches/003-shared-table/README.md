# 003 signals で、変わったフィールドだけを再レンダリングする

## 狙い

正規化した store のフィールドを1つずつ signal にし、コンポーネントが必要なフィールドだけを購読するアーキテクチャです（fine-grained reactivity）。

- **構成**：派生フィールドを定義する関数、フィールドを購読する UI コンポーネント、永続化の3種類のパーツを、正規化した store の周りに置く
- **状態の持ち方**：全部の state を、1つの正規化した store（`id` × フィールド）に置く。件数などの派生状態は computed signal として同じ store に加え、依存先を自動で追跡する
- **データフロー**：store → `useField` で購読 → UI → フィールドの setter → store。間にイベントもアクションの層もない
- **依存の向き**：パーツどうしは import しない。各パーツは、自分が使うフィールドの名前と型だけに依存する。`assemble.tsx` だけが全体を知る
- **トレードオフ**：更新したタスクとその祖先だけが再レンダリングされ、件数が多くても1件の更新が速い。一方、初回レンダリングは遅くなり、共通ライブラリが複雑で、操作の履歴も取れない

## 全体の形

```mermaid
flowchart LR
  subgraph L["派生フィールドを定義するパーツ"]
    direction TB
    C["count-below"]
    S["branch-state"]
    K["status-columns"]
  end
  subgraph T["正規化した store（id × フィールドごとに signal）"]
    direction TB
    F["state のフィールド<br/>parentId / title / status / picked"]
    G["派生フィールド（computed）<br/>count / state / columns"]
  end
  subgraph V["UI のパーツ"]
    direction TB
    B["Board"]
    M["BranchList"]
  end
  L -->|derive で定義| G
  F -->|依存先が変わったら再計算| G
  T -->|useField で購読| V
  B -->|"state.set(id, 'done')"| T
  M -->|"picked.set(id, true)"| T
  T <-->|更新した値だけ| D["saved-fields（localStorage）"]
```

決まりは3つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/entity-store` と React だけ。
2. パーツは、store 全体の型を知らない。自分が使うフィールドの名前と型だけを、自分のファイルの `Needs` 型に書く。
3. 派生状態（件数、子を持つタスクの状態、ボードの列）も、store の派生フィールドとして追加する。ほかのパーツは、もともとあるフィールドと同じ方法で読む。

| 登場するもの | 形 | 知っているもの |
| --- | --- | --- |
| 派生フィールドのパーツ | フィールドを引数で受け取り、getter（必要なら setter も）を返す関数 | 自分が使うフィールドの名前と型だけ |
| UI のパーツ | フィールドを Props で受け取る React コンポーネント。値は `useField` で購読する | 同上 |
| 永続化のパーツ | 1つの値を読み込む `load` と、保存する `save` | 保存先とキーの付け方だけ。フィールドの意味は知らない |
| 組み立て | 派生フィールドを store に追加し、UI のパーツをレンダリングする | 全部のパーツ |

**枝を動かすアクションはありません。** `state` は、setter を持つ派生フィールドです。`Board` が `state.set(id, 'done')` を呼ぶと、`state` を定義した `branch-state` の setter が、子孫のうち末端のタスクの `status` を更新します（Jotai の writable derived atom や、Vue の writable computed と同じ形です）。

## 共通ライブラリ

2ファイル、合わせて181行です。001（115行）、002（126行）より長くなりました。

**`library/signal.ts`** signal と computed。依存先を自動で追跡し、値が変わったものだけを再計算する

```ts
import { shallow } from 'zustand/vanilla/shallow'
import { createStore, type StoreApi } from 'zustand/vanilla'

/** 1つの値。compute があれば、ほかの signal から計算する computed signal。 */
export type Signal<T> = {
  value: T
  compute?: () => T
  /** 値が更新されたときに呼ぶ（永続化に使う）。 */
  onChange?: (value: T) => void
  /** コンポーネントが購読するときに作る Zustand の store。 */
  store?: StoreApi<T>
  dependencies: Set<Signal<any>>
  dependents: Set<Signal<any>>
  stale: boolean
  computedAt: number
  changedAt: number
}

let version = 1
let activeComputed: Signal<any> | undefined
let batchDepth = 0
let pending = new Set<Signal<any>>()

const node = () => ({
  dependencies: new Set<Signal<any>>(),
  dependents: new Set<Signal<any>>(),
  computedAt: 0,
  changedAt: 0,
})
export const signal = <T>(value: T, onChange?: (value: T) => void): Signal<T> => ({ ...node(), value, onChange, stale: false })
export const computed = <T>(compute: () => T): Signal<T> => ({ ...node(), value: undefined as T, compute, stale: true })

/** stale な computed を再計算する。依存先の値がどれも変わっていなければ、計算を省く。 */
const recompute = <T>(target: Signal<T>) => {
  if (!target.stale || !target.compute) return
  const changed = (dependency: Signal<any>) => (recompute(dependency), dependency.changedAt > target.computedAt)
  if (target.computedAt === 0 || [...target.dependencies].some(changed)) {
    for (const dependency of target.dependencies) dependency.dependents.delete(target)
    target.dependencies.clear()
    const outer = activeComputed
    activeComputed = target
    try {
      const next = target.compute()
      if (target.computedAt === 0 || !shallow(next, target.value)) {
        target.value = next
        target.changedAt = version
      }
    } finally {
      activeComputed = outer
    }
    target.computedAt = version
  }
  target.stale = false
}

/** 値を読む。computed の計算中に呼ばれたら、依存先として記録する。 */
export const read = <T>(target: Signal<T>): T => {
  recompute(target)
  if (activeComputed) {
    activeComputed.dependencies.add(target)
    target.dependents.add(activeComputed)
  }
  return target.value
}

export const storeOf = <T>(target: Signal<T>): StoreApi<T> => {
  recompute(target)
  return (target.store ??= createStore<T>(() => target.value))
}

const invalidate = (target: Signal<any>) => {
  pending.add(target)
  for (const dependent of target.dependents) {
    if (dependent.stale) continue
    dependent.stale = true
    invalidate(dependent)
  }
}

export const write = <T>(target: Signal<T>, value: T) => {
  if (Object.is(target.value, value)) return
  target.value = value
  target.changedAt = ++version
  invalidate(target)
}

/** 中で行った更新をバッチ処理し、最後に1回だけ購読側へ通知する。 */
export const batch = (work: () => void) => {
  batchDepth++
  try {
    work()
  } finally {
    batchDepth--
    if (batchDepth === 0) {
      const targets = pending
      pending = new Set()
      for (const target of targets) if (target.store) storeOf(target).setState(target.value, true)
      for (const target of targets) target.onChange?.(target.value)
    }
  }
}
```

**`library/entity-store.ts`** 正規化した store。フィールドごとの signal をまとめ、パーツに渡す

```ts
import { useStore } from 'zustand'
import type { StoreApi } from 'zustand/vanilla'
import { batch, computed, read, signal, storeOf, write, type Signal } from './signal'

/** 読み取り専用のフィールド。キー（ふつうはエンティティの id）ごとに、値と store を返す。 */
export type ReadableField<T, Key = string> = { get: (key: Key) => T; store: (key: Key) => StoreApi<T> }
/** 更新もできるフィールド。 */
export type WritableField<T> = ReadableField<T> & { set: (id: string, value: T) => void }
/** エンティティがもともと持つフィールド。idsBy は、値から id の配列を引くインデックス。 */
export type StateField<T> = WritableField<T> & { idsBy: ReadableField<string[], T> }

/** 派生フィールドの定義。set があれば、書き込みをほかのフィールドの更新に変換する。 */
type Definition = { get: (id: string) => any; set?: (id: string, value: any) => void }
type DerivedField<D extends Definition> = D extends { set: (id: string, value: any) => void }
  ? WritableField<ReturnType<D['get']>>
  : ReadableField<ReturnType<D['get']>>

type EntityStore<Fields> = {
  fields: Fields
  /** 派生フィールドを追加する。define には、定義済みのフィールドと、このフィールド自身の getter を渡す。 */
  derive: <N extends string, D extends Definition>(
    name: N extends keyof Fields ? `定義済みのフィールド：${N}` : N,
    define: (fields: Fields, self: (id: string) => ReturnType<D['get']>) => D,
  ) => EntityStore<Fields & Record<N, DerivedField<D>>>
}

type Persistence = {
  load: (field: string, id: string, initial: any) => any
  save: (field: string, id: string, value: any) => void
}

/** キーごとの signal を、最初に読まれたときに作る。 */
const fieldOf = <T, Key>(create: (key: Key) => Signal<T>): ReadableField<T, Key> => {
  const signals = new Map<Key, Signal<T>>()
  const signalOf = (key: Key) => {
    const target = signals.get(key) ?? create(key)
    signals.set(key, target)
    return target
  }
  return { get: (key) => read(signalOf(key)), store: (key) => storeOf(signalOf(key)) }
}

const stateField = <T>(name: string, initial: Map<string, T>, { load, save }: Persistence): StateField<T> => {
  const signals = new Map(
    [...initial].map(([id, value]) => [id, signal<T>(load(name, id, value), (next) => save(name, id, next))]),
  )
  const index = computed(() => Map.groupBy(signals.keys(), (id) => read(signals.get(id)!)))
  return {
    ...fieldOf((id: string) => signals.get(id)!),
    set: (id, value) => batch(() => write(signals.get(id)!, value)),
    idsBy: fieldOf((value: T) => computed(() => read(index).get(value) ?? [])),
  }
}

export const createEntityStore = <Entity extends { id: string }>(initial: Entity[], persistence: Persistence) => {
  type StateFields = { [K in Exclude<keyof Entity, 'id'>]: StateField<Entity[K]> }
  const names = Object.keys(initial[0]!).filter((name) => name !== 'id') as (keyof Entity & string)[]
  const stateFields = names.map((name) => [
    name,
    stateField(name, new Map(initial.map((entity) => [entity.id, entity[name]])), persistence),
  ])

  const storeWith = <Fields>(fields: Fields): EntityStore<Fields> => {
    return {
      fields,
      derive: (name, define) => {
        const { get, set } = define(fields, (id) => derived.get(id))
        const derived: ReadableField<any> = fieldOf((id: string) => computed(() => get(id)))
        const writable = set && { set: (id: string, value: unknown) => batch(() => set(id, value)) }
        return storeWith({ ...fields, [name]: { ...derived, ...writable } } as any)
      },
    }
  }
  return storeWith(Object.fromEntries(stateFields) as StateFields)
}

/** 1つのエンティティの1フィールドを購読する。その値が変わったときだけ再レンダリングする。 */
export const useField = <T, Key>(field: ReadableField<T, Key>, key: Key): T => {
  return useStore(field.store(key))
}
```

- **依存配列は書かない。** `count` の計算中に `status` を読むと、その signal が依存先として記録される。以後は、それが変わったときに再計算する。
- **計算結果が同じなら、その先は再計算しない。** 件数が変わっても `state` が「進行中」のままなら、親の `columns` は再計算されない。比較は Zustand の `shallow` で行う。
- **更新はバッチ処理する。** 子を持つタスクの `state` を更新して、末端のタスクが100件変わっても、購読側への通知と保存は、全部の更新が終わってからまとめて行う。
- **コンポーネントが購読する signal は、Zustand の store として公開する。** `useField` は、1つの値だけを持つ store を `useStore` で読む。

パーツが `Needs` に書くフィールドの型は、3種類です。

| 型 | できること | 例 |
| --- | --- | --- |
| `ReadableField` | 読み取り・購読 | `title` `count` `columns` |
| `WritableField` | 上に加えて、更新 | `state` |
| `StateField` | 上に加えて、値から `id` の配列を引く（`idsBy`） | `parentId.idsBy` で子の `id`、`picked.idsBy` で選択中の `id` を引く |

## パーツ群

6種類です。001・002 にあった `branch-rows`（ツリーを行の配列に変換する派生状態）は、`BranchList` が子を読んで再帰的にレンダリングするので、不要になりました。

| パーツ | 読むフィールド | 定義・更新するフィールド |
| --- | --- | --- |
| `count-below` 子孫の件数 | `parentId` `status` | `count` を定義する |
| `branch-state` 子を持つタスクの状態 | `parentId` `status` `count` | `state` を定義する。setter は `status` を更新する |
| `status-columns` ボードの列 | `parentId` `state` | `columns` を定義する |
| `saved-fields` 永続化 | （更新された値） | なし |
| `BranchList` サマリーのツリー | `parentId` `title` `count` `picked` | `picked` を更新する |
| `Board` 列とカード | `parentId` `title` `count` `state` `columns` `picked` | `state` を更新する |

派生フィールドの名前は、パーツではなく組み立てが決めます。

### 非UI のパーツ

**`parts/count-below.ts`**

```ts
import type { ReadableField, StateField } from '../library/entity-store'

type Status = 'todo' | 'doing' | 'done'
type Count = { todo: number; doing: number; done: number }
type Needs = { parentId: StateField<string | null>; status: ReadableField<Status> }

/** 子孫のうち、末端のタスクの件数を status ごとに数える。直接の子の count を合計する。 */
export const countBelow = ({ parentId, status }: Needs, self: (id: string) => Count) => {
  const get = (id: string): Count => {
    const children = parentId.idsBy.get(id)
    const count = { todo: 0, doing: 0, done: 0 }
    if (children.length === 0) count[status.get(id)] = 1
    for (const child of children.map(self)) for (const s of ['todo', 'doing', 'done'] as const) count[s] += child[s]
    return count
  }
  return { get }
}
```

`self` は、このフィールド自身の getter です。子の `count` を読むのに使います。

**`parts/branch-state.ts`**

```ts
import type { ReadableField, WritableField, StateField } from '../library/entity-store'

type Status = 'todo' | 'doing' | 'done'
type Count = { todo: number; doing: number; done: number }
type Needs = { parentId: StateField<string | null>; status: WritableField<Status>; count: ReadableField<Count> }

/** 子を持つタスクにも使える状態。get は count から導出し、set は末端のタスクの status を更新する。 */
export const branchState = ({ parentId, status, count }: Needs) => {
  const get = (id: string): Status => {
    const { todo, doing, done } = count.get(id)
    if (todo + doing === 0) return 'done'
    return doing + done === 0 ? 'todo' : 'doing'
  }
  const leavesOf = (id: string): string[] => {
    const children = parentId.idsBy.get(id)
    return children.length === 0 ? [id] : children.flatMap(leavesOf)
  }
  const set = (id: string, to: Status) => {
    // 子を持つタスクを「進行中」にしても、完了済みの末端のタスクは戻さない
    const keepDone = to === 'doing' && get(id) !== 'done'
    for (const leaf of leavesOf(id)) if (!(keepDone && status.get(leaf) === 'done')) status.set(leaf, to)
  }
  return { get, set }
}
```

**`parts/status-columns.ts`**

```ts
import type { ReadableField, StateField } from '../library/entity-store'

type Status = 'todo' | 'doing' | 'done'
type Needs = { parentId: StateField<string | null>; state: ReadableField<Status> }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

/** 直接の子の id を、state ごとの列にグループ化する。 */
export const statusColumns = ({ parentId, state }: Needs) => {
  const get = (id: string) => {
    const byState = Map.groupBy(parentId.idsBy.get(id), (child) => state.get(child))
    return (['todo', 'doing', 'done'] as const).map((to) => ({ id: to, label: LABELS[to], cards: byState.get(to) ?? [] }))
  }
  return { get }
}
```

**`parts/saved-fields.ts`**

```ts
type Needs = { key: string; storage: Pick<Storage, 'getItem' | 'setItem'> }

/** 更新された値だけを、タスクの id とフィールドの組ごとに1キーで保存する。 */
export const savedFields = ({ key, storage }: Needs) => {
  const keyOf = (name: string, id: string) => `${key}/${name}/${id}`
  return {
    load: (name: string, id: string, initial: unknown) => {
      const text = storage.getItem(keyOf(name, id))
      return text === null ? initial : JSON.parse(text)
    },
    save: (name: string, id: string, value: unknown) => storage.setItem(keyOf(name, id), JSON.stringify(value)),
  }
}
```

### UI のパーツ

**`parts/BranchList.tsx`**

```tsx
import { useField, type ReadableField, type StateField } from '../library/entity-store'

type Needs = {
  parentId: StateField<string | null>
  title: ReadableField<string>
  count: ReadableField<{ todo: number; doing: number; done: number }>
  picked: StateField<boolean>
}

const Branch = ({ fields, id, depth }: { fields: Needs; id: string; depth: number }) => {
  const children = useField(fields.parentId.idsBy, id)
  const title = useField(fields.title, id)
  const { todo, doing, done } = useField(fields.count, id)
  const picked = useField(fields.picked, id)
  const pick = () => {
    for (const previous of fields.picked.idsBy.get(true)) fields.picked.set(previous, false)
    fields.picked.set(id, true)
  }
  if (children.length === 0) return null
  return (
    <>
      <button
        aria-pressed={picked}
        onClick={pick}
        style={{ display: 'block', width: '100%', textAlign: 'left', paddingLeft: 8 + depth * 16 }}
      >
        {title} {done} / {todo + doing + done}
      </button>
      {children.map((child) => (
        <Branch key={child} fields={fields} id={child} depth={depth + 1} />
      ))}
    </>
  )
}

export const BranchList = ({ fields }: { fields: Needs }) => {
  const top = useField(fields.parentId.idsBy, null)
  return (
    <nav aria-label="上位のタスク">
      {top.map((id) => (
        <Branch key={id} fields={fields} id={id} depth={0} />
      ))}
    </nav>
  )
}
```

**`parts/Board.tsx`**

```tsx
import { memo } from 'react'
import { useField, type ReadableField, type WritableField, type StateField } from '../library/entity-store'

type Status = 'todo' | 'doing' | 'done'
type Needs = {
  parentId: StateField<string | null>
  title: ReadableField<string>
  count: ReadableField<{ todo: number; doing: number; done: number }>
  state: WritableField<Status>
  columns: ReadableField<{ id: Status; label: string; cards: string[] }[]>
  picked: StateField<boolean>
}

const CardView = ({ fields, id, levels }: { fields: Needs; id: string; levels: number }) => {
  const title = useField(fields.title, id)
  const { todo, doing, done } = useField(fields.count, id)
  const state = useField(fields.state, id)
  const hasChildren = useField(fields.parentId.idsBy, id).length > 0
  const columns = useField(fields.columns, id)
  return (
    <article aria-label={title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
      {title} {hasChildren && `${done} / ${todo + doing + done}`}
      <div>
        {columns
          .filter((to) => to.id !== state)
          .map((to) => (
            <button key={to.id} aria-label={`${title}を${to.label}へ`} onClick={() => fields.state.set(id, to.id)}>
              {to.label}へ
            </button>
          ))}
      </div>
      {hasChildren && levels > 1 && <Columns fields={fields} id={id} levels={levels - 1} />}
    </article>
  )
}

/** 同じ列に別のカードが増減したときに再レンダリングしないよう、memo で包む。 */
const Card = memo(CardView)

const Columns = ({ fields, id, levels }: { fields: Needs; id: string; levels: number }) => {
  const columns = useField(fields.columns, id)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8 }}>
      {columns.map((column) => (
        <section key={column.id} aria-label={column.label} style={{ background: '#eef1f5', padding: 8 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>
            {column.label} {column.cards.length}
          </h3>
          {column.cards.map((card) => (
            <Card key={card} fields={fields} id={card} levels={levels} />
          ))}
        </section>
      ))}
    </div>
  )
}

/** 選択中のタスクの子孫を、levels 階層までの入れ子のボードで表示する。 */
export const Board = ({ fields, levels }: { fields: Needs; levels: number }) => {
  return useField(fields.picked.idsBy, true).map((id) => <Columns key={id} fields={fields} id={id} levels={levels} />)
}
```

## 組み立て

**`assemble.tsx`**

```tsx
import { createEntityStore } from './library/entity-store'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchState } from './parts/branch-state'
import { countBelow } from './parts/count-below'
import { savedFields } from './parts/saved-fields'
import { statusColumns } from './parts/status-columns'

type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status; picked: boolean }

export const assemble = (initial: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>) => {
  const { fields } = createEntityStore(initial, savedFields({ key: 'tasks', storage }))
    .derive('count', countBelow)
    .derive('state', branchState)
    .derive('columns', statusColumns)

  const Screen = () => {
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <BranchList fields={fields} />
        <Board fields={fields} levels={2} />
      </div>
    )
  }
  return { Screen, fields }
}
```

`derive` がパーツに渡すのは、それまでに定義したフィールドだけです。`count` より先に `state` を定義しようとすると、型エラーになります。

選択中のタスクも、別の store には置かず、`picked` というフィールドにしました。

動かすための残りのファイルです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 例のデータ。001・002 と同じ、末端のタスクが7件のもの。`picked` だけ追加した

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
  return { id, parentId: above[depth - 1] ?? null, title, status: status ?? 'todo', picked: i === 0 }
})
```

## 確かめたこと

検証したのは、フィールド単位の購読にすると、再レンダリングの範囲とパーツの独立性がどうなるかです。001 と 002 は、タスクの配列を1つの値として扱うので、1件変わるたびに全件の派生状態を再計算し、UI も再レンダリングしていました。

結果は、**末端のタスクを1件更新する速さが、11,020件で 001・002 の3倍あまり**です。子を持つタスクの更新はあまり変わらず、初回レンダリングと選択の切り替えは遅くなりました。

`node scripts/try-approach.mjs approaches/003-shared-table /tmp/try` で、このファイルのコードを取り出し、型の確認・下の9つのテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 001・002 と、速さを比べる

同じ例を3つの案に入れ、ビルドしたものを Chromium で開きました。クリックしてから、React のコミットとブラウザのレイアウトが終わるまでの中央値です（ミリ秒）。順番を逆にして2回測り、2回の値を並べました。測ったのは識別子の名前を直す前のコードで、処理の中身は同じです。

| 件数 | 操作 | 001 | 002 | 003 |
| --- | --- | --- | --- | --- |
| 1,102件 | 内側のカードを1枚動かす | 4.6 / 3.9 | 5.2 / 4.0 | **2.1 / 1.9** |
| 1,102件 | 外側のカード（子を持つタスク）を動かす | 5.7 / 4.2 | 6.7 / 4.7 | 5.1 / 3.9 |
| 1,102件 | サマリーで選択を切り替える | 3.1 / 2.3 | 3.1 / 2.3 | 3.4 / 2.6 |
| 11,020件 | 内側のカードを1枚動かす | 22.8 / 21.8 | 22.5 / 22.2 | **6.2 / 6.9** |
| 11,020件 | 外側のカード（子を持つタスク）を動かす | 24.1 / 24.8 | 24.5 / 25.2 | 19.8 / 19.3 |
| 11,020件 | サマリーで選択を切り替える | 7.6 / 6.7 | 6.1 / 6.2 | 8.6 / 8.4 |

- **末端のタスク1件の更新は速くなった。** CPU を4倍スロットリングすると差が見える。11,020件で、001 が91〜99ミリ秒、002 が102〜109ミリ秒、この案が28〜30ミリ秒だった。
- **子を持つタスクの更新は、あまり変わらない。** 子孫の末端のタスクが全部変わるので、変わった分だけを再計算しても量が多い。
- **初回レンダリングは遅くなった。** 11,020件で、001 が156〜188ミリ秒、002 が156〜164ミリ秒、この案が256〜280ミリ秒。CPU を4倍スロットリングすると、001・002 が0.5〜0.6秒、この案が0.9秒だった。
- **1,102件では、どれも十分に速い。** CPU を4倍スロットリングしても、001 の1件の更新は17〜22ミリ秒だった。速さだけを理由にこの案を選ぶのは、数千件を超えてからでよい。

### そのほか

- **再レンダリングされるのは、更新したタスクとその祖先だけ。** 「入力の確認」を「これから」に動かすと、再レンダリングされたのは5つのタスクの分（動かしたタスク、状態が変わった末端のタスク2件、祖先2件）だけだった。
- **ただし、親のカードが別の列に移ると、入れ子のボードは再マウントされる。** 内側のカードを動かした結果、外側のカードの状態も変わると、隣の内側のカードも再レンダリングされた。
- **React Compiler だけでは足りなかった。** UI のコンポーネントは6つともコンパイルされたが、列のカードの配列が変わると、動いていないカードも再レンダリングされた。カードを React の `memo` で包むと止まった。
- **パーツは独立している。** 6種類のパーツの import は、`react` と `library/entity-store` だけだった。
- **store と型が合わないパーツは、型エラーになる。** 未定義のフィールドを読む・型が違う・同じ名前のフィールドを2回定義する・読み取り専用のフィールドを更新する・型の違う値で更新する、の5つを確かめた。
- **更新の前に確認ダイアログを入れる変更は、001 と同じくらい楽だった。** `state` を包む派生フィールド `asked` を定義し、その setter で確認してから `state` を更新する形にした。既存のファイルで直したのは、組み立ての +4 −2 だけ（001 も +4 −2、002 は既存のパーツも直した）。キャンセルすると、画面も保存した値も変わらなかった。
- **サマリーの削除は、組み立ての2行だけ。** 残りの型の確認が通った。
- **保存も、更新した値だけになった。** サマリーで選択を切り替えてタスクを1件動かすと、`localStorage` に増えたのは3キー（選択を解除したタスクの `picked`、選択したタスクの `picked`、動かしたタスクの `status`）だった。Chromium でリロードしても、選択と件数が復元された。

作りながら分かったこと：

- 001 では、枝を動かすアクション（`move-branch`）と、子を持つタスクの状態の計算が、別々のパーツだった。この案では、getter と setter を持つ1つの派生フィールド `state` にまとまった。
- 選択中のタスクをフィールドにすると、`BranchList` で再レンダリングされるのは、選択を解除した項目と選択した項目だけで済む見込み（数えてはいない）。代わりに「選択できるのは1つだけ」という制約は、更新する側のパーツが守ることになった。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import { example } from './example'
import * as entityStore from './library/entity-store'
import { createEntityStore, type ReadableField, type WritableField } from './library/entity-store'
import { batch, computed, read, signal, storeOf, write } from './library/signal'
import { branchState } from './parts/branch-state'
import { countBelow } from './parts/count-below'

// どのタスクのフィールドが、再レンダリングで読まれたかを記録する
vi.mock('./library/entity-store', { spy: true })
afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const idOf = (title: string) => example.find((t) => t.title === title)!.id
const titleOf = (id: unknown) => example.find((t) => t.id === id)?.title

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(6)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/entity-store)$/.test(x))).toEqual([])
})

test('子を持つカードを動かすと、末端のタスクの status が変わり、サマリーの件数も変わる', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  fireEvent.click(screen.getByRole('button', { name: '古いデータの移行を終わったへ' }))
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(columnOf('取引先の移行')).toBe('終わった')
})

test('内側のボードで動かしても、外側のカードとサマリーが合う', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  fireEvent.click(screen.getByRole('button', { name: '取引先の移行を終わったへ' }))
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 2')
  expect(columnOf('古いデータの移行')).toBe('進行中')
})

test('子を持つタスクを進行中にしても、完了済みの末端のタスクは戻らない', () => {
  const { fields } = assemble(example, memory())
  fields.state.set(idOf('受注の受付'), 'doing')
  expect(fields.count.get(idOf('受注の受付'))).toEqual({ todo: 0, doing: 2, done: 2 })
})

test('選択したタスクでボードが絞り込まれ、再マウント後も復元される。保存するのは更新した値だけ', () => {
  const storage = memory()
  const first = assemble(example, storage)
  render(<first.Screen />)
  fireEvent.click(branch(/^入力の確認/))
  fireEvent.click(screen.getByRole('button', { name: '与信の照合を進行中へ' }))
  cleanup()
  expect([...storage.kept.keys()].sort()).toEqual(
    [`picked/${idOf('受注システムの入れ替え')}`, `picked/${idOf('入力の確認')}`, `status/${idOf('与信の照合')}`].map((k) => `tasks/${k}`).sort(),
  )
  const second = assemble(example, storage)
  render(<second.Screen />)
  expect(branch(/^入力の確認/).getAttribute('aria-pressed')).toBe('true')
  expect(columnOf('与信の照合')).toBe('進行中')
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
})

test('再レンダリングされるのは、更新したタスクとその祖先だけ', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  const useField = vi.mocked(entityStore.useField)
  const drawnBy = (button: string) => {
    useField.mockClear()
    fireEvent.click(screen.getByRole('button', { name: button }))
    return [...new Set(useField.mock.calls.map(([, key]) => titleOf(key)))].sort()
  }
  expect(drawnBy('入力の確認をこれからへ')).toEqual(
    ['受注システムの入れ替え', '受注の受付', '入力の確認', '必須の項目', '在庫との照合'].sort(),
  )
  // 親のカードが別の列に移ると、入れ子のボードは再マウントされる
  expect(drawnBy('受注の移行を進行中へ')).toEqual(
    ['受注システムの入れ替え', '古いデータの移行', '受注の移行', '取引先の移行'].sort(),
  )
})

test('派生フィールドのパーツは、小さい store を1つ作るだけで単体テストできる', () => {
  const tasks = [
    { id: 'a', parentId: null, status: 'todo' as const },
    { id: 'b', parentId: 'a', status: 'done' as const },
    { id: 'c', parentId: 'a', status: 'todo' as const },
  ]
  const { fields } = createEntityStore(tasks, { load: (_field, _id, initial) => initial, save: () => {} }).derive('count', countBelow)
  expect(fields.count.get('a')).toEqual({ todo: 1, doing: 0, done: 1 })
})

test('batch 中の更新は、最後の値で1回だけ通知する。computed の値が変わらなければ、それに依存する computed は再計算しない', () => {
  const n = signal(1)
  const odd = computed(() => read(n) % 2)
  const label = vi.fn(() => (read(odd) ? '奇数' : '偶数'))
  const both = computed(label)
  const seen = vi.fn()
  storeOf(both).subscribe(seen)
  batch(() => {
    write(n, 2)
    write(n, 3)
  })
  expect(label).toHaveBeenCalledTimes(1)
  batch(() => {
    write(n, 5)
    write(n, 6)
  })
  expect(seen.mock.calls).toEqual([['偶数', '奇数']])
})

test('store のフィールドと型が合わないパーツは、型エラーになる', () => {
  const { fields, derive } = createEntityStore(example, { load: (_field, _id, initial) => initial, save: () => {} })
  // @ts-expect-error count フィールドがまだ定義されていない
  void (() => derive('state', branchState))
  // @ts-expect-error title は string で、number ではない
  void (() => derive('long', ({ title }: { title: ReadableField<number> }) => ({ get: (id: string) => title.get(id) > 9 })))
  // @ts-expect-error status は定義済み
  void (() => derive('status', countBelow))
  const counted = derive('count', countBelow)
  // @ts-expect-error count は読み取り専用の派生フィールド
  void (() => counted.derive('x', ({ count }: { count: WritableField<{ done: number }> }) => ({ get: count.get })))
  // @ts-expect-error picked は boolean
  void (() => fields.picked.set('t1', 'yes'))
})
```

## ほかの方式との違い

| 方式 | パーツが知っているもの | この案との違い |
| --- | --- | --- |
| [001 引数と戻り値の型でつなぐ](../001-typed-ports/README.md) | 自分の引数・Props と戻り値だけ | 001 は、タスクの配列をまるごと引数で渡す。引数の名前はパーツごとに自由で、組み立てが対応づける。この案は、フィールド名を全部のパーツでそろえる代わりに、値を受け渡すコードが要らず、フィールド単位で購読できる |
| [002 イベントでつなぐ](../002-event-stream/README.md) | イベントの名前と payload の型 | 002 は、パーツがイベントを購読する。この案は、現在の state を購読する。イベントやアクションの履歴は取れない |
| 1つの Zustand store を、selector で読む | store 全体の型 | selector は、store が更新されるたびに全部実行される。この案は、変わった signal に依存するものだけを計算する。パーツは store 全体の型も知らない |
| Jotai などの atom | import した atom | 依存の追跡は同じ考え方。atom はモジュールとして import するので、パーツが atom の定義に依存する。この案は、フィールドを引数や Props で受け取る |

使い分けの目安です。タスクが数千件を超え、1件ずつの更新が多いならこの案。操作の履歴や通知にイベントを使うなら 002。件数が少なく、データの流れを1つのファイルで読みたいなら 001 が向いています。

## 弱い点とオーナーの指摘

弱い点：

- **エンティティの追加・削除ができない。** タスクの集合は、store を作るときに決まる。タスクを追加・削除するパーツは、いまの共通ライブラリでは作れない。→ A-006（#245）で試す。
- **操作の履歴を取れない。** store が持つのは現在の state だけで、「どのタスクを、いつ動かしたか」というアクションの記録がない。002 で追加した `MoveLog` に当たるパーツは、この案では作っていない。エンティティはタスクだけなので、履歴を入れる別の store が要る見込み。
- **初回レンダリングと、選択の切り替えは遅くなった。** `BranchList` が、子のない末端のタスクの分もコンポーネントを作る（`null` を返す）。これが主な理由という見込みで、確かめてはいない。
- **フィールドの名前と型に、全部のパーツが依存する。** `count` の型を変えると、それを読むパーツを全部直す。001 のように、組み立てで引数の名前を対応づけることはできない。
- **どのパーツが更新したかを、追いにくい。** `status` を更新するパーツは、いくつでも作れる。どれが更新したかは、コードを検索しないと分からない。001・002 にあった、依存関係の図を出す機能もない。
- **共通ライブラリが難しい。** 依存先の追跡と再計算をする `signal.ts` は、001・002 のどのコードよりも読みにくい。バグがあると、古い値が表示されたままになる。
- **「選択できるのは1つだけ」を、store は保証しない。** 別のパーツも `picked` を更新すると、2つ選択されることがある。
- **一度読んだ signal は、破棄されない。** 購読するコンポーネントがアンマウントされた後も、依存先が変わるたびに再計算する。→ A-006（#245）で試す。
- `memo` を付け忘れてもエラーは出ず、再レンダリングが増えるだけ。
- 更新した値だけを保存するので、残りは初期データに頼る。初期データの `id` が変わると、保存した値が別のタスクに付くことがある。
- UI のパーツも、共通ライブラリの `useField` に依存する。001 では、Props だけの Presentational コンポーネントで済んだ。

オーナーの指摘：

- 2026-12-23：「狙い」で、どのようなアーキテクチャかがテックリードに分かるように、俯瞰してポイントだけを書く。→ 全部の案の「狙い」を、構成・状態の持ち方・データフロー・依存の向き・トレードオフの5項目にそろえた。
- 2026-12-23：一覧の説明の意味が分からない。→ 案の名前・説明・コードの識別子を、独自の言い方（「共有の表」「項目」「セル」など）から、正規化した store・フィールド・signal・computed・購読など、React と状態管理ライブラリの用語に直した。フォルダ名はそのまま。
- 2026-12-23：呼び名と用語を、001 と同じように React で使われている表現に直す。→ 直した。
