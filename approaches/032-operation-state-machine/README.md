# 032 操作の途中の状態を、UI の外の状態機械で持つ

## 狙い

何段階かに分かれる操作（移す先を選ぶ → 確認する → 断られたら選び直す）の途中の状態を、discriminated union と純粋関数で書いた状態機械として、UI の外の store に置くアーキテクチャです。

- **構成**：029 の依存性注入に、非UI のパーツ `move-flow` を足す。段階を discriminated union で、段階の移り方を純粋関数 `next(flow, event)` で書く。UI は、いまの段階に合わせて描画するだけの Presentational コンポーネント
- **状態の持ち方**：タスクは 029 と同じ1つの store。操作の途中の状態は `move-flow` が自分の store に持ち、保存しない。その段階に要る値（対象・移し先・断られた理由）は、その段階の型にだけ書く
- **データフロー**：UI → イベント → `next` → 途中の状態 → Props → UI。「移す」のイベントのときだけタスクを更新し、結果もイベントとして `next` に渡す
- **依存の向き**：パーツどうしは import しない。`move-flow` は画面もタスクの中身も知らず、移す関数を引数で受け取る。UI は `move-flow` を知らず、同じ形の union を自分のファイルに書く
- **トレードオフ**：ありえない段階の組み合わせが型エラーになり、UI を差し替えても流れを直さなくてよい。一方、段階の移り方の間違いは型では見つからずテストが要り、同じ union を流れと UI の両方に書く

## 全体の形

```mermaid
stateDiagram-v2
  [*] --> closed
  closed --> choosing: open（対象）
  choosing --> confirming: choose（移し先）
  confirming --> choosing: back
  confirming --> closed: moved
  confirming --> refused: refused（理由）
  refused --> choosing: back
  choosing --> closed: cancel
  confirming --> closed: cancel
  refused --> closed: cancel
```

```mermaid
flowchart LR
  T[("タスクの store")]
  F[("move-flow<br/>途中の状態の store")]
  G["move-targets（029 のまま）"]
  V["MovePanel か MoveDialog"]
  U["move-under"]
  V -->|"onSend(event)"| F
  F -->|flow| V
  F -->|"movingId：移している枝"| G
  G -->|targets| V
  F -->|"moveTo(id, parentId)"| U
  U -->|"null か、移せない理由"| F
  U -->|save| T
  T -->|"items：消えたタスクを見つける"| F
```

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/value`・`library/tree` と React だけ。
2. 段階は `step` の1つで表す。`isOpen` や `isConfirming` のような boolean を別に持たない。
3. `next` は純粋関数にする。タスクの更新は `send` が行い、その結果を `moved` か `refused` として `next` に渡す。
4. 対象は、始めたときの枝の ID を途中の状態に持つ。いま選んでいる枝は見ない。
5. タスクが途中で消えたかは、store を書きかえずに派生状態で反映する。対象が消えたら `closed`、移し先が消えたら `choosing` になる。

## 共通ライブラリ

029 と同じ3ファイル、157行です。状態機械のための道具は足していません。union と `switch` だけで書けたためです。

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

**`library/tree.ts`** 029 と同じ

```ts
type Node = { id: string; parentId: string | null }

/** export しない。このファイルの関数を通らないと、下の型の値は作れない。 */
declare const ordered: unique symbol

/** id が重ならず、どの親も子より前にある配列。readonly なので、順番を変えるメソッドは呼べない。 */
export type TreeOrdered<T extends Node> = readonly T[] & { readonly [ordered]: true }

const isOrdered = <T extends Node>(rows: readonly T[]): rows is TreeOrdered<T> => {
  const seen = new Set<string | null>([null])
  return rows.every((row) => seen.has(row.parentId) && !seen.has(row.id) && seen.add(row.id))
}

/** 親が子より前に来るように並べる。もう並んでいれば、同じ配列を返す。木として正しくなければ、例外を投げる。 */
export const treeOrder = <T extends Node>(rows: readonly T[]): TreeOrdered<T> => {
  if (isOrdered(rows)) return rows
  const children = Map.groupBy(rows, (row) => row.parentId)
  const sorted: T[] = []
  const rest = (children.get(null) ?? []).toReversed()
  for (let row = rest.pop(); row; row = rest.pop()) {
    sorted.push(row)
    for (const child of (children.get(row.id) ?? []).toReversed()) rest.push(child)
    children.delete(row.id)
  }
  if (sorted.length !== rows.length || !isOrdered(sorted)) {
    throw new Error('木として並べられない。id が重なっているか、親がないか、親子が循環している')
  }
  return sorted
}

/** 1つのフィールドだけを変える。id と parentId は変えられないので、順番は確かめ直さなくてよい。変わらない行は、同じ参照のまま返す。 */
export const mapField = <T extends Node, K extends keyof T>(
  rows: TreeOrdered<T>,
  field: K extends keyof Node ? never : K,
  make: (row: T) => T[K],
): TreeOrdered<T> => {
  const next = rows.map((row) => {
    const made = make(row)
    return Object.is(made, row[field]) ? row : { ...row, [field]: made }
  })
  return next as readonly T[] as TreeOrdered<T>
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

14個です。029 の移す操作を作り直しました。ほかの9個は 029 のコードを1文字も直していません。

| パーツ | 029 から | 受け取るもの | 戻り値・すること |
| --- | --- | --- | --- |
| `move-flow` 移す操作の途中の状態 | 新しい | `items`、`moveTo` | `flow`、`movingId`、`send` |
| `title-of` ID から名前を引く | 新しい | `items` | `titleOf` |
| `MovePanel` ページの中のパネル | 新しい | `flow`、`targets`、`titleOf`、`onSend` | （UI） |
| `MoveDialog` モーダルのダイアログ | 新しい | `MovePanel` と同じ | （UI） |
| `move-under` 別の親へ移すアクション | 直した | `items`、`save` | 移せなければ、例外ではなく理由を返す |
| `saved-value` `move-branch` `count-below` `branch-rows` `move-targets` `status-columns` `BranchList` `Board` `TwoPanes` | 同じ | | |

029 の `MoveUnder` は、`MovePanel` と `MoveDialog` に置きかえたので、なくなりました。

### 操作の流れ

**`parts/move-flow.ts`**

```ts
import { derive, state, type Value } from '../library/value'

/** 途中の状態。どの段階に何の値があるかを、段階ごとに書く。 */
type Flow<Why> =
  | { step: 'closed' }
  | { step: 'choosing'; taskId: string }
  | { step: 'confirming'; taskId: string; parentId: string }
  | { step: 'refused'; taskId: string; parentId: string; why: Why }

/** UI が送るイベント。 */
type Event =
  | { type: 'open'; taskId: string }
  | { type: 'choose'; parentId: string }
  | { type: 'back' }
  | { type: 'confirm' }
  | { type: 'cancel' }

/** 移した結果。このパーツだけが作る。 */
type Result<Why> = { type: 'moved' } | { type: 'refused'; why: Why }

/** 状態とイベントから、次の状態を返す。その段階で受け付けないイベントなら、同じ状態を返す。 */
export const next = <Why>(flow: Flow<Why>, event: Event | Result<Why>): Flow<Why> => {
  if (event.type === 'cancel') return flow.step === 'closed' ? flow : { step: 'closed' }
  switch (flow.step) {
    case 'closed':
      return event.type === 'open' ? { step: 'choosing', taskId: event.taskId } : flow
    case 'choosing':
      return event.type === 'choose' ? { ...flow, step: 'confirming', parentId: event.parentId } : flow
    case 'confirming':
      if (event.type === 'back') return { step: 'choosing', taskId: flow.taskId }
      if (event.type === 'moved') return { step: 'closed' }
      return event.type === 'refused' ? { ...flow, step: 'refused', why: event.why } : flow
    case 'refused':
      return event.type === 'back' ? { step: 'choosing', taskId: flow.taskId } : flow
  }
}

type Needs<Why> = {
  items: Value<readonly { id: string }[]>
  /** 移す。移せなければ理由を返す。 */
  moveTo: (id: string, parentId: string) => Why | null
}

export const moveFlow = <Why>({ items, moveTo }: Needs<Why>) => {
  const { value: last, set } = state<Flow<Why>>({ step: 'closed' })
  // 途中でタスクが消えたら、対象が消えたときは閉じ、移し先が消えたときは選ぶ段階に戻す
  const flow = derive([last, items], (now, all): Flow<Why> => {
    const exists = (id: string) => all.some((t) => t.id === id)
    if (now.step === 'closed') return now
    if (!exists(now.taskId)) return { step: 'closed' }
    return now.step === 'choosing' || exists(now.parentId) ? now : { step: 'choosing', taskId: now.taskId }
  })
  const movingId = derive([flow], (now) => (now.step === 'closed' ? '' : now.taskId))

  const send = (event: Event) => {
    const now = flow.getState()
    if (event.type !== 'confirm') return set(next(now, event))
    if (now.step !== 'confirming') return
    const why = moveTo(now.taskId, now.parentId)
    set(next(now, why === null ? { type: 'moved' } : { type: 'refused', why }))
  }
  return { flow, movingId, send }
}
```

- **その段階で受け付けないイベントは、無視します。** 同じ参照を返すので、再レンダリングも起きません。「移す」を続けて2回送っても、2回目は何もしません。
- **`moved` と `refused` は、UI からは送れません。** `send` の引数の型に入れていないためです。

**`parts/move-under.ts`** 理由は文ではなく、文字列リテラルの union で返す

```ts
import { treeOrder, type TreeOrdered } from '../library/tree'
import type { Value } from '../library/value'

type Item = { id: string; parentId: string | null; status: 'todo' | 'doing' | 'done' }
type Needs<T extends Item> = { items: Value<TreeOrdered<T>>; save: (next: TreeOrdered<T>) => void }
/** 移せない理由。文は UI のパーツが決める。 */
type Why = 'inside' | 'only-child' | 'finished'

/** タスクを、子孫ごと別の親の下へ移す。移せないときは、何も変えずに理由を返す。 */
export const moveUnder = <T extends Item>({ items, save }: Needs<T>) => {
  const moveTo = (id: string, parentId: string): Why | null => {
    const all = items.getState()
    const parents = new Set(all.map((t) => t.parentId))
    const branchOf = (rootId: string) => {
      const ids = new Set([rootId])
      for (const t of all) if (t.parentId !== null && ids.has(t.parentId)) ids.add(t.id)
      return ids
    }
    const finished = (ids: Set<string>) => all.every((t) => !ids.has(t.id) || parents.has(t.id) || t.status === 'done')
    const branch = branchOf(id)
    if (branch.has(parentId)) return 'inside'
    const from = all.find((t) => t.id === id)?.parentId
    if (all.filter((t) => t.parentId === from).length === 1) return 'only-child'
    if (finished(branchOf(parentId)) && !finished(branch)) return 'finished'
    save(treeOrder(all.map((t) => (t.id === id ? { ...t, parentId } : t))))
    return null
  }
  return { moveTo }
}
```

**`parts/title-of.ts`**

```ts
import { derive, type Value } from '../library/value'

export const titles = ({ items }: { items: Value<readonly { id: string; title: string }[]> }) => {
  const titleOf = derive([items], (all) => {
    const byId = new Map(all.map((t) => [t.id, t.title]))
    return (id: string) => byId.get(id) ?? ''
  })
  return { titleOf }
}
```

### 移す操作の UI

2つとも Props の型は同じです。どちらを使うかは、組み立てで選びます。

**`parts/MovePanel.tsx`**

```tsx
import type { ComponentType, ReactElement } from 'react'

type Why = 'inside' | 'only-child' | 'finished'
type Flow =
  | { step: 'closed' }
  | { step: 'choosing'; taskId: string }
  | { step: 'confirming'; taskId: string; parentId: string }
  | { step: 'refused'; taskId: string; parentId: string; why: Why }
type Event = { type: 'open'; taskId: string } | { type: 'choose'; parentId: string } | { type: 'back' | 'confirm' | 'cancel' }
type Props = {
  pickedId: string
  flow: Flow
  targets: { id: string; title: string }[]
  titleOf: (id: string) => string
  onSend: (event: Event) => void
  Body: ComponentType
}

const REASONS: Record<Why, string> = {
  inside: '自分の下にあるタスクへは移せません',
  'only-child': '元の親の下に、タスクが1つもなくなります',
  finished: '移し先は、もう全部終わっています',
}

/** ページの中に出すパネル。開いたままボードとサマリーを操作できる。 */
export const MovePanel = ({ pickedId, flow, targets, titleOf, onSend, Body }: Props) => {
  const cancel = <button onClick={() => onSend({ type: 'cancel' })}>やめる</button>
  const back = <button autoFocus={flow.step === 'refused'} onClick={() => onSend({ type: 'back' })}>移し先を選び直す</button>

  const show = (): ReactElement => {
    switch (flow.step) {
      case 'closed':
        return <button onClick={() => onSend({ type: 'open', taskId: pickedId })}>選んだ枝を別の親へ移す</button>
      case 'choosing':
        return (
          <>
            <select
              autoFocus
              aria-label={`「${titleOf(flow.taskId)}」の移し先`}
              value=""
              onChange={(e) => onSend({ type: 'choose', parentId: e.target.value })}
            >
              <option value="">「{titleOf(flow.taskId)}」の移し先を選ぶ…</option>
              {targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>{' '}
            {cancel}
          </>
        )
      case 'confirming':
        return (
          <>
            「{titleOf(flow.taskId)}」を「{titleOf(flow.parentId)}」の下へ移しますか？{' '}
            <button autoFocus onClick={() => onSend({ type: 'confirm' })}>
              移す
            </button>{' '}
            {back} {cancel}
          </>
        )
      case 'refused':
        return (
          <>
            <span role="alert">
              「{titleOf(flow.parentId)}」へは移せませんでした。{REASONS[flow.why]}。
            </span>{' '}
            {back} {cancel}
          </>
        )
    }
  }

  return (
    <div>
      {/* key がないと、React が前の段階のボタンの DOM を、別の意味のボタンに使い回す */}
      <section key={flow.step} aria-label="枝を移す" style={{ background: '#fff8e1', padding: 8, marginBottom: 8 }}>
        {show()}
      </section>
      <Body />
    </div>
  )
}
```

**`parts/MoveDialog.tsx`**

```tsx
import { useEffect, useRef, type ComponentType, type ReactElement } from 'react'

type Why = 'inside' | 'only-child' | 'finished'
type Flow =
  | { step: 'closed' }
  | { step: 'choosing'; taskId: string }
  | { step: 'confirming'; taskId: string; parentId: string }
  | { step: 'refused'; taskId: string; parentId: string; why: Why }
type Event = { type: 'open'; taskId: string } | { type: 'choose'; parentId: string } | { type: 'back' | 'confirm' | 'cancel' }
type Props = {
  pickedId: string
  flow: Flow
  targets: { id: string; title: string }[]
  titleOf: (id: string) => string
  onSend: (event: Event) => void
  Body: ComponentType
}

const REASONS: Record<Why, string> = {
  inside: '自分の下には移せません',
  'only-child': '元の親が空になるので移せません',
  finished: '終わった枝には、終わっていない作業を足せません',
}

/** モーダルのダイアログ。移し先を、一覧のボタンから選ぶ。 */
export const MoveDialog = ({ pickedId, flow, targets, titleOf, onSend, Body }: Props) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const open = flow.step !== 'closed'
  useEffect(() => {
    if (open) dialog.current?.showModal()
    else dialog.current?.close()
  }, [open])

  const show = (): ReactElement | null => {
    switch (flow.step) {
      case 'closed':
        return null
      case 'choosing':
        return (
          <ul style={{ maxHeight: 320, overflow: 'auto', paddingLeft: 20 }}>
            {targets.map((t) => (
              <li key={t.id}>
                <button onClick={() => onSend({ type: 'choose', parentId: t.id })}>{t.title}</button>
              </li>
            ))}
          </ul>
        )
      case 'confirming':
        return (
          <p>
            移し先：{titleOf(flow.parentId)}{' '}
            <button autoFocus onClick={() => onSend({ type: 'confirm' })}>
              移す
            </button>
          </p>
        )
      case 'refused':
        return (
          <p role="alert">
            移し先：{titleOf(flow.parentId)}。{REASONS[flow.why]}
          </p>
        )
    }
  }

  return (
    <div>
      <button onClick={() => onSend({ type: 'open', taskId: pickedId })} style={{ marginBottom: 8 }}>
        選んだ枝を別の親へ移す
      </button>
      {/* Esc で閉じたときも close イベントが来る。流れがもう閉じていれば、cancel は何も変えない */}
      <dialog ref={dialog} aria-label="枝を移す" onClose={() => onSend({ type: 'cancel' })}>
        {open && <h2 style={{ fontSize: 16 }}>「{titleOf(flow.taskId)}」を別の親へ移す</h2>}
        {show()}
        {(flow.step === 'confirming' || flow.step === 'refused') && (
          <button onClick={() => onSend({ type: 'back' })}>移し先を選び直す</button>
        )}{' '}
        <button onClick={() => onSend({ type: 'cancel' })}>やめる</button>
      </dialog>
      <Body />
    </div>
  )
}
```

`show` の戻り値の型を `ReactElement` と書いておくと、段階を足して `case` を忘れたときに型エラーになります。

### 029 と同じパーツ

**`parts/saved-value.ts`**

```ts
import { state } from '../library/value'

type Needs<T> = {
  key: string
  first: T
  storage: Pick<Storage, 'getItem' | 'setItem'>
  /** 保存データを T にする。確かめられなければ例外を投げる。 */
  parse: (saved: unknown) => T
}

export const savedValue = <T>({ key, first, storage, parse }: Needs<T>) => {
  const text = storage.getItem(key)
  const { value, set } = state<T>(text === null ? first : parse(JSON.parse(text)))
  value.subscribe((now) => storage.setItem(key, JSON.stringify(now)))
  return { value, set }
}
```

**`parts/move-branch.ts`**

```ts
import { mapField, type TreeOrdered } from '../library/tree'
import type { Value } from '../library/value'

type Item = { id: string; parentId: string | null; status: 'todo' | 'doing' | 'done' }
type Needs<T extends Item> = { items: Value<TreeOrdered<T>>; save: (next: TreeOrdered<T>) => void }

export const moveBranch = <T extends Item>({ items, save }: Needs<T>) => {
  const move = (id: string, to: T['status']) => {
    const all = items.getState()
    const parents = new Set(all.map((t) => t.parentId))
    const branch = new Set([id])
    for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
    const leaves = all.filter((t) => branch.has(t.id) && !parents.has(t.id))
    // 上位を「進行中」にしても、済んだ作業は戻さない
    const keepDone = to === 'doing' && leaves.some((t) => t.status !== 'done')
    const moving = new Set(leaves.filter((t) => !(keepDone && t.status === 'done')).map((t) => t.id))
    save(mapField(all, 'status', (t) => (moving.has(t.id) ? to : t.status)))
  }
  return { move }
}
```

**`parts/count-below.ts`**

```ts
import type { TreeOrdered } from '../library/tree'
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; status: 'todo' | 'doing' | 'done' }
type Count = { todo: number; doing: number; done: number }

export const countBelow = ({ items }: { items: Value<TreeOrdered<Item>> }) => {
  const counts = derive([items], (all) => {
    const parents = new Set(all.map((t) => t.parentId))
    const byId = new Map<string, Count>(all.map((t) => [t.id, { todo: 0, doing: 0, done: 0 }]))
    // 後ろから足し上げる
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
import type { TreeOrdered } from '../library/tree'
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }
type Needs = { items: Value<TreeOrdered<Item>>; counts: Value<Map<string, Count>> }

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

**`parts/move-targets.ts`**

```ts
import type { TreeOrdered } from '../library/tree'
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Needs = { items: Value<TreeOrdered<Item>>; pickedId: Value<string> }

/** 選んだタスクを移せる先。自分とその子孫、いまの親、子のないタスクを除く。 */
export const moveTargets = ({ items, pickedId }: Needs) => {
  const targets = derive([items, pickedId], (all, id) => {
    const parents = new Set(all.map((t) => t.parentId))
    const branch = new Set([id])
    for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
    const now = all.find((t) => t.id === id)?.parentId
    return all
      .filter((t) => parents.has(t.id) && !branch.has(t.id) && t.id !== now)
      .map((t) => ({ id: t.id, title: t.title }))
  })
  return { targets }
}
```

**`parts/status-columns.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; doing: number; done: number }
type Needs = { items: Value<readonly Item[]>; counts: Value<Map<string, Count>> }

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

`move-targets` には、いま選んでいる枝の代わりに、移している枝（`movingId`）を渡します。途中で別の枝を選んでも、移せる先の一覧は変わりません。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { treeOrder, type TreeOrdered } from './library/tree'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { moveFlow } from './parts/move-flow'
import { MovePanel } from './parts/MovePanel'
import { moveTargets } from './parts/move-targets'
import { moveUnder } from './parts/move-under'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { titles } from './parts/title-of'
import { TwoPanes } from './parts/TwoPanes'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

export const assemble = (example: Task[], storage: Pick<Storage, 'getItem' | 'setItem'>, MoveView = MovePanel) => {
  const app = createApp()

  // 状態。外から来た配列は、ここで1回だけ並べ直して TreeOrdered にする
  const tasks = app.use('タスクの保存', savedValue<TreeOrdered<Task>>, {
    key: 'tasks',
    first: treeOrder(example),
    storage,
    parse: (saved) => treeOrder(saved as Task[]),
  })
  const picked = app.use('選んだ枝の保存', savedValue<string>, {
    key: 'picked',
    first: example[0]!.id,
    storage,
    parse: String,
  })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { moveTo } = app.use('別の親へ移す', moveUnder<Task>, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })
  const { titleOf } = app.use('名前', titles, { items: tasks.value })

  type Why = NonNullable<ReturnType<typeof moveTo>>
  // 枝を移す流れ。移せる先は、いま選んでいる枝ではなく、移している枝から計算する
  const { flow, movingId, send } = app.use('移す流れ', moveFlow<Why>, { items: tasks.value, moveTo })
  const { targets } = app.use('移せる先', moveTargets, { items: tasks.value, pickedId: movingId })

  // UI
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move })
  const Outside = app.show('外側のボード', Board<Status>, { columnsOf, onMove: move, rootId: picked.value, Inside })
  const Right = app.show('移す操作', MoveView, {
    pickedId: picked.value,
    flow,
    targets,
    titleOf,
    onSend: send,
    Body: Outside,
  })
  const Screen = app.show('画面', TwoPanes, { Left: Summary, Right })

  return { Screen, tasks, counts, flow, send, move, diagram: app.diagram }
}
```

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'
import { MoveDialog } from './parts/MoveDialog'
import { MovePanel } from './parts/MovePanel'

// URL の末尾を #dialog にすると、同じ流れをモーダルのダイアログで動かす
const { Screen } = assemble(example, localStorage, location.hash === '#dialog' ? MoveDialog : MovePanel)
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`** 001 と同じ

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

検証したのは、途中の状態を1つの union で持ち UI の外に置けば、ありえない画面と対象の取り違えを防げるかです。結果は、**ありえない画面は union で防げました。UI の外に置くかどうかは、型エラーになる数を変えませんでした**。外に置く利点は、UI の差し替えと、描画せずに流れを確かめられることです。

`node scripts/try-approach.mjs approaches/032-operation-state-machine /tmp/try` で、このファイルのコードを取り出し、型の確認・下の13のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 同じ間違いを、3つの持ち方に入れて比べる

`MovePanel` を3つの持ち方で作り、同じ間違いを14件ずつ入れました。`useState` は、開いているか・対象・移し先・理由の4つを別々に持つ形です。`useReducer` は、この案と同じ union と `next` を UI の中に書いた形です。テストは、DOM を不規則に操作し、別に書いたモデルと画面を比べるものを、3つに共通で使いました。

| 入れた間違い | 別々の `useState` | UI の中の `useReducer` | この案 |
| --- | --- | --- | --- |
| 移し先を渡さずに、確認へ進む | 起きない | 型エラー | 型エラー |
| 理由を渡さずに、「断られた」へ進む | 起きない | 型エラー | 型エラー |
| 選び直したときに、前の理由を消し忘れる | テスト | 起きない | 起きない |
| やめたときに、選んだ移し先を消し忘れる | テスト | 起きない | 起きない |
| 断られたのに、確認の画面も出したままにする | テスト | 起きない | 起きない |
| 選ぶ段階で、移し先の名前を出す | 型エラー | 型エラー | 型エラー |
| 段階の名前を書き間違える | 起きない | 型エラー | 型エラー |
| 段階を1つ足して、画面を足し忘れる | **見つからない** | 型エラー | 型エラー |
| 断る理由を1つ足して、文を足し忘れる | 型エラー | 型エラー | 型エラー |
| 選び直すと、選ぶ段階ではなく閉じる | テスト | テスト | テスト |
| 断られた段階で、選び直すイベントを受け付けない | テスト | テスト | テスト |
| 「移す」のボタンが、やめる操作を呼ぶ | テスト | テスト | テスト |
| 始めたときの枝ではなく、いま選んでいる枝を移す | テスト | テスト | 起きない |
| 途中で消えたタスクを確かめ忘れる | テスト | テスト | テスト |
| **型エラー / 起きない / テストで見つかる / 見つからない** | 2 / 3 / 8 / 1 | 6 / 3 / 5 / 0 | 6 / 4 / 4 / 0 |

「起きない」は、その持ち方では同じ間違いを書く場所がないものです。`useState` の形では、「移す」のボタンと、いま選んでいる枝の2件は、使わない変数が残ることでもエラーになりましたが、間違いそのものの型エラーではないので数えていません。

- **型で守れる範囲は、`useReducer` でもこの案でも同じ。** 効いているのは union で、置き場所ではない。操作する UI が1つだけで、ほかのパーツが途中の状態を使わないなら、`useReducer` で足りる。
- **段階の移り方の間違いは、どの持ち方でも型では見つからない。** 4つの段階と6つのイベント（24通り）の行き先を全部書いたテスト1つで、流れの間違いは描画せずに確かめられる。
- **この14件は、自分で選んだもの。** 知らない不具合をどれだけ見つけるかを表す数ではない。

### 途中で状態が変わったとき

- **不規則な200本の木で、合わせて8,000回の操作をしても、確認した枝が、確認した先へだけ移った。** 段階に関係なくイベントを送り、途中でタスクを消し、作業の状態も変えた。対象や移し先のない段階は、一度も出なかった。
- **途中で別の枝を選んでも、始めたときの枝が移る。** パネルを開いたまま、移し先の枝をボードで見てから決められる。
- **確認している間に移し先が全部終わると、断られて理由が出た。** 移し先の作業を1つ「これから」に戻し、選び直すと移せた。

### UI の差し替え

- **`MovePanel` と `MoveDialog` を、`move-flow` も `assemble.ts` も直さずに切り替えられた。** 変えるのは `assemble` の引数1つ。両方の UI のボタンを不規則に400回ずつ押し、どの段階でも出るボタンが決まっていて、いつでもやめられた。
- **Chromium で、`<dialog>` を Esc で閉じても、流れも閉じた。** 閉じた後にもう一度開け、フォーカスは開いたボタンに戻った。
- **1,102件（上位235件）でも、待たされない。** レイアウトまでの時間を測った。開く・選ぶ・移す・やめるの中央値は、どちらの UI でも0.2〜3.1ミリ秒。移した後、サマリーの235行の全部が、保存データから計算し直した件数と一致した。コンソールのエラーは出なかった。

作りながら分かったこと：

- **比べるために書いた `useState` の形に、本当の不具合が1つあった。** 間違いを入れる前のコードで、確認の途中に対象のタスクが消えてから別の枝で始めると、前の移し先が残っていて、選ぶ段階を飛ばして確認が出た。気をつけて書いたつもりでも、消し忘れた。直してから比べた。
- **段階が変わっても、React が前の段階のボタンの DOM を使い回すことがある。** `MovePanel` の「移し先を選び直す」のボタンが、次の段階で「やめる」に変わっていた。段階を `key` に渡すと、作り直される。
- **029 では、最後の子を移すと、空になった元の親が「作業」に変わり、全体の件数が増えた。** この案では `only-child` という理由で断る。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { createApp } from './library/app'
import { treeOrder } from './library/tree'
import { state } from './library/value'
import { MoveDialog } from './parts/MoveDialog'
import { moveFlow, next } from './parts/move-flow'
import { MovePanel } from './parts/MovePanel'
import { moveUnder } from './parts/move-under'

// jsdom の <dialog> には開閉のメソッドがない。開閉そのものは Chromium で確かめた
beforeAll(() => void Object.assign(HTMLDialogElement.prototype, { showModal: () => {}, close: () => {} }))
afterEach(cleanup)

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.ariaLabel
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const panel = () => screen.getByRole('region', { name: '枝を移す' })
const choose = (title: string) => {
  const target = screen.getByRole<HTMLOptionElement>('option', { name: title })
  fireEvent.change(screen.getByRole('combobox'), { target: { value: target.value } })
}
let seed = 1
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
const pick = <T,>(list: readonly T[]) => list[random(list.length)]!

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(14)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|tree))$/.test(x))).toEqual([])
})

test('段階とイベントの全部の組み合わせで、行き先が表のとおりになり、行き止まりがない', () => {
  const at = { taskId: 'a', parentId: 'b' }
  const flows = [
    { step: 'closed' },
    { step: 'choosing', taskId: 'a' },
    { step: 'confirming', ...at },
    { step: 'refused', ...at, why: 'x' },
  ] as const
  const events = [
    { type: 'open', taskId: 'a' },
    { type: 'choose', parentId: 'b' },
    { type: 'back' },
    { type: 'cancel' },
    { type: 'moved' },
    { type: 'refused', why: 'x' },
  ] as const
  const table = Object.fromEntries(flows.map((f) => [f.step, events.map((e) => next<string>(f, e))]))
  const [closed, choosing, confirming, refused] = flows
  expect(table).toEqual({
    closed: [choosing, closed, closed, closed, closed, closed],
    choosing: [choosing, confirming, choosing, closed, choosing, choosing],
    confirming: [confirming, confirming, choosing, closed, closed, refused],
    refused: [refused, refused, choosing, closed, refused, refused],
  })
  // 受け付けないイベントでは、同じ参照が返る
  for (const f of flows) for (const e of events) if (next<string>(f, e).step === f.step) expect(next<string>(f, e)).toBe(f)
})

test('不規則な操作の途中でタスクが消えても、確認した枝だけが、確認した先へ移る', () => {
  const steps = new Set<string>()
  let moved = 0
  for (let round = 0; round < 200; round++) {
    const first = Array.from({ length: 12 }, (_, i): Task => ({
      id: `t${i}`,
      parentId: i === 0 ? null : `t${random(Math.min(i, 5))}`,
      title: `${i}`,
      status: pick(['todo', 'doing', 'done'] as const),
    }))
    const app = assemble(first, memory())
    for (let step = 0; step < 40; step++) {
      const before = app.tasks.value.getState()
      const flow = app.flow.getState()
      const has = (id: string) => before.some((t) => t.id === id)
      // 段階に関係なく、どのイベントも送る
      const act = random(9)
      if (act === 0) app.send({ type: 'open', taskId: pick(before).id })
      else if (act < 3) app.send({ type: 'choose', parentId: pick(before).id })
      else if (act < 6) app.send({ type: 'confirm' })
      else if (act === 6) app.send({ type: pick(['back', 'cancel'] as const) })
      else if (act === 7) app.move(pick(before).id, pick(['todo', 'done'] as const))
      else if (before.length > 6) {
        const leaf = before.findLast((t) => !before.some((c) => c.parentId === t.id))!
        app.tasks.set(treeOrder(before.filter((t) => t !== leaf)))
      }
      const after = app.tasks.value.getState()
      const now = app.flow.getState()
      steps.add(now.step)
      if (now.step !== 'closed') expect(after.some((t) => t.id === now.taskId)).toBe(true)
      if ('parentId' in now) expect(after.some((t) => t.id === now.parentId)).toBe(true)
      const parentOf = new Map(before.map((t) => [t.id, t.parentId]))
      const changed = after.filter((t) => t.parentId !== parentOf.get(t.id)).map((t) => [t.id, t.parentId])
      if (changed.length > 0) {
        moved++
        expect(act >= 3 && act < 6 && flow.step === 'confirming' && has(flow.taskId)).toBe(true)
        if (flow.step === 'confirming') expect(changed).toEqual([[flow.taskId, flow.parentId]])
        expect(now.step).toBe('closed')
      }
    }
  }
  expect([...steps].sort()).toEqual(['choosing', 'closed', 'confirming', 'refused'])
  expect(moved).toBeGreaterThan(100)
})

test('枝を選んで移すと、サマリーとボードの件数が合い、開き直しても残っている', () => {
  const storage = memory()
  const first = assemble(example, storage)
  render(<first.Screen />)
  fireEvent.click(branch(/^入力の確認/))
  press('選んだ枝を別の親へ移す')
  choose('古いデータの移行')
  expect(panel().textContent).toContain('「入力の確認」を「古いデータの移行」の下へ移しますか？')
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 0 / 2')
  press('移す')
  cleanup()
  const second = assemble(example, storage)
  render(<second.Screen />)
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 5')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
})

test('途中で別の枝を選んでも、最初に選んだ枝が移る', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  fireEvent.click(branch(/^入力の確認/))
  press('選んだ枝を別の親へ移す')
  fireEvent.click(branch(/^受注の受付/))
  // 移せる先も、いま選んでいる枝ではなく、移している枝のもの
  choose('古いデータの移行')
  fireEvent.click(branch(/^受注システムの入れ替え/))
  press('移す')
  expect(branch(/^受注の受付/).textContent).toBe('受注の受付 1 / 1')
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 5')
})

test('確認している間に移し先が終わると、断られて理由が出る。直せば移せる', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  fireEvent.click(branch(/^入力の確認/))
  press('選んだ枝を別の親へ移す')
  choose('古いデータの移行')
  fireEvent.click(branch(/^受注システムの入れ替え/))
  press('古いデータの移行を終わったへ')
  press('移す')
  expect(screen.getByRole('alert').textContent).toContain('移し先は、もう全部終わっています')
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 2 / 2')
  press('取引先の移行をこれからへ')
  const back = screen.getByRole('button', { name: '移し先を選び直す' })
  fireEvent.click(back)
  expect(back.isConnected).toBe(false) // 同じ DOM が「やめる」に変わっていない
  expect(screen.queryByRole('alert')).toBeNull()
  choose('古いデータの移行')
  press('移す')
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 2 / 5')
})

test('途中で対象が消えると閉じ、移し先が消えると選ぶ段階に戻る', () => {
  const { Screen, tasks } = assemble(example, memory())
  render(<Screen />)
  fireEvent.click(branch(/^入力の確認/))
  press('選んだ枝を別の親へ移す')
  choose('古いデータの移行')
  const without = (ids: string[]) => tasks.set(treeOrder(tasks.value.getState().filter((t) => !ids.includes(t.id))))
  act(() => without(['t8', 't9', 't10']))
  expect(screen.getByRole('combobox', { name: '「入力の確認」の移し先' })).toBeTruthy()
  fireEvent.click(branch(/^受注システムの入れ替え/))
  act(() => without(['t4', 't5', 't6', 't7']))
  expect(within(panel()).getByRole('button').textContent).toBe('選んだ枝を別の親へ移す')
})

test('移せない3つの理由。移せないときは、何も変えない', () => {
  const { value: items, set: save } = state(treeOrder(example))
  const { moveTo } = moveUnder({ items, save })
  expect(moveTo('t2', 't4')).toBe('inside')
  expect(items.getState()).toEqual(example)
  expect(moveTo('t3', 't8')).toBeNull() // 「受注の受付」に残るのは「入力の確認」だけ
  const before = items.getState()
  expect(moveTo('t4', 't8')).toBe('only-child')
  save(treeOrder(before.map((t) => (t.parentId === 't8' ? { ...t, status: 'done' as const } : t))))
  expect(moveTo('t11', 't8')).toBe('finished')
  expect(moveTo('t3', 't4')).toBeNull() // 終わった作業なら、終わっていない枝へ移せる
})

test('「移す」を続けて2回送っても、1回しか移さない', () => {
  const moveTo = vi.fn(() => null)
  const { flow, send } = moveFlow({ items: state(example).value, moveTo })
  send({ type: 'open', taskId: 't4' })
  send({ type: 'choose', parentId: 't8' })
  send({ type: 'confirm' })
  send({ type: 'confirm' })
  expect(moveTo).toHaveBeenCalledTimes(1)
  expect(flow.getState()).toEqual({ step: 'closed' })
})

/** ボードのカードを、動かせる列のどれかへ動かす。いまのボードになければ何もしない。 */
const moveIfShown = (title: string) => {
  const buttons = screen.queryAllByRole('button', { name: new RegExp(`^${title}を.*へ$`) })
  if (buttons.length > 0) fireEvent.click(pick(buttons))
}

test.each([
  ['パネル', MovePanel],
  ['ダイアログ', MoveDialog],
])('%sのボタンを不規則に押しても、どの段階でも出るボタンが決まっていて、いつでもやめられる', (_, View) => {
  const { Screen, flow } = assemble(example, memory(), View)
  render(<Screen />)
  const area = () => screen.queryByRole('region', { name: '枝を移す' }) ?? screen.getByRole('dialog', { hidden: true })
  const seen = new Map<string, Set<string>>()
  for (let i = 0; i < 400; i++) {
    const { step } = flow.getState()
    if (step === 'closed') {
      fireEvent.click(pick(within(screen.getByRole('navigation')).getAllByRole('button')))
      press('選んだ枝を別の親へ移す')
      expect(flow.getState().step).toBe('choosing')
      continue
    }
    const buttons = within(area()).queryAllByRole('button', { hidden: true })
    const options = within(area()).queryAllByRole<HTMLOptionElement>('option').slice(1)
    const flowButtons = buttons.filter((b) => !b.closest('li')).map((b) => b.textContent!)
    seen.set(step, new Set([...(seen.get(step) ?? []), ...flowButtons]))
    expect(flowButtons).toContain('やめる')
    if (random(4) === 0) moveIfShown(pick(['古いデータの移行', '受注の受付', '利用者への案内']))
    const target = pick([...buttons, ...options])
    const name = target.textContent
    if (target instanceof HTMLOptionElement) fireEvent.change(target.parentElement!, { target: { value: target.value } })
    else fireEvent.click(target)
    if (name === 'やめる') expect(flow.getState().step).toBe('closed')
  }
  expect(Object.fromEntries([...seen].map(([step, names]) => [step, [...names].sort()]))).toEqual({
    choosing: ['やめる'],
    confirming: ['やめる', '移し先を選び直す', '移す'].sort(),
    refused: ['やめる', '移し先を選び直す'].sort(),
  })
})
test('上位のカードを動かすと、内側と外側のボードとサマリーが合う', () => {
  const { Screen } = assemble(example, memory())
  render(<Screen />)
  press('取引先の移行を終わったへ') // 内側のボード
  expect(branch(/^古いデータの移行/).textContent).toBe('古いデータの移行 1 / 2')
  expect(columnOf('古いデータの移行')).toBe('進行中')
  press('古いデータの移行を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
})

test('ありえない段階とつなぎ間違いは、型エラーになる', () => {
  const app = createApp()
  const { flow, movingId, send } = moveFlow<'inside'>({ items: state(example).value, moveTo: () => null })
  const rest = { pickedId: 't1', targets: [], titleOf: String, onSend: send, Body: () => null }
  // @ts-expect-error 移し先のない確認
  void (() => <MovePanel {...rest} flow={{ step: 'confirming', taskId: 'a' }} />)
  // @ts-expect-error 理由のない「断られた」
  void (() => <MovePanel {...rest} flow={{ step: 'refused', taskId: 'a', parentId: 'b' }} />)
  // @ts-expect-error 選んでいる途中には、移し先がまだない
  void (() => { const now = flow.getState(); return now.step === 'choosing' && now.parentId })
  // @ts-expect-error 移した結果は、UI からは送れない
  void (() => send({ type: 'moved' }))
  const other = moveFlow<'locked'>({ items: state(example).value, moveTo: () => null })
  // @ts-expect-error UI が文を持っていない理由
  void (() => app.show('移す操作', MovePanel, { ...rest, flow: other.flow }))
  // @ts-expect-error 移している枝の ID を、流れの代わりに渡した
  void (() => app.show('移す操作', MovePanel, { ...rest, flow: movingId }))
})
```

守りを1つずつ外すと、テストが失敗することも確かめました。対象が消えたかを見ない・移し先が消えたかを見ない・断られた段階でも「移す」を受け付ける・選び直すと閉じる・断られても閉じる・子孫の下へ移す・最後の子を移す・終わった作業まで断る・`key` を外す・いつも同じ枝で始める・「やめる」が選び直しになる・移せる先を選んでいる枝から計算する、の12通りです。

## ほかの方式との違い

| | [010 トランザクション](../010-transactions/README.md) | [022 行き先を state に入れる](../022-reveal-requests/README.md) | [029 branded type](../029-branded-types/README.md) | 032 この案 |
| --- | --- | --- | --- | --- |
| 守るもの | 更新した後の state | 1回だけの動作 | 値の前提 | 操作の途中の状態 |
| 途中の状態の置き場所 | （1回で終わる） | store（行き先だけ） | （1回で終わる） | store（段階ごとの union） |
| 移せないとき | 理由を UI に返す | — | 例外を投げる | 理由を持つ段階に進み、選び直せる |

010 と一緒に使えます。`moveTo` の代わりにトランザクションの関数を渡し、制約が返す理由を `Why` にすれば、制約を1つずつ足せる見込みです。

**使うとよい場合**：操作が3段階以上に分かれ、途中で断られたり対象が消えたりするとき。または、同じ操作を複数の UI から使うとき。1回で終わる操作なら、001 のようにコールバックを1つ渡すほうが簡単です。

## 弱い点とオーナーの指摘

弱い点：

- **段階の移り方の間違いは、型では見つからない。** 受け付けないイベントは黙って無視するので、ボタンのつなぎ間違いは「押しても何も起きない」になる。テストで守る。
- **同じ union を、流れと UI の両方に書く。** パーツが互いを import しない決まりのため。食い違うと組み立てで型エラーになるが、段階を足すたびに、流れと、使う UI の全部を直す。
- **操作の種類ごとに、流れのパーツを書く。** `move-flow` は移す操作の専用で、削除や一括の変更には使えない。
- **すぐに終わる更新だけを扱っている。** 保存先の返事を待つなら、「送信中」の段階と、待っている間に閉じたときの扱いが要る。
- **途中の状態は、ページを読み込み直すと消える。**
- **パネルは、移した後とやめた後にフォーカスを失う。** ダイアログでは、開いたボタンに戻る。
- **断られるかは、「移す」を押すまで分からない。** 終わった枝も、移せる先の一覧に出る。
- Firefox と Safari では動かしていない。

オーナーの指摘：まだありません。
