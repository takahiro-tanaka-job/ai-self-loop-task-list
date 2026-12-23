# 007 正規化した store で、エンティティを追加・削除・移動する

## 狙い

[003](../003-shared-table/README.md) の正規化した store と signals に、エンティティの追加・削除と、使われなくなった computed の破棄を加えたアーキテクチャです（fine-grained reactivity）。

- **構成**：派生フィールドを定義する関数、削除のアクションを返す関数、フィールドを購読する UI コンポーネント、永続化のパーツを、正規化した store の周りに置く
- **状態の持ち方**：全部の state を、1つの正規化した store（`id` × フィールド）に置く。エンティティは実行中に増減する。派生状態は computed signal で、読まれたときに作り、購読されなくなったら破棄する
- **データフロー**：store → `useField` で購読 → UI → フィールドの setter、または `add` / `remove` → store。別の親への移動は、`parentId` の更新として扱う
- **依存の向き**：パーツどうしは import しない。各パーツは、自分が使うフィールドとアクションの名前と型だけに依存する。`assemble.tsx` だけが全体を知る
- **トレードオフ**：表示や集計のパーツを直さずに、追加・削除・移動を足せ、1件の変更は件数が多くても速い。一方、共通ライブラリは 003 のほぼ2倍の長さになり、子孫の多いタスクをまとめて動かすのは遅く、親子関係の整合性は store では保証しない

## 全体の形

```mermaid
flowchart LR
  subgraph V["UI のパーツ"]
    direction TB
    M["BranchList"]
    B["Board"]
    E["TaskEditor"]
  end
  subgraph T["正規化した store（id × フィールドごとに signal）"]
    direction TB
    F["state のフィールド<br/>parentId / title / status / picked"]
    X["インデックス<br/>値 → id の配列"]
    G["派生フィールド（computed）<br/>count / state / columns / parent / destinations"]
    F --> X --> G
    F --> G
  end
  T -->|useField で購読| V
  B -->|"state.set(id, 'done')"| T
  M -->|"picked.set(id, true)"| T
  E -->|"parent.set(id, 移す先)"| T
  E -->|onAdd| A["add"] --> T
  E -->|onRemove| R["remove-branch"] -->|remove| T
  T <-->|"変わった値と id の一覧"| D["saved-fields（localStorage）"]
```

003 と変わったのは、次の4つです。

| | 003 | 007 |
| --- | --- | --- |
| エンティティの集合 | store を作るときに決まる | `add` と `remove` で増減する |
| インデックス（`idsBy`） | 1件変わると、全件から作り直す | 変わった配列だけを差し替える |
| 使われなくなった computed | 残り続け、依存先が変わるたびに stale になる | 1秒後に破棄する。次に読まれたら作り直す |
| 永続化 | 更新した値だけ | 更新した値と、増減した後の `id` の一覧 |

決まりは4つです。はじめの3つは 003 と同じです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/entity-store` と React だけ。
2. パーツは、使うフィールドとアクションの名前と型だけを、自分のファイルの `Needs` 型に書く。
3. 派生状態も、store の派生フィールドとして追加する。
4. 共通ライブラリの `remove` は、渡された `id` だけを消す。子孫も一緒に消すといった、このアプリの決まりはパーツに書く。

## 共通ライブラリ

2ファイル、合わせて330行です（003 は181行）。

**`library/signal.ts`** signal と computed。003 に、使われなくなった computed の破棄（`retire` と `sweep`）を足した

```ts
import type { StoreApi } from 'zustand/vanilla'
import { shallow } from 'zustand/vanilla/shallow'

/** 1つの値。compute があれば、ほかの signal から計算する computed signal。 */
export type Signal<T> = {
  value: T
  compute?: () => T
  /** 値が更新されたときに呼ぶ（永続化に使う）。 */
  onChange?: (value: T) => void
  /** どこからも購読・参照されなくなった後に呼ぶ。signal を持つ Map から外すのに使う。 */
  onIdle?: () => void
  listeners: Set<() => void>
  dependencies: Set<Signal<any>>
  dependents: Set<Signal<any>>
  stale: boolean
  computedAt: number
  changedAt: number
}
export type ReadonlyStore<T> = Pick<StoreApi<T>, 'getState' | 'getInitialState' | 'subscribe'>

/** 購読されなくなってから破棄するまでの時間。すぐに再マウントされたときに、計算し直さないために待つ。 */
const IDLE_MS = 1000

let version = 1
let activeComputed: Signal<any> | undefined
let batchDepth = 0
let pending = new Set<Signal<any>>()
const idle = new Set<Signal<any>>()
let sweeping = false

const node = () => ({
  listeners: new Set<() => void>(),
  dependencies: new Set<Signal<any>>(),
  dependents: new Set<Signal<any>>(),
  computedAt: 0,
  changedAt: 0,
})
type Hooks<T> = Pick<Signal<T>, 'onChange' | 'onIdle'>
export const signal = <T>(value: T, hooks?: Hooks<T>): Signal<T> => ({ ...node(), ...hooks, value, stale: false })
export const computed = <T>(compute: () => T, hooks?: Hooks<T>): Signal<T> => ({
  ...node(),
  ...hooks,
  value: undefined as T,
  compute,
  stale: true,
})

const isUsed = (target: Signal<any>) => target.listeners.size > 0 || target.dependents.size > 0

/** 使われていない signal を、破棄の候補に入れる。 */
export const retire = (target: Signal<any>) => {
  if (isUsed(target)) return
  idle.add(target)
  if (sweeping) return
  sweeping = true
  setTimeout(sweep, IDLE_MS)
}

/** 候補のうち、まだ使われていないものを破棄する。依存先も使われなくなれば、続けて破棄する。 */
const sweep = () => {
  for (const target of idle) {
    idle.delete(target)
    if (isUsed(target)) continue
    for (const dependency of target.dependencies) {
      dependency.dependents.delete(target)
      retire(dependency)
    }
    target.dependencies.clear()
    if (target.compute) Object.assign(target, { stale: true, computedAt: 0 })
    target.onIdle?.()
  }
  sweeping = false
}

/** stale な computed を再計算する。依存先の値がどれも変わっていなければ、計算を省く。 */
const recompute = <T>(target: Signal<T>) => {
  if (!target.stale || !target.compute) return
  const changed = (dependency: Signal<any>) => (recompute(dependency), dependency.changedAt > target.computedAt)
  if (target.computedAt === 0 || [...target.dependencies].some(changed)) {
    const previous = [...target.dependencies]
    for (const dependency of previous) dependency.dependents.delete(target)
    target.dependencies.clear()
    const outer = activeComputed
    activeComputed = target
    try {
      const next = target.compute()
      if (!shallow(next, target.value)) {
        target.value = next
        target.changedAt = version
      }
    } finally {
      activeComputed = outer
      previous.forEach(retire)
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
  } else if (target.compute) retire(target)
  return target.value
}

/** signal を、Zustand の useStore で読める形にする。破棄された後でも読めるように、signal は毎回 find で引く。 */
export const storeOf = <T>(find: () => Signal<T>): ReadonlyStore<T> => {
  const getState = () => read(find())
  return {
    getState,
    getInitialState: getState,
    subscribe: (listener) => {
      const target = find()
      let previous = read(target)
      const notify = () => {
        const [next, last] = [read(target), previous]
        previous = next
        if (!Object.is(next, last)) listener(next, last)
      }
      target.listeners.add(notify)
      return () => {
        target.listeners.delete(notify)
        retire(target)
      }
    },
  }
}

const invalidate = (target: Signal<any>) => {
  pending.add(target)
  for (const dependent of target.dependents) {
    if (dependent.stale) continue
    dependent.stale = true
    invalidate(dependent)
  }
}

/** 値を更新する。batch の中で呼ぶ。 */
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
      for (const target of targets) for (const notify of [...target.listeners]) notify()
      for (const target of targets) target.onChange?.(target.value)
    }
  }
}
```

**`library/entity-store.ts`** 正規化した store。003 に、`add`・`remove` と、差分で更新するインデックスを足した

```ts
import { useStore } from 'zustand'
import { batch, computed, read, retire, signal, storeOf, write, type ReadonlyStore, type Signal } from './signal'

/** 読み取り専用のフィールド。キー（ふつうはエンティティの id）ごとに、値と store を返す。 */
export type ReadableField<T, Key = string> = { get: (key: Key) => T; store: (key: Key) => ReadonlyStore<T> }
/** 更新もできるフィールド。 */
export type WritableField<T> = ReadableField<T> & { set: (id: string, value: T) => void }
/** エンティティがもともと持つフィールド。idsBy は、値から id の配列を引くインデックス。 */
export type StateField<T> = WritableField<T> & { idsBy: ReadableField<string[], T> }

/** 派生フィールドの定義。set があれば、書き込みをほかのフィールドの更新に変換する。 */
type Definition = { get: (id: string) => any; set?: (id: string, value: any) => void }
type DerivedField<D extends Definition> = D extends { set: (id: string, value: any) => void }
  ? WritableField<ReturnType<D['get']>>
  : ReadableField<ReturnType<D['get']>>

type EntityStore<Entity, Fields> = {
  fields: Fields
  /** エンティティを、最後に追加する。 */
  add: (entity: Entity) => void
  /** エンティティをまとめて削除する。 */
  remove: (ids: string[]) => void
  /** 派生フィールドを追加する。define には、定義済みのフィールドと、このフィールド自身の getter を渡す。 */
  derive: <N extends string, D extends Definition>(
    name: N extends keyof Fields ? `定義済みのフィールド：${N}` : N,
    define: (fields: Fields, self: (id: string) => ReturnType<D['get']>) => D,
  ) => EntityStore<Entity, Fields & Record<N, DerivedField<D>>>
}

type Persistence = {
  load: <E extends { id: string }>(initial: E[]) => E[]
  save: (field: string, id: string, value: unknown) => void
  remove: (field: string, id: string) => void
  /** エンティティが増減したときに、残っている id を全部保存する。 */
  saveIds: (ids: string[]) => void
}

const fieldOf = <T, Key>(signalOf: (key: Key) => Signal<T>): ReadableField<T, Key> => ({
  get: (key) => read(signalOf(key)),
  store: (key) => storeOf(() => signalOf(key)),
})

/** 派生フィールド。キーごとの computed を、読まれたときに作り、使われなくなったら捨てる。 */
const derivedField = <T>(get: (id: string) => T): ReadableField<T> => {
  const signals = new Map<string, Signal<T>>()
  return fieldOf((id) => {
    const target = signals.get(id) ?? computed(() => get(id), { onIdle: () => signals.delete(id) })
    signals.set(id, target)
    return target
  })
}

/** 値ごとの id の配列。更新のたびに作り直さず、変わった配列だけを差し替える。 */
const createIndex = <T>(groups: Map<T, string[]>, order: Map<string, number>) => {
  const lists = new Map<T, Signal<string[]>>()
  const listOf = (value: T) => {
    const found = lists.get(value)
    if (found) return found
    const onIdle = () => list.value.length === 0 && lists.delete(value)
    const list: Signal<string[]> = signal(groups.get(value) ?? [], { onIdle })
    lists.set(value, list)
    return list
  }
  for (const value of groups.keys()) listOf(value)
  groups = new Map()
  return {
    listOf,
    insert: (id: string, value: T) => {
      const list = listOf(value)
      write(list, [...list.value, id].sort((a, b) => order.get(a)! - order.get(b)!))
    },
    take: (ids: Set<string>, value: T) => {
      const list = listOf(value)
      write(list, list.value.filter((id) => !ids.has(id)))
      retire(list)
    },
  }
}

/** order は、いまあるエンティティの id と、追加した順番。 */
const stateField = <T>(name: string, order: Map<string, number>, persistence: Persistence) => {
  const signals = new Map<string, Signal<T>>()
  const signalOf = (id: string) => {
    const target = signals.get(id)
    if (!target) throw new Error(`エンティティがない：${id}`)
    return target
  }
  let index: ReturnType<typeof createIndex<T>> | undefined
  const indexOf = () =>
    (index ??= createIndex(Map.groupBy(order.keys(), (id) => signalOf(id).value), order))

  const field: StateField<T> = {
    ...fieldOf(signalOf),
    set: (id, value) =>
      batch(() => {
        const target = signalOf(id)
        if (!order.has(id) || Object.is(target.value, value)) return
        index?.take(new Set([id]), target.value)
        index?.insert(id, value)
        write(target, value)
      }),
    idsBy: fieldOf((value: T) => indexOf().listOf(value)),
  }
  const add = (id: string, value: T) => {
    const onChange = (next: T) => order.has(id) && persistence.save(name, id, next)
    // 削除した後も、表示中のコンポーネントがアンマウントされるまでは、最後の値を読める
    const onIdle = () => order.has(id) || signals.delete(id)
    signals.set(id, signal(value, { onChange, onIdle }))
    index?.insert(id, value)
  }
  /** order から外した後に呼ぶ。 */
  const remove = (ids: Set<string>) => {
    if (index) for (const value of new Set([...ids].map((id) => signalOf(id).value))) index.take(ids, value)
    for (const id of ids) {
      persistence.remove(name, id)
      retire(signalOf(id))
    }
  }
  return { name, field, add, remove }
}

export const createEntityStore = <Entity extends { id: string }>(initial: Entity[], persistence: Persistence) => {
  type Name = Exclude<keyof Entity, 'id'> & string
  type StateFields = { [K in Name]: StateField<Entity[K]> }
  const loaded = persistence.load(initial)
  const order = new Map(loaded.map(({ id }, i) => [id, i]))
  let last = loaded.length
  const names = Object.keys(initial[0]!).filter((name) => name !== 'id') as Name[]
  const states = names.map((name) => stateField<Entity[Name]>(name, order, persistence))
  for (const entity of loaded) for (const state of states) state.add(entity.id, entity[state.name as Name])

  const add = (entity: Entity) => {
    if (order.has(entity.id)) throw new Error(`同じ id のエンティティがある：${entity.id}`)
    batch(() => {
      order.set(entity.id, last++)
      for (const state of states) {
        state.add(entity.id, entity[state.name as Name])
        persistence.save(state.name, entity.id, entity[state.name as Name])
      }
    })
    persistence.saveIds([...order.keys()])
  }
  const remove = (ids: string[]) => {
    const existing = new Set(ids.filter((id) => order.delete(id)))
    batch(() => states.forEach((state) => state.remove(existing)))
    persistence.saveIds([...order.keys()])
  }

  const storeWith = <Fields>(fields: Fields): EntityStore<Entity, Fields> => ({
    fields,
    add,
    remove,
    derive: (name, define) => {
      const { get, set } = define(fields, (id) => derived.get(id))
      const derived: ReadableField<any> = derivedField(get)
      const writable = set && { set: (id: string, value: unknown) => batch(() => set(id, value)) }
      return storeWith({ ...fields, [name]: { ...derived, ...writable } } as any)
    },
  })
  return storeWith(Object.fromEntries(states.map(({ name, field }) => [name, field])) as unknown as StateFields)
}

/** 1つのエンティティの1フィールドを購読する。その値が変わったときだけ再レンダリングする。 */
export const useField = <T, Key>(field: ReadableField<T, Key>, key: Key): T => {
  return useStore(field.store(key))
}
```

- **破棄しても、購読側は気づかない。** `useField` が受け取る store は、signal そのものを持たず、読むたびに `id` から引く。破棄された後に読まれたら、computed を作り直す。
- **破棄は連鎖する。** 上位のタスクの `count` を破棄すると、それだけが参照していた子の `count` も破棄される。
- **削除したエンティティの値は、購読されている間は読める。** 削除した直後は、そのカードのコンポーネントがまだマウントされている。値を先に消すと、アンマウントされる前に読もうとしてエラーになる。インデックスからは、すぐに外す。
- **`idsBy` の並びは、エンティティを追加した順。** 別の親へ移しても、リロードしても、同じ順番になる。

## パーツ群

10種類です。そのうち **5種類は、003 のコードを1文字も直していません**。

| パーツ | 003 との違い | 読むもの | 定義・更新するもの |
| --- | --- | --- | --- |
| `count-below` | 同じ | `parentId` `status` | `count` を定義する |
| `branch-state` | 同じ | `parentId` `status` `count` | `state` を定義する。setter は `status` を更新する |
| `status-columns` | 同じ | `parentId` `state` | `columns` を定義する |
| `BranchList` | 同じ | `parentId` `title` `count` `picked` | `picked` を更新する |
| `Board` | 同じ | `parentId` `title` `count` `state` `columns` `picked` | `state` を更新する |
| `saved-fields` | 直した | （更新された値） | なし |
| `task-parent` | 追加 | `parentId` | `parent` を定義する。setter は `parentId` を更新する |
| `destinations` | 追加 | `parentId` | `destinations` を定義する |
| `remove-branch` | 追加 | `parentId` `picked` | `picked` を更新し、`remove` を呼ぶ |
| `TaskEditor` | 追加 | `parentId` `title` `picked` `destinations` | `parent` を更新し、`onAdd` と `onRemove` を呼ぶ |

### 追加したパーツと、直したパーツ

**`parts/task-parent.ts`**

```ts
import type { StateField } from '../library/entity-store'

type Needs = { parentId: StateField<string | null> }

/** 親の id。set は、自分や自分の子孫の下へ移す更新を無視する（親子関係が循環するため）。 */
export const taskParent = ({ parentId }: Needs) => {
  const isInside = (id: string | null, top: string): boolean =>
    id !== null && (id === top || isInside(parentId.get(id), top))
  const set = (id: string, to: string | null) => {
    if (!isInside(to, id)) parentId.set(id, to)
  }
  return { get: parentId.get, set }
}
```

**`parts/destinations.ts`**

```ts
import type { StateField } from '../library/entity-store'

type Needs = { parentId: StateField<string | null> }

/** 移せる先の id。子を持つタスクのうち、自分・自分の子孫・いまの親を除く。null は最上位。 */
export const destinations = ({ parentId }: Needs) => {
  const get = (id: string) => {
    const branchesFrom = (parent: string | null): (string | null)[] => {
      const children = parentId.idsBy.get(parent)
      return children.length === 0 ? [] : [parent, ...children.filter((child) => child !== id).flatMap(branchesFrom)]
    }
    return branchesFrom(null).filter((to) => to !== parentId.get(id))
  }
  return { get }
}
```

**`parts/remove-branch.ts`**

```ts
import type { StateField } from '../library/entity-store'

type Needs = {
  parentId: StateField<string | null>
  picked: StateField<boolean>
  remove: (ids: string[]) => void
}

/** タスクを、子孫ごと削除する。選択中のタスクも消えるなら、先に親を選択する。 */
export const removeBranch = ({ parentId, picked, remove }: Needs) => {
  const branchOf = (id: string): string[] => [id, ...parentId.idsBy.get(id).flatMap(branchOf)]
  return (id: string) => {
    const ids = branchOf(id)
    const parent = parentId.get(id)
    if (parent !== null && ids.some(picked.get)) picked.set(parent, true)
    remove(ids)
  }
}
```

**`parts/TaskEditor.tsx`**

```tsx
import { useState } from 'react'
import { useField, type ReadableField, type StateField, type WritableField } from '../library/entity-store'

type Needs = {
  parentId: StateField<string | null>
  title: ReadableField<string>
  picked: StateField<boolean>
  parent: WritableField<string | null>
  destinations: ReadableField<(string | null)[]>
}
type Actions = { onAdd: (parentId: string | null, title: string) => void; onRemove: (id: string) => void }

const TitleOption = ({ fields, id }: { fields: Needs; id: string }) => {
  return <option value={id}>{useField(fields.title, id)}</option>
}

const AddForm = ({ onAdd }: { onAdd: (title: string) => void }) => {
  const [title, setTitle] = useState('')
  const submit = () => {
    if (title.trim() === '') return
    onAdd(title.trim())
    setTitle('')
  }
  return (
    <form action={submit}>
      <input aria-label="追加するタスクの名前" value={title} onChange={(e) => setTitle(e.target.value)} />
      <button>下に追加</button>
    </form>
  )
}

/** 開いている間だけ、移せる先を購読する。 */
const MoveForm = ({ fields, id, onClose }: { fields: Needs; id: string; onClose: () => void }) => {
  const [to, setTo] = useState('')
  const move = () => {
    fields.parent.set(id, to === 'top' ? null : to)
    onClose()
  }
  return (
    <>
      <select aria-label="移す先" value={to} onChange={(e) => setTo(e.target.value)}>
        <option value="">選んでください</option>
        {useField(fields.destinations, id).map((branch) =>
          branch === null ? (
            <option key="top" value="top">
              最上位
            </option>
          ) : (
            <TitleOption key={branch} fields={fields} id={branch} />
          ),
        )}
      </select>
      <button disabled={to === ''} onClick={move}>
        ここへ移す
      </button>
      <button onClick={onClose}>やめる</button>
    </>
  )
}

const Editor = ({ fields, id, onAdd, onRemove }: { fields: Needs; id: string } & Actions) => {
  const children = useField(fields.parentId.idsBy, id)
  const [chosen, setChosen] = useState(id)
  const [moving, setMoving] = useState(false)
  // 選んだタスクが、移動や削除でここからなくなったら、選択中の枝に戻す
  const target = children.includes(chosen) ? chosen : id
  const choose = (next: string) => {
    setChosen(next)
    setMoving(false)
  }
  return (
    <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
      <select aria-label="編集するタスク" value={target} onChange={(e) => choose(e.target.value)}>
        {[id, ...children].map((task) => (
          <TitleOption key={task} fields={fields} id={task} />
        ))}
      </select>
      <AddForm onAdd={(title) => onAdd(target, title)} />
      {moving ? (
        <MoveForm key={target} fields={fields} id={target} onClose={() => setMoving(false)} />
      ) : (
        <button onClick={() => setMoving(true)}>別の親へ移す</button>
      )}
      <button onClick={() => onRemove(target)}>子孫ごと削除</button>
    </div>
  )
}

/** 選択中の枝と、その直接の子を、追加・移動・削除する。選択中の枝がなければ、最上位に追加する。 */
export const TaskEditor = ({ fields, onAdd, onRemove }: { fields: Needs } & Actions) => {
  const [id] = useField(fields.picked.idsBy, true)
  if (id === undefined) return <AddForm onAdd={(title) => onAdd(null, title)} />
  return <Editor key={id} fields={fields} id={id} onAdd={onAdd} onRemove={onRemove} />
}
```

**`parts/saved-fields.ts`** 増減に合わせて `load` を直し、`remove` と `saveIds` を足した

```ts
type Needs = { key: string; storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> }

/** 更新された値を、タスクの id とフィールドの組ごとに1キーで保存する。増減したときは、id の一覧も保存する。 */
export const savedFields = ({ key, storage }: Needs) => {
  const keyOf = (name: string, id: string) => `${key}/${name}/${id}`
  return {
    load: <E extends { id: string }>(initial: E[]): E[] => {
      const byId = new Map(initial.map((entity) => [entity.id, entity]))
      const names = Object.keys(initial[0]!).filter((name) => name !== 'id')
      const savedIds = storage.getItem(`${key}/ids`)
      const ids: string[] = savedIds === null ? [...byId.keys()] : JSON.parse(savedIds)
      return ids.map((id) => {
        const saved = names.flatMap((name) => {
          const text = storage.getItem(keyOf(name, id))
          return text === null ? [] : [[name, JSON.parse(text)]]
        })
        return { ...byId.get(id), id, ...Object.fromEntries(saved) }
      })
    },
    save: (name: string, id: string, value: unknown) => storage.setItem(keyOf(name, id), JSON.stringify(value)),
    remove: (name: string, id: string) => storage.removeItem(keyOf(name, id)),
    saveIds: (ids: string[]) => storage.setItem(`${key}/ids`, JSON.stringify(ids)),
  }
}
```

### 003 と同じパーツ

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
import { destinations } from './parts/destinations'
import { removeBranch } from './parts/remove-branch'
import { savedFields } from './parts/saved-fields'
import { statusColumns } from './parts/status-columns'
import { TaskEditor } from './parts/TaskEditor'
import { taskParent } from './parts/task-parent'

type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status; picked: boolean }

export const assemble = (initial: Task[], storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) => {
  const { fields, add, remove } = createEntityStore(initial, savedFields({ key: 'tasks', storage }))
    .derive('count', countBelow)
    .derive('state', branchState)
    .derive('columns', statusColumns)
    .derive('parent', taskParent)
    .derive('destinations', destinations)
  const addTask = (parentId: string | null, title: string) =>
    add({ id: crypto.randomUUID(), parentId, title, status: 'todo', picked: false })
  const removeTask = removeBranch({ ...fields, remove })

  const Screen = () => {
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <BranchList fields={fields} />
        <div>
          <TaskEditor fields={fields} onAdd={addTask} onRemove={removeTask} />
          <Board fields={fields} levels={2} />
        </div>
      </div>
    )
  }
  return { Screen, fields, addTask, removeTask }
}
```

003 の組み立てに足したのは、派生フィールド2つ（`parent` と `destinations`）、アクション2つ（`addTask` と `removeTask`）、`TaskEditor` です。新しいタスクの `id` と最初の `status` は、ここで決めます。

動かすための残りのファイルです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 例のデータ。003 と同じもの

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

検証したのは、003 の store にエンティティの追加・削除と親の変更を入れても、ほかのパーツを直さずに、件数・ボード・保存が合うかです。結果は、**合いました。003 の派生フィールド3つと、`BranchList`・`Board` は、1文字も直していません**（003 の `README.md` から取り出したファイルと比べて、同じでした）。

`node scripts/try-approach.mjs approaches/007-entity-lifecycle /tmp/try` で、このファイルのコードを取り出し、型の確認・下の11のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 001・003 と、速さを比べる

枝ごとに深さと件数が違う例を、1,102件（子を持つタスクは331件）と11,020件（同じく3,326件）で作り、ビルドしたものを Chromium で開きました。クリックしてからレイアウトが終わるまでの中央値です（ミリ秒）。案の順番を逆にして2回測り、2回の値を並べました。例のデータが違うので、003 の表の数字とは比べられません。

| 件数 | 操作 | 001 | 003 | 007 |
| --- | --- | --- | --- | --- |
| 1,102件 | 初回レンダリング | 61 / 50 | 71 / 81 | 98 / 79 |
| 1,102件 | 内側のカードを1枚動かす | 4.2 / 4.0 | 2.3 / 2.4 | 2.5 / 2.7 |
| 1,102件 | 外側のカード（子を持つタスク）を動かす | 4.7 / 4.3 | 8.6 / 8.7 | 10.2 / 9.1 |
| 1,102件 | サマリーで選択を切り替える | 5.4 / 4.5 | 5.0 / 4.6 | 6.2 / 5.4 |
| 11,020件 | 初回レンダリング | 150 / 121 | 358 / 254 | 338 / 431 |
| 11,020件 | 内側のカードを1枚動かす | 22.3 / 20.7 | 11.5 / 9.6 | 11.6 / 11.0 |
| 11,020件 | 外側のカード（子を持つタスク）を動かす | 22.1 / 20.9 | 69.7 / 53.3 | **184.3 / 82.8** |
| 11,020件 | サマリーで選択を切り替える | 9.4 / 8.4 | 10.3 / 8.0 | **6.4 / 6.1** |

追加・移動・削除は、001 と 003 にはない操作です。

| 007 の操作 | 1,102件 | 11,020件 |
| --- | --- | --- |
| 選択中の枝に、タスクを1件追加する | 3.3 / 3.1 | 8.9 / 12.0 |
| 移す先の一覧を開く | 1.4 / 1.3 | 2.7 / 2.8 |
| タスクを1件、別の親へ移す | 3.8 / 3.8 | 23.1 / 21.6 |
| タスクを1件削除する | 2.5 / 2.7 | 7.3 / 6.5 |
| 大きい枝を子孫ごと削除する（1回だけ測った。末端のタスクが248件と2,521件） | 9.8 / 8.5 | 68.0 / 61.9 |

- **1件の更新は、003 の速さをほぼ保った。** 11,020件で、内側のカードを1枚動かすのは 001 の半分ほどの時間だった。
- **選択の切り替えは、11,020件で 003 より速くなった。** 003 は、選択が変わるたびに `picked` のインデックスを全件から作り直していた。
- **子を持つタスクをまとめて動かすのは、001 より遅い。** この例では、003 もこの案も 001 に負けた。11,020件では数倍かかり、1回は184ミリ秒と大きくぶれた。末端のタスクの `status` を1件ずつ更新し、1件ずつ保存していることが理由という見込みで、内訳は測っていない。
- **メモリは 001 の6倍ほど使う。** 11,020件を開いて、上の操作をした後の JavaScript ヒープは、001 が14MB、003 が82MB、この案が85MBだった。エンティティ × フィールドの数だけ signal を作るため。

### computed の破棄

- **購読をやめて1秒たつと、依存関係が外れ、再計算されなくなった。** もう一度マウントすると、その間の変更も入った値が出た。
- **枝を順に149回選んで元に戻すと、11,020件で、003 はヒープが0.6MB増え、この案は増えなかった**（GC の後に測定）。増え方は小さい。サマリーが全部のタスクの件数を購読し続けるので、破棄されるのは、閉じた枝の `state` と `columns` だけだから。

### 再レンダリングの範囲

- **追加と移動で再レンダリングされるのは、関係するタスクとその祖先、それに「子が増減した親の直接の子」だった。** 最初に決めた受け入れ条件（関係するタスクとその祖先だけ）は、満たせなかった。`BranchList` の `Branch` が `memo` で包まれていないので、子の配列が変わると、兄弟も再レンダリングされる。
- **`Branch` を `memo` で包むと、追加では兄弟が再レンダリングされなくなった**（別に試して確かめた）。003 のパーツを直さないことを優先し、上のコードには入れていない。

### そのほか

- **パーツは独立している。** 10種類のパーツの import は、`react` と `library/entity-store` だけだった。
- **Chromium でも動いた。** タスクを追加し、その下にさらに追加し、別の枝を子孫ごとそこへ移した。サマリーの件数とボードが合い、リロードしても同じ件数だった。
- **移す先に、自分と自分の子孫は出ない。** `parent.set` を直接呼んでも、循環する更新は無視された。
- **削除すると、保存した値も消える。** 削除したタスクのキーは、`localStorage` に残らなかった。

作りながら分かったこと：

- 最初は、削除を1件ずつインデックスに反映していた。11,020件で大きい枝を削除すると359〜428ミリ秒かかった。まとめて1回で反映するように直すと、61〜76ミリ秒になった。
- 移す先の一覧（`destinations`）は、親子関係の全体を読む。開いている間だけ購読する形にしたので、閉じていれば、追加や移動のたびに計算し直さない。破棄があるからできる形で、003 の store では、一度開くと残り続ける。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
  return {
    kept,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  }
}
/** 使われなくなった signal が破棄されるまで待つ。 */
const swept = () => new Promise((done) => setTimeout(done, 1100))
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const choose = (label: string, option: string) => {
  const select = screen.getByLabelText<HTMLSelectElement>(label)
  fireEvent.change(select, { target: { value: [...select.options].find((o) => o.text === option)!.value } })
}
const optionsOf = (label: string) => [...screen.getByLabelText<HTMLSelectElement>(label).options].map((o) => o.text)
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const branches = () => within(screen.getByRole('navigation')).getAllByRole('button').map((b) => b.textContent)
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const idOf = (title: string) => example.find((t) => t.title === title)!.id
const titleOf = (id: unknown) => example.find((t) => t.id === id)?.title ?? '追加したタスク'

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(10)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/entity-store)$/.test(x))).toEqual([])
})

test('子を持つカードを動かすと、末端のタスクの status が変わり、サマリーの件数も変わる', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  click('古いデータの移行を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(columnOf('取引先の移行')).toBe('終わった')
})

test('タスクを追加すると、件数とボードに入る。末端のタスクの下に追加すると、サマリーにも出る', async () => {
  const storage = memory()
  const first = assemble(example, storage)
  render(<first.Screen />)
  const add = async (title: string) => {
    fireEvent.change(screen.getByLabelText('追加するタスクの名前'), { target: { value: title } })
    click('下に追加')
    await screen.findByRole('article', { name: title })
  }
  await add('並行稼働')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 8')
  expect(columnOf('並行稼働')).toBe('これから')
  choose('編集するタスク', '並行稼働')
  await add('結果の突き合わせ')
  expect(branch(/^並行稼働/).textContent).toBe('並行稼働 0 / 1')
  click('結果の突き合わせを終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 3 / 8')

  const before = branches()
  cleanup()
  const second = assemble(example, storage)
  render(<second.Screen />)
  expect(branches()).toEqual(before)
  expect(columnOf('結果の突き合わせ')).toBe('終わった')
})

test('枝を別の親へ移すと、両方の親の件数が変わる。自分と子孫の下へは移せない', () => {
  const storage = memory()
  const first = assemble(example, storage)
  render(<first.Screen />)
  fireEvent.click(branch(/^受注の受付/))
  choose('編集するタスク', '入力の確認')
  click('別の親へ移す')
  expect(optionsOf('移す先')).toEqual(['選んでください', '最上位', '受注システムの入れ替え', '古いデータの移行'])
  choose('移す先', '古いデータの移行')
  click('ここへ移す')
  const moved = [
    '受注システムの入れ替え 2 / 7',
    '受注の受付 1 / 1',
    '古いデータの移行 1 / 5',
    '入力の確認 1 / 3',
  ]
  expect(branches()).toEqual(moved)

  first.fields.parent.set(idOf('古いデータの移行'), idOf('入力の確認'))
  first.fields.parent.set(idOf('古いデータの移行'), idOf('古いデータの移行'))
  expect(first.fields.parentId.get(idOf('古いデータの移行'))).toBe(idOf('受注システムの入れ替え'))
  cleanup()
  const second = assemble(example, storage)
  render(<second.Screen />)
  expect(branches()).toEqual(moved)
})

test('枝を削除すると、子孫と、保存した値も消える。選択中の枝を削除すると、親が選択される', () => {
  const storage = memory()
  const first = assemble(example, storage)
  render(<first.Screen />)
  fireEvent.click(branch(/^入力の確認/))
  click('与信の照合を進行中へ')
  click('子孫ごと削除')
  expect(branches()).toEqual(['受注システムの入れ替え 1 / 4', '受注の受付 1 / 1', '古いデータの移行 0 / 2'])
  expect(branch(/^受注の受付/).getAttribute('aria-pressed')).toBe('true')
  const removed = ['入力の確認', '必須の項目', '在庫との照合', '与信の照合'].map(idOf)
  expect([...storage.kept.keys()].filter((key) => removed.some((id) => key.endsWith(`/${id}`)))).toEqual([])
  cleanup()
  const second = assemble(example, storage)
  render(<second.Screen />)
  expect(branches()).toEqual(['受注システムの入れ替え 1 / 4', '受注の受付 1 / 1', '古いデータの移行 0 / 2'])
})

test('全部削除しても、最上位から作り直せる', async () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  click('子孫ごと削除')
  expect(within(screen.getByRole('navigation')).queryAllByRole('button')).toEqual([])
  for (const title of ['次の開発', '要件の整理']) {
    fireEvent.change(screen.getByLabelText('追加するタスクの名前'), { target: { value: title } })
    click('下に追加')
    await vi.waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('追加するタスクの名前').value).toBe(''))
  }
})

test('追加と移動で再レンダリングされるのは、関係するタスクとその祖先、子が増減した親の直接の子だけ', () => {
  const { Screen, fields, addTask } = assemble(example, memory())
  render(<Screen />)
  const useField = vi.mocked(entityStore.useField)
  const drawnBy = (work: () => void) => {
    useField.mockClear()
    act(work)
    return [...new Set(useField.mock.calls.map(([, key]) => key).filter((key) => typeof key === 'string').map(titleOf))].sort()
  }
  expect(drawnBy(() => addTask(idOf('古いデータの移行'), '在庫の移行'))).toEqual(
    ['受注システムの入れ替え', '古いデータの移行', '取引先の移行', '受注の移行', '追加したタスク'].sort(),
  )
  expect(drawnBy(() => fields.parent.set(idOf('与信の照合'), idOf('古いデータの移行')))).toEqual(
    [
      ...['受注の受付', '入力の確認', '必須の項目', '在庫との照合'],
      ...['古いデータの移行', '取引先の移行', '受注の移行', '追加したタスク', '与信の照合'],
    ].sort(),
  )
})

test('購読されなくなった computed は破棄され、再計算されない。もう一度購読すると、新しい値が読める', async () => {
  const status = signal(1)
  const work = vi.fn(() => read(status) * 10)
  const count = computed(work)
  const total = computed(() => read(count) + 1)
  const stop = storeOf(() => total).subscribe(() => {})
  batch(() => write(status, 2))
  expect(work).toHaveBeenCalledTimes(2)
  stop()
  await swept()
  expect([status.dependents.size, count.dependents.size]).toEqual([0, 0])
  batch(() => write(status, 3))
  expect(work).toHaveBeenCalledTimes(2)
  const seen = vi.fn()
  storeOf(() => total).subscribe(seen)
  batch(() => write(status, 4))
  expect(seen.mock.calls).toEqual([[41, 31]])
})

test('アンマウントした後に件数の計算が止まり、もう一度開くと、その間の変更も入っている', async () => {
  const work = vi.fn()
  const { fields } = createEntityStore(example, {
    load: (initial) => initial,
    save: () => {},
    remove: () => {},
    saveIds: () => {},
  }).derive('count', (needs, self) => {
    const { get } = countBelow(needs, self)
    return { get: (id: string) => (work(), get(id)) }
  })
  const Total = () => <p>{entityStore.useField(fields.count, 't1').done}</p>
  const { unmount } = render(<Total />)
  expect(work).toHaveBeenCalledTimes(11)
  unmount()
  await swept()
  fields.status.set(idOf('与信の照合'), 'done')
  expect(work).toHaveBeenCalledTimes(11)
  render(<Total />)
  expect(screen.getByText('3')).toBeTruthy()
})

test('batch 中の更新は、最後の値で1回だけ通知する。computed の値が変わらなければ、それに依存する computed は再計算しない', () => {
  const n = signal(1)
  const odd = computed(() => read(n) % 2)
  const label = vi.fn(() => (read(odd) ? '奇数' : '偶数'))
  const both = computed(label)
  const seen = vi.fn()
  storeOf(() => both).subscribe(seen)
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
  const persistence = { load: <E,>(initial: E[]) => initial, save: () => {}, remove: () => {}, saveIds: () => {} }
  const { derive, add } = createEntityStore(example, persistence)
  // @ts-expect-error count フィールドがまだ定義されていない
  void (() => derive('state', branchState))
  // @ts-expect-error title は string で、number ではない
  void (() => derive('long', ({ title }: { title: ReadableField<number> }) => ({ get: (id: string) => title.get(id) > 9 })))
  // @ts-expect-error status は定義済み
  void (() => derive('status', countBelow))
  const counted = derive('count', countBelow)
  // @ts-expect-error count は読み取り専用の派生フィールド
  void (() => counted.derive('x', ({ count }: { count: WritableField<{ done: number }> }) => ({ get: count.get })))
  // @ts-expect-error status が抜けている
  void (() => add({ id: 'x', parentId: null, title: '新しいタスク', picked: false }))
})
```

## ほかの方式との違い

| 方式 | エンティティの増減 | この案との違い |
| --- | --- | --- |
| [001 引数と戻り値の型でつなぐ](../001-typed-ports/README.md) | タスクの配列を新しい配列に置き換えるだけ。特別な仕組みは要らない見込み | 1件の変更でも全件を計算し直すが、共通ライブラリは115行で済む |
| [003 signals](../003-shared-table/README.md) | できない | この案は、003 のパーツをそのまま使い、共通ライブラリに増減と破棄を足した |
| [006 コマンドとイベント](../006-commands-and-events/README.md) | 追加・削除のコマンドとハンドラーを足せばできる見込み | 006 は、操作が名前の付いたメッセージになり、途中で止められる。この案は、値を直接更新する |
| Redux Toolkit の `createEntityAdapter` | `addOne` / `removeMany` などの reducer を使う | 同じ正規化した state。派生状態は selector で計算し、購読はフィールド単位ではなく selector 単位になる |

数千件以上のタスクを、1件ずつ追加・移動・更新することが多いなら、この案が向いています。1,000件ほどなら、001 でも1件の更新は5ミリ秒かからず、共通ライブラリもずっと短くて済みます。

## 弱い点とオーナーの指摘

弱い点：

- **親子関係の整合性を、store は保証しない。** `parent` を使わずに `parentId` を直接更新すると、親子関係が循環する。その枝は最上位から切り離され、枝の `count` を読むとスタックオーバーフローになった。親だけを `remove` すれば、子は行き場を失う見込み。→ A-010（#253）で試す。
- **「選択できるのは1つだけ」も、003 と同じく保証しない。** → A-010（#253）で試す。
- **子を全部なくすと、状態が前の値に戻る。** 終わった枝の子を全部削除すると、枝は「これから」になった。子を持つ間は使われない、自分の `status` が残っているため。反対に、終わった作業の下に追加すると、その作業は「これから」になる。
- **削除を取り消せない。** 確認もしない。
- **並び順を変えられない。** 兄弟の順番は、追加した順のまま。
- **共通ライブラリが、さらに難しくなった。** 330行ある。破棄と、削除したエンティティの扱いは、バグがあっても型では見つからない。
- **破棄の効果は小さい。** この例では0.6MBの差だった。画面を切り替えて、多くの派生フィールドを使い分けるアプリでないと、手間に見合わない。
- **大量の更新と、初回レンダリングは、001 より遅い。** メモリも多く使う。
- **一度でも増減すると、後から初期データに足したタスクは出てこない。** 保存した `id` の一覧を優先するため。
- **追加と移動の画面は、最小限。** 移す先は名前だけの一覧なので、同じ名前の枝があると見分けられない。子のない作業の下へは移せない。11,020件では選択肢が3,000を超える。
- 操作の履歴は、003 と同じく取れない。

オーナーの指摘：まだない。
