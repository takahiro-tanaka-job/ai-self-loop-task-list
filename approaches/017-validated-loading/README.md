# 017 保存データを検証し、古い形は変換してから読み込む

## 狙い

保存データを信頼できない入力として扱い、検証とマイグレーションを済ませてからパーツに渡す、読み込みの境界を置いたアーキテクチャです。

- **構成**：001 の依存性注入に、保存データを開くパーツを足す。1件の形の検証・版ごとのマイグレーション・木としての検証を、それぞれ別の純粋関数にして引数で渡す
- **状態の持ち方**：store に入るのは、最新の形で、木として正しいタスクだけ。読めなかったタスクは store に入れず、元の値と理由を、同じキーの中に一緒に保存する
- **データフロー**：localStorage → JSON の解析 → 1件ずつ検証・変換 → 木の検証 → `saved-value` の store。そこから先は 001 と同じ単方向
- **依存の向き**：パーツどうしは import しない。保存データの版を知るのは `task-versions` だけで、ほかのパーツは最新の形しか知らない
- **トレードオフ**：データの形が変わっても、一部が壊れていても、残りのタスクで続けられる。一方、古い版の型と変換をコードに残し続けることになり、開くときの処理も増える

## 全体の形

```mermaid
flowchart LR
  L[("localStorage<br/>tasks")] --> P["open-saved"]
  P -->|"1件ずつ"| V["task-versions<br/>版1 → 版2 → 版3"]
  V -->|読めた| T["arrange-tree<br/>（木の検証）"]
  V -->|読めない| R["rejected<br/>元の値と理由"]
  T -->|ID の重複| R
  T -->|正しい木| S["saved-value"] --> A["001 のパーツ"]
  R --> U["LoadReport"]
  P -->|全体を読めない| F["OpenFailed"]
```

保存データは、次の形です。

| キー | 中身 |
| --- | --- |
| `tasks` | `version`：版の番号。`rejected`：読めなかったタスクの元の値と理由。`data`：タスクの一覧 |
| `tasks:backup` | 最後に書き直す前の `tasks`。文字列のまま |
| `picked` | 選んだ枝。001 と同じ |

タスクの版は3つです。版1と版2は、この案で確かめるために決めた、もっと前のアプリの形です。版3は、001 が保存する形と同じです。

| 版 | 1件の形 | 前の版からの変更 |
| --- | --- | --- |
| 1 | `id` `parent` `name` `done` | |
| 2 | `id` `parentId` `title` `done` | プロパティの名前 |
| 3 | `id` `parentId` `title` `status` | 「進行中」を足した |

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. **読めないものを、黙って捨てない。** 1件が読めなければ `rejected` に入れ、保存するたびに一緒に書く。
3. **全体を読めなければ、何も書かない。** JSON の破損、新しすぎる版、1件も読めないデータでは、ボードを出さずに理由を出す。
4. **書き直す前に、元の文字列をバックアップする。** バックアップを書けなければ、`tasks` には触れない。
5. 変換は純粋関数にし、保存した版の形を検証してから当てはめる。途中の版は、型で合っているので検証しない。

壊れ方ごとの扱いです。

| 壊れ方 | 扱い |
| --- | --- |
| プロパティがない・型が違う・知らないプロパティがある | その1件を `rejected` に入れる |
| ID が重複している | 2件目からを `rejected` に入れる |
| 親がない・循環している | 「親が見つからないタスク」の下に移す |
| 子が親より前にある | 並べ直す（001 のパーツは、親が先にあることを前提にしている） |
| 選んだ枝がもうない | 保存されていないものとして扱う |

親がないタスクを一番上に置かないのは、001 のボードが、選んだ枝の子しか表示しないためです。一番上の作業は、どの枝を選んでも出てきません。

## 共通ライブラリ

3ファイル、合わせて168行です。足したのは `versions.ts` の53行だけです。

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

**`library/versions.ts`** 型の分からない値の検証と、版ごとのマイグレーション

```ts
/** 型の分からない値を調べて、T として返す。T でなければ、理由を付けて例外を投げる。 */
export type Reader<T> = (raw: unknown) => T

/** 保存する1件の形の、全部の版。どの版で保存した1件も、最新の形 T にして返せる。 */
export type Versions<T> = { latest: number; readers: Reader<T>[] }

/** いちばん古い版。 */
export const firstVersion = <T>(check: Reader<T>): Versions<T> => ({ latest: 1, readers: [check] })

/** 次の版を足す。migrate は、1つ前の版の1件を、新しい版の1件にする純粋関数。 */
export const nextVersion = <Old, New>(
  older: Versions<Old>,
  migrate: (old: Old) => New,
  check: Reader<New>,
): Versions<New> => ({
  latest: older.latest + 1,
  readers: [...older.readers.map((read) => (raw: unknown) => migrate(read(raw))), check],
})

const expected = (what: string): never => {
  throw new Error(`${what}ではない`)
}

export const text: Reader<string> = (raw) => (typeof raw === 'string' ? raw : expected('文字列'))
export const flag: Reader<boolean> = (raw) => (typeof raw === 'boolean' ? raw : expected('真偽値'))

export const oneOf =
  <const T extends string>(...all: T[]): Reader<T> =>
  (raw) =>
    all.find((one) => one === raw) ?? expected(all.join('・'))

export const nullable =
  <T>(read: Reader<T>): Reader<T | null> =>
  (raw) =>
    raw === null ? null : read(raw)

/** 決めたプロパティだけを持つオブジェクト。知らないプロパティがあっても、例外にする。 */
export const object =
  <T extends object>(shape: { [K in keyof T]: Reader<T[K]> }): Reader<T> =>
  (raw) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return expected('オブジェクト')
    const unknown = Object.keys(raw).find((key) => !Object.hasOwn(shape, key))
    if (unknown !== undefined) throw new Error(`知らないプロパティ ${unknown} がある`)
    const read = Object.entries<Reader<unknown>>(shape).map(([key, reader]) => {
      if (!Object.hasOwn(raw, key)) throw new Error(`${key} がない`)
      try {
        return [key, reader((raw as Record<string, unknown>)[key])]
      } catch (e) {
        throw new Error(`${key} が${(e as Error).message}`)
      }
    })
    return Object.fromEntries(read) as T
  }
```

`nextVersion` は、前の版の型 `Old` を `migrate` の引数に、新しい版の型 `New` を `migrate` の戻り値と `check` に求めます。段を飛ばしたり、新しいプロパティの検証を忘れたりすると、型エラーになります。

`object` は、知らないプロパティがあっても例外にします。無視して読むと、次に保存したときに、そのプロパティが消えるためです。

## パーツ群

15個です。8個は 001 と1文字も変わりません。

| パーツ | 引数（UI は Props） | 戻り値 |
| --- | --- | --- |
| `open-saved` 保存データを開く | `key` `storage` `versions` `versionOf` `arrange` | 開けた：`storage` `report`／開けない：`reason` `text` `discard` |
| `task-versions` タスクの版 | （定数と純粋関数） | `taskVersions` `versionOfTasks` |
| `arrange-tree` 木の検証 | まとめる先のタスク | `(items) => { items, rejected, fixes }` |
| `checked-storage` 使えない値を無視する | `storage` `accepts` | `storage` |
| `LoadReport` 直した内容と、読めなかったタスク | `report` | （UI） |
| `OpenFailed` 開けなかったときの画面 | `reason` `text` `onRetry` `onDiscard` | （UI） |
| `Stacked` 上下に並べる | `Top` `Bottom` | （UI） |
| 001 のまま：`saved-value` `move-branch` `count-below` `branch-rows` `status-columns` `BranchList` `Board` `TwoPanes` | | |

### 新しいパーツ

**`parts/open-saved.ts`**

```ts
import type { Versions } from '../library/versions'

/** 最新の形として読めなかった1件。value は、保存されていた値のまま。 */
type Rejected = { value: unknown; reason: string }
type Needs<T> = {
  key: string
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  versions: Versions<T>
  /** 版の印がないデータの版を決める。 */
  versionOf: (data: unknown) => number
  /** 1件ずつは正しいものを、全体として正しい形にする。捨てた1件は rejected に、直した内容は fixes に入れる。 */
  arrange: (items: T[]) => { items: T[]; rejected: Rejected[]; fixes: string[] }
}
type Opened =
  | {
      failed: false
      storage: Pick<Storage, 'getItem' | 'setItem'>
      report: { fixes: string[]; rejected: Rejected[]; backupKey: string }
    }
  | { failed: true; reason: string; text: string; discard: () => void }

const isObject = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw)
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

export const openSaved = <T>({ key, storage, versions, versionOf, arrange }: Needs<T>): Opened => {
  const backupKey = `${key}:backup`
  const text = storage.getItem(key)
  const opened = (data: string | null, rejected: Rejected[], fixes: string[]): Opened => {
    const kept = JSON.stringify(rejected)
    // 版と、読めなかった分を付けて、1回の setItem で書く
    const wrap = (json: string) => `{"version":${versions.latest},"rejected":${kept},"data":${json}}`
    // 元のデータのバックアップを取ってから書き直す
    if (text !== null && data !== null && fixes.length > 0) {
      storage.setItem(backupKey, text)
      storage.setItem(key, wrap(data))
    }
    return {
      failed: false,
      storage: { getItem: () => data, setItem: (_, json) => storage.setItem(key, wrap(json)) },
      report: { fixes, rejected, backupKey },
    }
  }
  if (text === null) return opened(null, [], [])

  try {
    const raw: unknown = JSON.parse(text)
    const wrapped = isObject(raw) && 'version' in raw
    const version = wrapped ? raw.version : versionOf(raw)
    const data = wrapped ? raw.data : raw
    if (typeof version !== 'number') throw new Error('版が数ではない')
    if (version > versions.latest) throw new Error(`このアプリより新しい版（版${version}）で保存されている`)
    const read = versions.readers[version - 1]
    if (!read) throw new Error(`版${version}は、知らない版`)
    if (!Array.isArray(data)) throw new Error('data が配列ではない')

    const good: T[] = []
    const bad: Rejected[] = []
    for (const value of data) {
      try {
        good.push(read(value))
      } catch (e) {
        bad.push({ value, reason: messageOf(e) })
      }
    }
    const { items, rejected, fixes } = arrange(good)
    bad.push(...rejected)
    if (items.length === 0) throw new Error('読めるものが1件もない')

    const before = wrapped && Array.isArray(raw.rejected) ? raw.rejected : []
    const known = before.map((r: unknown): Rejected =>
      isObject(r) && typeof r.reason === 'string' ? { value: r.value, reason: r.reason } : { value: r, reason: '理由が残っていない' },
    )
    return opened(JSON.stringify(items), [...known, ...bad], [
      ...(version < versions.latest ? [`版${version}のデータを、版${versions.latest}に変換した`] : []),
      ...(bad.length > 0 ? [`読めない ${bad.length}件を分けた`] : []),
      ...fixes,
    ])
  } catch (e) {
    const discard = () => {
      storage.setItem(backupKey, text)
      storage.removeItem(key)
    }
    return { failed: true, reason: messageOf(e), text, discard }
  }
}
```

`saved-value` を直さずに済ませるため、`localStorage` と同じ形の `storage` を返します。`getItem` は、最新の形にしたタスクの JSON を返します。`setItem` は、受け取った JSON に、版と `rejected` を付けて1回で書きます。

**`parts/task-versions.ts`**

```ts
import { firstVersion, flag, nextVersion, nullable, object, oneOf, text } from '../library/versions'

type V1 = { id: string; parent: string | null; name: string; done: boolean }
type V2 = { id: string; parentId: string | null; title: string; done: boolean }
type V3 = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }

const v1 = firstVersion<V1>(object({ id: text, parent: nullable(text), name: text, done: flag }))

// 版2：プロパティの名前を変えた
const v2 = nextVersion(
  v1,
  ({ id, parent, name, done }): V2 => ({ id, parentId: parent, title: name, done }),
  object<V2>({ id: text, parentId: nullable(text), title: text, done: flag }),
)

// 版3：「進行中」を足した
export const taskVersions = nextVersion(
  v2,
  ({ done, ...rest }): V3 => ({ ...rest, status: done ? 'done' : 'todo' }),
  object<V3>({ id: text, parentId: nullable(text), title: text, status: oneOf('todo', 'doing', 'done') }),
)

/** 版の印を付ける前のデータ。status があれば、001 が保存した版3。 */
export const versionOfTasks = (data: unknown): number =>
  Array.isArray(data) && data.some((t) => typeof t === 'object' && t !== null && 'status' in t) ? 3 : 1
```

**`parts/arrange-tree.ts`**

```ts
type Item = { id: string; parentId: string | null; title: string }
type Rejected = { value: unknown; reason: string }

/** 親をたどれないタスクを、lost の下に集める。ID の重複と、親より前にある子も直す。 */
export const arrangeTree =
  <T extends Item>(lost: T) =>
  (all: T[]) => {
    const rejected: Rejected[] = []
    const fixes: string[] = []
    const byId = new Map<string, T>()
    for (const t of all) {
      if (byId.has(t.id)) rejected.push({ value: t, reason: `id ${t.id} が、ほかのタスクと同じ` })
      else byId.set(t.id, t)
    }

    // 前に集めた lost があれば使う。lost は、いつもいちばん上に置く
    const holder = { ...(byId.get(lost.id) ?? lost), parentId: null }
    const normal: T[] = []
    const gathered: T[] = [holder]
    const placed = new Map<string, T[]>([[holder.id, gathered]])
    let late = 0
    for (const start of byId.values()) {
      // まだ並べていない親を、上へたどる
      const path: T[] = []
      const seen = new Set<string>()
      let now: T | undefined = start
      while (now && !placed.has(now.id) && !seen.has(now.id)) {
        path.push(now)
        seen.add(now.id)
        now = now.parentId === null ? undefined : byId.get(now.parentId)
      }
      const top = path.pop()
      if (!top) continue
      const cut = top.parentId !== null && (!now || seen.has(now.id))
      if (cut) fixes.push(`「${top.title}」の親（${top.parentId}）が${now ? '循環している' : 'ない'}ので、「${holder.title}」の下に移した`)
      else late += path.length
      const list = cut ? gathered : ((now && placed.get(now.id)) ?? normal)
      for (const t of [cut ? { ...top, parentId: holder.id } : top, ...path.reverse()]) {
        list.push(t)
        placed.set(t.id, list)
      }
    }
    if (late > 0) fixes.push(`子が親より前にあったので、並べ直した（${late}か所）`)
    const items = gathered.length > 1 || byId.has(holder.id) ? [...normal, ...gathered] : normal
    return { items, rejected, fixes }
  }
```

**`parts/checked-storage.ts`**

```ts
type Needs = { storage: Pick<Storage, 'getItem' | 'setItem'>; accepts: (raw: unknown) => boolean }

/** 使えない値を、保存されていないものとして扱う。なくしても困らない値に使う。 */
export const checkedStorage = ({ storage, accepts }: Needs) => {
  const getItem = (key: string) => {
    const text = storage.getItem(key)
    try {
      return text !== null && accepts(JSON.parse(text)) ? text : null
    } catch {
      return null
    }
  }
  const setItem = (key: string, text: string) => storage.setItem(key, text)
  return { storage: { getItem, setItem } }
}
```

**`parts/LoadReport.tsx`**

```tsx
type Rejected = { value: unknown; reason: string }
type Props = { report: { fixes: string[]; rejected: Rejected[]; backupKey: string } }

export const LoadReport = ({ report: { fixes, rejected, backupKey } }: Props) => {
  if (fixes.length === 0 && rejected.length === 0) return null
  return (
    <div role="status" style={{ background: '#fff4d6', padding: 8, marginBottom: 8 }}>
      {fixes.length > 0 && (
        <>
          保存データを直して開いた。元のデータは {backupKey} に残っている
          <ul style={{ margin: 0 }}>
            {fixes.map((fix, i) => (
              <li key={i}>{fix}</li>
            ))}
          </ul>
        </>
      )}
      {rejected.length > 0 && (
        <details>
          <summary>読めなかったタスク {rejected.length}件</summary>
          <ul style={{ margin: 0 }}>
            {rejected.map(({ value, reason }, i) => (
              <li key={i}>
                {reason}：<code>{JSON.stringify(value)}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
```

**`parts/OpenFailed.tsx`**

```tsx
type Props = { reason: string; text: string; onRetry: () => void; onDiscard: () => void }

export const OpenFailed = ({ reason, text, onRetry, onDiscard }: Props) => {
  return (
    <div role="alert" style={{ background: '#fde8e8', padding: 8 }}>
      <p>保存データを開けなかった：{reason}。データは書き換えていない。</p>
      <button onClick={onRetry}>もう一度開く</button>
      <button onClick={onDiscard}>バックアップを残して、最初のデータで始める</button>
      <textarea aria-label="保存されているデータ" readOnly value={text} rows={8} style={{ display: 'block', width: '100%' }} />
    </div>
  )
}
```

**`parts/Stacked.tsx`**

```tsx
import type { ComponentType } from 'react'

export const Stacked = ({ Top, Bottom }: { Top: ComponentType; Bottom: ComponentType }) => {
  return (
    <>
      <Top />
      <Bottom />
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

最初に保存データを開きます。開けなければ `OpenFailed` だけを返し、store もボードも作りません。空のボードを動かして、読めないデータを上書きすることがないようにするためです。

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { arrangeTree } from './parts/arrange-tree'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { checkedStorage } from './parts/checked-storage'
import { countBelow } from './parts/count-below'
import { LoadReport } from './parts/LoadReport'
import { moveBranch } from './parts/move-branch'
import { OpenFailed } from './parts/OpenFailed'
import { openSaved } from './parts/open-saved'
import { savedValue } from './parts/saved-value'
import { Stacked } from './parts/Stacked'
import { statusColumns } from './parts/status-columns'
import { taskVersions, versionOfTasks } from './parts/task-versions'
import { TwoPanes } from './parts/TwoPanes'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']
type Needs = { first: Task[]; storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>; reload: () => void }

const LOST: Task = { id: 'lost', parentId: null, title: '親が見つからないタスク', status: 'todo' }

export const assemble = ({ first, storage, reload }: Needs) => {
  const app = createApp()

  // 保存データを調べて、最新の形にする。開けなければ、ほかのパーツは作らない
  const opened = app.use('保存データを開く', openSaved<Task>, {
    key: 'tasks',
    storage,
    versions: taskVersions,
    versionOf: versionOfTasks,
    arrange: arrangeTree(LOST),
  })
  if (opened.failed) {
    const { reason, text, discard } = opened
    const onDiscard = () => {
      discard()
      reload()
    }
    const Screen = app.show('開けなかった画面', OpenFailed, { reason, text, onRetry: reload, onDiscard })
    return { Screen, diagram: app.diagram }
  }

  // ここから「外側のボード」までは、storage の渡し方のほかは 001 と同じ
  const tasks = app.use('タスクの保存', savedValue<Task[]>, { key: 'tasks', first, storage: opened.storage })
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // 選んだ枝は、いまある上位のタスクでなければ使わない
  const checked = app.use('選んだ枝の確認', checkedStorage, {
    storage,
    accepts: (raw) => rows.getState().some((row) => row.id === raw),
  })
  const firstId = tasks.value.getState()[0]!.id
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: firstId, storage: checked.storage })

  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move })
  const Outside = app.show('外側のボード', Board<Status>, { columnsOf, onMove: move, rootId: picked.value, Inside })
  const Main = app.show('画面', TwoPanes, { Left: Summary, Right: Outside })
  const Report = app.show('読み込みの結果', LoadReport, { report: opened.report })
  const Screen = app.show('全体', Stacked, { Top: Report, Bottom: Main })

  return { Screen, diagram: app.diagram }
}
```

`diagram()` が、この組み立てから出した図です。

```mermaid
flowchart LR
  p1["保存データを開く"]
  p2["タスクの保存"]
  p3["枝を動かす"]
  p4["下の件数"]
  p5["枝の行"]
  p6["状態の列"]
  p7["選んだ枝の確認"]
  p8["選んだ枝の保存"]
  p9["サマリー"]
  p10["内側のボード"]
  p11["外側のボード"]
  p12["画面"]
  p13["読み込みの結果"]
  p14["全体"]
  p1 -->|storage| p2
  p2 -->|items| p3
  p2 -->|save| p3
  p2 -->|items| p4
  p2 -->|items| p5
  p4 -->|counts| p5
  p2 -->|items| p6
  p4 -->|counts| p6
  p7 -->|storage| p8
  p5 -->|rows| p9
  p8 -->|pickedId| p9
  p8 -->|onPick| p9
  p6 -->|columnsOf| p10
  p3 -->|onMove| p10
  p6 -->|columnsOf| p11
  p3 -->|onMove| p11
  p8 -->|rootId| p11
  p10 -->|Inside| p11
  p9 -->|Left| p12
  p11 -->|Right| p12
  p1 -->|report| p13
  p13 -->|Top| p14
  p12 -->|Bottom| p14
```

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble({ first: example, storage: localStorage, reload: () => location.reload() })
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

検証したのは、001 のパーツを直さずに、古い版と壊れたデータを安全に開けるかです。結果は、**開けました。元のデータを残せないときは、開かずに止まりました**。

`node scripts/try-approach.mjs approaches/017-validated-loading /tmp/try` で、このファイルのコードを取り出し、型の確認・下の16のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **古い版から続けられる。** 版1・版2と、001 が保存した版の印がないデータを開いて動かし、開き直しても続きから始まった。
- **1件が壊れていても、残りを開ける。** 壊れたタスクは、動かした後も、開き直した後も、元の値のまま残った。
- **不規則に壊しても、黙って消えない。** 3,000通りに壊したところ、合わせて6,934件が `rejected` に入り、1,502通りで親を失ったタスクがまとめられた。どの場合も例外は出ず、開いた件数と `rejected` の件数の合計は、元の件数と同じだった。開いたデータでは ID が重ならず、親が子より前にあった。もう一度開いても、書き直しは起きなかった。
- **途中で失敗しても、元のデータが残る。** バックアップと `tasks` のどちらの書き込みで失敗させても、`tasks` は元のままで、容量を空けてから開くと変換できた。書く順番を逆にすると、このテストは失敗した。
- **変換の間違いは、型エラーになる。** 版を飛ばした変換と、新しいプロパティの検証忘れを確かめた。
- **パーツは独立している。** 15個のパーツの import は、`react`・`library/value`・`library/versions` だけだった。
- **Chromium でも動いた。** 壊れた版1・新しすぎる版・本物の `localStorage` の容量不足（278万文字）を開き、リロードして確かめた。

### Zustand の `persist` と比べる

Zustand には、`version` と `migrate` を持つ `persist` ミドルウェアがあります。同じデータを渡して動かしました（テストの「比較」）。

| | `persist`（`version` と `migrate` だけを使う） | この案 |
| --- | --- | --- |
| JSON が途中で切れている | 初期値で始まり、**次の更新で元のデータを上書きする** | 開かずに理由を出す。元のデータは残る |
| `migrate` で1件だけ例外が出る | 全部が読めず、初期値で始まる。**次の更新で上書きする** | その1件だけを分けて、残りを開く |
| 版は同じで、形が違う | 検証せず、そのまま store に入る | 検証して、読めない1件を分ける |

`persist` でも、`onRehydrateStorage` で失敗を受け取ったり、`merge` の中で検証したりすれば、近いことはできる見込みです。止める処理と、読めない分を残す処理は、自分で書くことになります。

### 速さを比べる

作った木を Chromium で開き、001 と比べました。「読み込みと組み立て」は `assemble` の時間、「開く」はそこからレイアウトまでの、9回の中央値です。「動かす」は、内側のカードを動かすクリックからレイアウトまでの40回の中央値です。単位はミリ秒で、案の順番を逆にして2回測り、2回の値を並べました。

| | 読み込みと組み立て | 開く | 動かす |
| --- | --- | --- | --- |
| 1,102件 001 | 1.4 / 1.0 | 63.6 / 53.8 | 5.1 / 4.6 |
| 1,102件 017 最新の版 | 10.0 / 9.2 | 68.2 / 56.5 | 5.4 / 4.3 |
| 1,102件 017 版1から変換 | 10.5 / 10.1 | 62.1 / 61.4 | 4.6 / 4.2 |
| 1,102件 017 1%が壊れている | 10.4 / 8.9 | 72.0 / 65.3 | 4.6 / 4.2 |
| 11,020件 001 | 4.7 / 4.0 | 96.1 / 88.7 | 17.1 / 17.5 |
| 11,020件 017 最新の版 | 39.4 / 39.4 | 116.9 / 119.5 | 18.0 / 16.7 |
| 11,020件 017 版1から変換 | 49.6 / 51.9 | 135.0 / 135.2 | 17.1 / 17.2 |
| 11,020件 017 1%が壊れている | 48.3 / 52.9 | 140.7 / 146.5 | 18.3 / 17.6 |

- 1,102件では、読み込みと組み立てが約8ミリ秒延びた。開く時間の全体では、測るたびのばらつきと同じくらいの差だった。
- 11,020件では、最新の版でも約35ミリ秒延びた。読み込みと組み立てには、選んだ枝を確かめるために先に計算した派生状態も入っている。その分は、001 では描画のときに計算する。開く時間の全体では、約20〜30ミリ秒の差になった。
- 動かす時間は、変わらなかった。

作りながら分かったこと：

- 1件ずつの検証だけでは足りなかった。上位のタスクが1件読めないと、その子は全部、親のないタスクになり、001 のボードのどこにも出てこない。
- 読めなかったタスクを別のキーに書くと、2つの書き込みの間で閉じたときに食い違う。同じキーに入れると、1回の `setItem` で済んだ。
- 選んだ枝のように、なくしても困らない値は、バックアップも報告も要らなかった。`checked-storage` の15行で済ませた。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { assemble, type Task } from './assemble'
import { example } from './example'
import { firstVersion, flag, nextVersion, object, text } from './library/versions'
import { arrangeTree } from './parts/arrange-tree'
import { countBelow } from './parts/count-below'
import { state } from './library/value'

afterEach(cleanup)

const memory = (first: Record<string, unknown> = {}) => {
  const kept = new Map(Object.entries(first).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]))
  return {
    kept,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: vi.fn((k: string, v: string): void => void kept.set(k, v)),
    removeItem: (k: string) => void kept.delete(k),
  }
}
const saved = (storage: ReturnType<typeof memory>) => JSON.parse(storage.kept.get('tasks')!)
const open = (storage: ReturnType<typeof memory>, reload = () => {}) => {
  const { Screen } = assemble({ first: example, storage, reload })
  render(<Screen />)
}
const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const columnOf = (title: string) => screen.queryByRole('article', { name: title })?.closest('section')?.ariaLabel
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const report = () => screen.queryByRole('status')?.textContent ?? ''

const v1 = example.map(({ id, parentId, title, status }) => ({ id, parent: parentId, name: title, done: status === 'done' }))
const v2 = example.map(({ id, parentId, title, status }) => ({ id, parentId, title, done: status === 'done' }))

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, code]) =>
    [...code.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(15)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|versions))$/.test(x))).toEqual([])
})

test('初めて開くと何も書かず、動かすと、版を付けて保存する。上位のタスクも動かせる', () => {
  const storage = memory()
  open(storage)
  expect(storage.setItem).not.toHaveBeenCalled()
  press('古いデータの移行を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(saved(storage)).toMatchObject({ version: 3, rejected: [] })
  cleanup()
  open(storage)
  expect(columnOf('古いデータの移行')).toBe('終わった')
  expect(report()).toBe('')
  expect(storage.kept.has('tasks:backup')).toBe(false)
})

test.each([
  ['版1（印なし）', v1, '版1のデータを、版3に変換した', 'これから'],
  ['版2', { version: 2, data: v2 }, '版2のデータを、版3に変換した', 'これから'],
  ['001 が保存したデータ（印なし）', example, '', '進行中'],
])('%s を開いて、続きから操作できる', (_, data, fix, column) => {
  const storage = memory({ tasks: data, picked: '"t4"' })
  open(storage)
  expect(report()).toContain(fix)
  expect(branch(/^入力の確認/).getAttribute('aria-pressed')).toBe('true')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  expect(columnOf('在庫との照合')).toBe(column)
  if (fix) expect(storage.kept.get('tasks:backup')).toBe(JSON.stringify(data))
  press('与信の照合を進行中へ')
  expect(saved(storage).version).toBe(3)
  cleanup()
  open(storage)
  expect(report()).toBe('')
  expect(columnOf('与信の照合')).toBe('進行中')
})

test('1件が壊れていても残りを開き、動かした後も、壊れた1件を元の値のまま残す', () => {
  const broken = { ...example[5]!, status: 'doign' }
  const storage = memory({ tasks: { version: 3, rejected: [], data: example.with(5, broken as unknown as Task) } })
  open(storage)
  expect(report()).toContain('読めなかったタスク 1件')
  expect(report()).toContain('status がtodo・doing・doneではない')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 6')
  press('古いデータの移行を終わったへ')
  expect(saved(storage).rejected).toEqual([{ value: broken, reason: 'status がtodo・doing・doneではない' }])
  cleanup()
  open(storage)
  expect(report()).toBe('読めなかったタスク 1件status がtodo・doing・doneではない：' + JSON.stringify(broken))
})

test('上位のタスクが読めなければ、子を「親が見つからないタスク」の下に集めて、動かせるようにする', () => {
  const storage = memory({ tasks: example.with(7, { ...example[7]!, title: null } as unknown as Task) })
  open(storage)
  fireEvent.click(branch(/^親が見つからないタスク 0 \/ 2$/))
  press('受注の移行を終わったへ')
  expect(branch(/^親が見つからないタスク/).textContent).toBe('親が見つからないタスク 1 / 2')
  cleanup()
  open(storage)
  expect(columnOf('受注の移行')).toBe('終わった')
  expect(screen.getAllByRole('button', { name: /^親が見つからないタスク/ })).toHaveLength(1)
})

test('循環・ID の重複・親より前にある子を直す', () => {
  const task = (id: string, parentId: string | null): Task => ({ id, parentId, title: id, status: 'todo' })
  const lost = task('lost', null)
  const run = (...all: Task[]) => {
    const { items, rejected, fixes } = arrangeTree(lost)(all)
    return { items: items.map((t) => `${t.parentId ?? ''}>${t.id}`), rejected: rejected.length, fixes: fixes.length }
  }
  expect(run(task('a', null), task('b', 'a'))).toEqual({ items: ['>a', 'a>b'], rejected: 0, fixes: 0 })
  expect(run(task('b', 'a'), task('a', null))).toEqual({ items: ['>a', 'a>b'], rejected: 0, fixes: 1 })
  expect(run(task('r', null), task('a', 'b'), task('b', 'a'))).toEqual({
    items: ['>r', '>lost', 'lost>b', 'b>a'],
    rejected: 0,
    fixes: 1,
  })
  expect(run(task('a', null), task('b', 'a'), task('b', null))).toEqual({ items: ['>a', 'a>b'], rejected: 1, fixes: 0 })
})

test.each([
  ['途中で切れた JSON', '{"version":3,"data":[{"id"', /JSON/],
  ['新しすぎる版', { version: 4, data: [] }, /新しい版（版4）/],
  ['配列ではない', { version: 3, data: {} }, /配列ではない/],
  ['1件も読めない', { version: 3, data: [{ id: 1 }] }, /1件もない/],
])('%s は開かず、データを書き換えない。選べば、バックアップを残して最初から始められる', (_, data, reason) => {
  const storage = memory({ tasks: data })
  const before = storage.kept.get('tasks')
  const reload = vi.fn()
  open(storage, reload)
  expect(screen.getByRole('alert').textContent).toMatch(reason)
  expect(storage.setItem).not.toHaveBeenCalled()
  press('バックアップを残して、最初のデータで始める')
  expect(reload).toHaveBeenCalledOnce()
  expect(storage.kept.get('tasks:backup')).toBe(before)
  cleanup()
  open(storage)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
})

test('変換した後の書き込みが、何回目で失敗しても、元のデータが残り、開き直せる', () => {
  for (const failAt of [1, 2]) {
    const storage = memory({ tasks: v1 })
    const before = storage.kept.get('tasks')!
    let calls = 0
    const full = {
      ...storage,
      setItem: vi.fn((k: string, v: string): void => {
        if (++calls === failAt) throw new Error('QuotaExceededError')
        storage.kept.set(k, v)
      }),
    }
    open(full)
    expect(screen.getByRole('alert').textContent).toContain('QuotaExceededError')
    expect(storage.kept.get('tasks')).toBe(before)
    cleanup()
    open(storage)
    expect(report()).toContain('版1のデータを、版3に変換した')
    cleanup()
  }
})

let seed = 1
const random = (n: number) => {
  seed = (seed * 48271) % 2147483647
  return seed % n
}
const JUNK = [null, 0, '', 'todo', 't1', 't5', 'lost', true, [], {}, 'x'.repeat(5)]

test('不規則に壊しても、例外を出さずに開き、どのタスクも、開いた分か読めなかった分のどちらかに残る', () => {
  const total = { failed: 0, rejected: 0, moved: 0 }
  for (let round = 0; round < 3000; round++) {
    const version = 1 + random(3)
    const data: unknown[] = structuredClone([v1, v2, example][version - 1]!)
    for (let n = random(6); n >= 0; n--) {
      const at = random(data.length)
      const item = data[at]
      const action = random(5)
      if (action === 0) data[at] = structuredClone(JUNK[random(JUNK.length)])
      else if (action === 1) data.splice(random(data.length), 0, structuredClone(item))
      else if (action === 2) data.push(data.splice(at, 1)[0])
      else if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
        const keys = Object.keys(item)
        const key = keys[random(keys.length)] ?? 'id'
        if (action === 3) delete (item as Record<string, unknown>)[key]
        else (item as Record<string, unknown>)[key] = JUNK[random(JUNK.length)]
      }
    }
    const storage = memory({ tasks: { version, rejected: [], data } })
    const before = storage.kept.get('tasks')
    const { Screen, diagram } = assemble({ first: example, storage, reload: () => {} })
    expect(Screen).toBeDefined()
    if (diagram().includes('開けなかった画面')) {
      total.failed++
      expect(storage.kept.get('tasks')).toBe(before)
      continue
    }
    const after = saved(storage) as { data: Task[]; rejected: { value: unknown }[] }
    const items = after.data.filter((t) => t.id !== 'lost')
    const countLost = (all: unknown[]) => all.filter((t) => (t as Task | null)?.id === 'lost').length
    // 件数が合う。まとめるためのタスク lost は、元からあった分だけを数える
    const holder = after.data.length - items.length
    const fromStart = countLost(data) > countLost(after.rejected.map((r) => r.value)) ? holder : 0
    expect(items.length + after.rejected.length + fromStart).toBe(data.length)
    // 001 のパーツが前提にしていること：ID が重ならず、親は子より前にある
    const seen = new Set<string | null>([null])
    for (const t of after.data) {
      expect(seen.has(t.parentId) && !seen.has(t.id)).toBe(true)
      seen.add(t.id)
    }
    expect(countBelow({ items: state(after.data).value }).counts.getState().size).toBe(after.data.length)
    total.rejected += after.rejected.length
    if (holder > 0) total.moved++
    // もう一度開いても、何も変わらない
    const first = storage.kept.get('tasks')
    storage.setItem.mockClear()
    assemble({ first: example, storage, reload: () => {} })
    if (first !== before) expect(storage.setItem).not.toHaveBeenCalled()
  }
  expect(Math.min(total.rejected, total.moved)).toBeGreaterThan(500)
})

test('比較：Zustand の persist は、読めないデータと、migrate で例外が出たデータを、次の更新で上書きする', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const start = (text: string) => {
    const storage = memory({ s: text })
    const store = create<{ tasks: unknown[] }>()(
      persist(() => ({ tasks: [] as unknown[] }), {
        name: 's',
        version: 3,
        storage: createJSONStorage(() => storage),
        migrate: (old) => {
          const { tasks } = old as { tasks: { name: string }[] }
          return { tasks: tasks.map((t) => ({ title: t.name.trim() })) }
        },
      }),
    )
    return { storage, store }
  }
  for (const text of ['{"state":{"tasks":[{"na', '{"state":{"tasks":[{"name":"a"},{"name":null}]},"version":1}']) {
    const { storage, store } = start(text)
    expect(store.getState().tasks).toEqual([])
    expect(storage.kept.get('s')).toBe(text)
    store.setState({ tasks: ['new'] })
    expect(storage.kept.get('s')).not.toContain('"na')
  }
  // 版が同じなら、形を調べずに使う
  const same = start('{"state":{"tasks":"broken"},"version":3}')
  expect(same.store.getState().tasks).toBe('broken')
  error.mockRestore()
})

test('変換の段の抜けや、型の違いは、型エラーになる', () => {
  type A = { name: string }
  type B = { title: string }
  type C = { title: string; done: boolean }
  const a = firstVersion<A>(object({ name: text }))
  const b = nextVersion(a, ({ name }): B => ({ title: name }), object<B>({ title: text }))
  // @ts-expect-error 版2を飛ばして、版1に、版2からの変換をつないだ
  void (() => nextVersion(a, (old: B): C => ({ ...old, done: false }), object<C>({ title: text, done: flag })))
  // @ts-expect-error 新しい版のプロパティを調べ忘れた
  void (() => nextVersion(b, (old): C => ({ ...old, done: false }), object<C>({ title: text })))
  const storage = memory()
  // @ts-expect-error 001 のように storage だけでは開けない。読み直す関数が要る
  void (() => assemble({ first: example, storage }))
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [011 JSON の設定](../011-json-config/README.md) | [014 例外の隔離](../014-error-isolation/README.md) | 017 この案 |
| --- | --- | --- | --- | --- |
| 検証するもの | なし | 組み立ての設定 | なし | 保存したタスク |
| 壊れたデータがあると | 例外が出るか、件数や表示が崩れる | タスクは検証しない | 例外を出したパーツを、エラーの表示に置きかえる | 開く前に分け、残りだけをパーツに渡す |
| 保存データの形を変えるとき | 古いデータを読めない | 古いデータを読めない | 古いデータを読めない | 版と変換を1つずつ足す |

014 と、この案は、受け持つところが違います。014 はコードの不具合で出た例外を、この案はデータの不具合を扱います。

検証には Zod や Valibot のようなライブラリも使えます。技術スタックを変えないため、使う分だけを書きました。`Reader<T>` は `(raw: unknown) => T` という関数なので、Zod なら `schema.parse` をそのまま渡せる見込みです。

## 弱い点とオーナーの指摘

弱い点：

- **前のバージョンのアプリを開いたままのタブが、新しい形を上書きする。** 001 の形で書かれると、版の印と `rejected` が消え、次に開いても何も報告されない。Chromium で、001 の形のデータを上書きして確かめた。A-018（#269）のように、書くタブを1つにする仕組みと合わせる必要がある。
- **子が全部読めなかった上位のタスクは、作業として数えられる。** 「子を持たないタスクが作業」という 001 の決まりのため。その枝の件数は、元と合わなくなる。
- **読めなかったタスクを、画面で直したり、捨てたりできない。** 理由と元の値を見せるだけで、報告は出続ける。
- **直した内容を1件ずつ1行で出す。** 子の多い上位のタスクが1件読めないと、報告がその子の数だけ長くなる。
- **バックアップは1つだけ。** 次に書き直すと、前のバックアップは消える。バックアップから戻すボタンもない。
- **保存データとほぼ同じ大きさの空きが要る。** 本物の `localStorage` では、278万文字の版1を開けなかった。最初のデータで始めるボタンも、バックアップを書けないので効かず、失敗したことも画面に出ない。元のデータは、画面の文字列をコピーすれば取り出せる。
- **変換は1件ずつしかできない。** 1件を2件に分ける、入れ子を平らな一覧にする、といった、全体を見る変換は書けない。
- **古い版の型と変換を消せない。** いつ保存したデータが残っているかは、分からない。
- **ID が重複したタスクは、変換した後の形で残る。** 重複は、変換した後に見つけるため。
- **意味の間違いは見つからない。** 名前の取り違えのように、形も木も正しいデータは、そのまま開く。

オーナーの指摘：まだありません。
