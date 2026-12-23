# 018 1つのタブだけがイベントを保存し、ほかのタブは操作を頼む

## 狙い

同じアプリを開いた複数のタブから1つをリーダーに選び、操作の実行とイベントの保存をそのタブだけで行う、シングルリーダーのイベントソーシングのアーキテクチャです。

- **構成**：015 のスナップショット付きイベントソーシングに、リーダーの選出（Web Locks）と、タブの間の通信（BroadcastChannel）を足す。足すのは共通ライブラリだけで、パーツは 015 のまま使う
- **状態の持ち方**：正本は localStorage のスナップショットとイベントで、書き込むのはリーダーだけ。ほかのタブは、同じイベントの並びをメモリーに複製し、派生状態は各タブが計算する。選んだ枝は、タブごとに持つ
- **データフロー**：UI → コールバック → リーダーに操作を頼む → リーダーが最新の state で操作のパーツを実行 → イベントを保存 → 全部のタブに送信 → reducer → Props → UI の単方向
- **依存の向き**：パーツどうしは import しない。パーツは、どのタブで動いているかも、通信があることも知らない。`assemble.tsx` が、操作の関数を、リーダーで実行する関数に変えて UI に渡す
- **トレードオフ**：どのタブで動かしても操作が消えず、順番を1つのタブが決めるので、競合の解決が要らない。一方、リーダーでないタブは返事が届くまで画面が変わらず、リーダーのタブが止まると、全部のタブで動かせなくなる

## 全体の形

```mermaid
flowchart LR
  subgraph F["ほかのタブ"]
    direction LR
    FV["Board / UndoButtons"] -->|"onMove / onUndo"| FS["share した関数"]
    FL["events（複製）"] --> FT["reducer と派生状態"] -->|Props| FV
  end
  subgraph L["リーダーのタブ（ロックを持つ）"]
    direction LR
    LR1["run"] --> LM["move-branch / undo-redo"]
    LM -->|append| LE["events"]
    LE --> LT["reducer と派生状態"] -->|Props| LV["UI"]
    LV -->|"onMove / onUndo"| LR1
  end
  FS -->|"request（操作の名前と引数）"| LR1
  LE -->|"done（足したイベント）"| FL
  LE -->|setItem| D[("localStorage<br/>snapshot と events")]
  D -.->|"引き継ぐときだけ読む"| FL
```

タブの間で送るメッセージは4種類です。

| メッセージ | 送るタブ | 中身 |
| --- | --- | --- |
| `join` | 開いたばかりのタブ | いまの state がほしい |
| `state` | リーダー | スナップショットと、その後の全部のイベント。`newLeader` は、引き継いだ直後かどうか |
| `request` | ほかのタブ | 操作の ID・名前・引数。例：`move`、`['t2', 'done']` |
| `done` | リーダー | 操作の ID、足したイベント、失敗した理由 |

保存データのキーは 015 と同じです（`events/snapshot`・`events/番号`・`picked`）。イベントに `request`（操作の ID）を足しました。

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. **localStorage のイベントに書き込むのは、ロックを持つタブだけ。** `picked` は、どのタブも書く。
3. **頼むのは、イベントではなく操作。** ほかのタブで作ったイベントは、少し古い state から作られている。操作の名前と引数を送り、リーダーが最新の state で実行する。
4. **1回の操作で追加できるイベントは1件だけ。** 操作の ID をイベントと同じ `setItem` で保存するので、「実行したが、ID は残っていない」という状態がない。
5. **古いイベントをまとめるのは、ほかのタブが開いていないときだけ。** 開いているタブどうしのスナップショットが違うと、取り消せる範囲が食い違う。

### タブを閉じたとき

ロックは、タブを閉じても、プロセスが落ちても、ブラウザーが解放します。待っていたタブの1つがロックを受け取り、次の順に引き継ぎます。

1. 前のリーダーが保存し、まだ受け取っていないイベントを localStorage から読む。
2. `state` を全部のタブに送る。
3. ほかのタブは、頼んで返事のない操作のうち、`state` のイベントに ID がないものだけを頼み直す。
4. リーダーは、同じ ID の操作を2度は実行しない。

## 共通ライブラリ

4ファイル、合わせて293行です（015 は139行）。`value.ts` と、`event-log.ts` の `replay` は 015 と同じです。015 の `event-log.ts` のうち、localStorage の読み書きは `event-store.ts` に分けました。

**`library/event-log.ts`** 操作の依頼・実行・引き継ぎと、イベントからの計算

```ts
import type { Logged, Snapshot } from './event-store'
import { derive, state, type Value } from './value'

type Message<E, S> =
  | { type: 'join' }
  | { type: 'state'; base: Snapshot<S>; events: Logged<E>[]; newLeader: boolean }
  | { type: 'request'; id: string; name: string; args: unknown[] }
  | { type: 'done'; id: string; from: number; events: Logged<E>[]; error: string | null }

/** BroadcastChannel のうち、使うものだけ。送ったものは、自分のほかの全部のタブに届く。 */
export type Channel = { postMessage: (message: unknown) => void; onmessage: ((event: MessageEvent) => void) | null }

export type Tabs = {
  /** ロックを取り、タブを閉じるまで持ち続ける。ifAvailable なら待たずに、取れたかどうかを返す。 */
  lock: (ifAvailable: boolean) => Promise<boolean>
  channel: Channel
  newId: () => string
}

type Needs<E, S> = {
  store: {
    load: () => { base: Snapshot<S>; saved: Logged<E>[] }
    loadAndCompact: () => { base: Snapshot<S>; saved: Logged<E>[] }
    readFrom: (from: number) => Logged<E>[]
    write: (number: number, event: Logged<E>) => void
  }
  tabs: Tabs
  now: () => number
}

type Actions = Record<string, (...args: never[]) => void>

/** 全部のタブで同じイベントの並び。ロックを持つタブ（リーダー）だけが操作を実行し、イベントを保存する。 */
export const openEventLog = async <E extends { type: string }, S>({ store, tabs, now }: Needs<E, S>) => {
  const { value: events, set } = state<Logged<E>[]>([])
  /** waiting は、頼んで返事を待っている操作の件数。error は、最後の操作が失敗した理由 */
  const { value: status, set: setStatus } = state({ leading: false, waiting: 0, error: null as string | null })
  const opened = Promise.withResolvers<Snapshot<S>>()
  const me = tabs.newId()
  let base: Snapshot<S> | undefined
  let actions: Actions = {}
  let requested = 0
  /** このタブで頼み、まだ結果を受け取っていない操作 */
  const pending = new Map<string, { name: string; args: unknown[] }>()
  /** リーダーが実行した操作の ID。送り直されたものを、もう一度実行しないため。 */
  let handled = new Set<string>()
  /** リーダーがいま実行している操作の ID */
  let running: string | undefined

  const send = (message: Message<E, S>) => tabs.channel.postMessage(message)
  const start = (first: Snapshot<S>, saved: Logged<E>[]) => {
    base = first
    set(saved)
    opened.resolve(first)
  }
  const count = () => base!.count + events.getState().length
  /** 通し番号が from から続くイベントのうち、まだ持っていないものを足す */
  const take = (from: number, incoming: Logged<E>[]) => {
    const added = incoming.slice(count() - from)
    if (added.length > 0) set([...events.getState(), ...added])
    for (const { request } of incoming) settle(request, null)
  }
  const settle = (id: string, error: string | null) => {
    if (pending.delete(id)) setStatus({ ...status.getState(), waiting: pending.size, error })
  }

  /** リーダーだけが呼ぶ。操作を最新の state で実行し、足したイベントと結果を全部のタブに送る。 */
  const run = (id: string, name: string, args: unknown[]) => {
    if (handled.has(id)) return
    handled.add(id)
    const from = count()
    let error: string | null = null
    running = id
    try {
      actions[name]!(...(args as never[]))
    } catch (e) {
      error = String(e)
    }
    running = undefined
    send({ type: 'done', id, from, events: events.getState().slice(from - base!.count), error })
    settle(id, error)
  }
  /** パーツに渡す。イベントを1件保存する。 */
  const append = (event: E) => {
    // 1件ごとに保存するので、2件目の前に閉じると、操作の半分だけが残ってしまう
    if (running === undefined) throw new Error('イベントは、1回の操作で1件だけ追加できる')
    const logged = { ...event, at: now(), request: running }
    // 保存に失敗したら例外になり、state も変わらない
    store.write(count(), logged)
    running = undefined
    set([...events.getState(), logged])
  }

  const lead = (alone: boolean) => {
    if (base) take(count(), store.readFrom(count()))
    else {
      const { base: first, saved } = alone ? store.loadAndCompact() : store.load()
      start(first, saved)
    }
    handled = new Set(events.getState().map((e) => e.request))
    setStatus({ ...status.getState(), leading: true })
    send({ type: 'state', base: base!, events: events.getState(), newLeader: true })
    for (const [id, { name, args }] of pending) run(id, name, args)
  }

  tabs.channel.onmessage = ({ data }: MessageEvent<Message<E, S>>) => {
    if (status.getState().leading) {
      if (data.type === 'join') send({ type: 'state', base: base!, events: events.getState(), newLeader: false })
      if (data.type === 'request') run(data.id, data.name, data.args)
    } else if (data.type === 'state') {
      if (base) take(data.base.count, data.events)
      else start(data.base, data.events)
      // 前のリーダーに頼んだまま、結果が残っていない操作を頼み直す
      if (data.newLeader) for (const [id, request] of pending) send({ type: 'request', id, ...request })
    } else if (data.type === 'done' && base) {
      take(data.from, data.events)
      settle(data.id, data.error)
    }
  }

  if (await tabs.lock(true)) lead(true)
  else {
    // リーダーが閉じるのを待つ列に並んでから、いまの state をもらう
    void tabs.lock(false).then(() => lead(false))
    send({ type: 'join' })
  }

  /** 操作の関数を、リーダーで実行する関数に変える。結果は、events が変わることで分かる。 */
  const share = <A extends Actions>(own: A): { [Name in keyof A]: (...args: Parameters<A[Name]>) => void } => {
    actions = own
    const shared = Object.keys(own).map((name) => {
      const request = (...args: unknown[]) => {
        const id = `${me}/${requested++}`
        // 複製できない引数は、ここで例外になる
        if (!status.getState().leading) send({ type: 'request', id, name, args })
        pending.set(id, { name, args })
        setStatus({ ...status.getState(), waiting: pending.size })
        if (status.getState().leading) run(id, name, args)
      }
      return [name, request]
    })
    return Object.fromEntries(shared)
  }
  return { base: (await opened.promise).state, events, status, append, share }
}

/** 途中の state を、この件数ごとにメモリーに残す。取り消したときに、最初から計算し直さないため。 */
const CHECKPOINT_EVERY = 100

/** イベントを古い順に reducer へ渡し、いまの state を計算する。前回と同じ部分は計算し直さない。 */
export const replay = <E, S>(events: Value<E[]>, first: S, reducer: (state: S, event: E) => S): Value<S> => {
  let applied: E[] = []
  let latest = { count: 0, state: first }
  let checkpoints = [latest]
  return derive([events], (all) => {
    let same = 0
    while (same < applied.length && applied[same] === all[same]) same++
    checkpoints = checkpoints.filter(({ count }) => count <= same)
    let { count, state } = latest.count <= same ? latest : checkpoints.at(-1)!
    for (const event of all.slice(count)) {
      state = reducer(state, event)
      count++
      if (count % CHECKPOINT_EVERY === 0) checkpoints.push({ count, state })
    }
    applied = all
    latest = { count, state }
    return state
  })
}
```

- **`share` が、操作の関数を同じ引数の関数に変える。** リーダーではそのまま実行し、ほかのタブでは名前と引数を送る。引数の型は、元のパーツの関数から決まる。
- **通し番号で、重なった分を飛ばす。** `take` は、持っていないイベントだけを足す。前のリーダーの `done` が後から届いても、2度足すことはない。
- **引き継いだときに、保存済みの操作の ID を `handled` に入れる。** 送った `request` が、引き継ぎの後に遅れて届くことがあるため。

**`library/event-store.ts`** スナップショットとイベントの読み書き。まとめ方は 015 と同じ

```ts
/** 保存したイベント。at は追加した時刻（エポックからのミリ秒）、request は頼んだ操作の ID。 */
export type Logged<E> = E & { at: number; request: string }

/** はじめの count 件のイベントを当てはめた state。その count 件は、保存データから消してよい。 */
export type Snapshot<S> = { count: number; state: S }

type Needs<E, S> = {
  key: string
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  first: S
  /** 開いたときに、イベントがこの件数以上あれば、古いものをスナップショットにまとめる */
  compactAt: number
  /** 先頭から何件をまとめてよいか。残したイベントだけで、続きを計算できるところで切る */
  cutOf: (events: Logged<E>[]) => number
  /** state にイベントを順に当てはめる */
  fold: (state: S, events: Logged<E>[]) => S
}

/** スナップショットとイベントの読み書き。どのタブが書いてよいかは、ここでは決めない。 */
export const createEventStore = <E extends { type: string }, S>(needs: Needs<E, S>) => {
  const { key, storage, first, compactAt, cutOf, fold } = needs

  /** スナップショットに入ったイベントを消す。途中で閉じても残りが続き番号になるように、古い順に消す。 */
  const removeBefore = (count: number) => {
    let from = count
    while (storage.getItem(`${key}/${from - 1}`) !== null) from--
    for (let i = from; i < count; i++) storage.removeItem(`${key}/${i}`)
  }
  /** 通し番号が from 以降のイベント */
  const readFrom = (from: number) => {
    const saved: Logged<E>[] = []
    for (;;) {
      const event = storage.getItem(`${key}/${from + saved.length}`)
      if (event === null) return saved
      saved.push(JSON.parse(event))
    }
  }
  const load = (): { base: Snapshot<S>; saved: Logged<E>[] } => {
    const text = storage.getItem(`${key}/snapshot`)
    const base: Snapshot<S> = text === null ? { count: 0, state: first } : JSON.parse(text)
    return { base, saved: readFrom(base.count) }
  }
  /** 読み込んで、古いイベントをまとめる。ほかのタブが開いていないときにだけ呼ぶ。 */
  const loadAndCompact = (): ReturnType<typeof load> => {
    const { base, saved } = load()
    // 前回、消している途中で閉じていたら、残りを消す
    removeBefore(base.count)
    const cut = saved.length < compactAt ? 0 : cutOf(saved)
    if (cut === 0) return { base, saved }
    const next = { count: base.count + cut, state: fold(base.state, saved.slice(0, cut)) }
    try {
      storage.setItem(`${key}/snapshot`, JSON.stringify(next))
    } catch {
      // 容量不足。イベントは全部残っているので、まとめずに開く
      return { base, saved }
    }
    // 消すのは、スナップショットを書いた後
    removeBefore(next.count)
    return { base: next, saved: saved.slice(cut) }
  }
  const write = (number: number, event: Logged<E>) => storage.setItem(`${key}/${number}`, JSON.stringify(event))
  return { load, loadAndCompact, readFrom, write }
}
```

`load` は読むだけです。片付けとまとめは `loadAndCompact` に分け、ロックを待たずに取れたとき、つまり、持っているタブも待っているタブもないときにだけ呼びます。

**`library/browser-tabs.ts`** Web Locks と BroadcastChannel

```ts
import type { Tabs } from './event-log'

/** ブラウザーの Web Locks と BroadcastChannel。どちらも、同じオリジンのタブの間だけで働く。 */
export const browserTabs = (name: string): Tabs => ({
  lock: (ifAvailable) =>
    new Promise((resolve) => {
      void navigator.locks.request(name, { ifAvailable }, (lock) => {
        resolve(lock !== null)
        // 終わらない Promise を返して、タブを閉じるまでロックを持ち続ける
        return lock && new Promise<void>(() => {})
      })
    }),
  channel: new BroadcastChannel(name),
  newId: () => crypto.randomUUID(),
})
```

テストでは、これを偽のブラウザーに差しかえます。Web Locks は secure context（HTTPS か localhost）でだけ使えます。

**`library/value.ts`** 009 と同じ

```ts
import { useStore } from 'zustand'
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

/** 値を購読し、変わったら再レンダリングする。 */
export const useValue = <T>(value: Value<T>): T => useStore(value)
```

## パーツ群

14個です。足したのは `TabStatus` だけで、**13個は 015 のコードを1文字も直していません。**

| パーツ | 種類 | 引数（UI は Props） | 戻り値 |
| --- | --- | --- | --- |
| `TabStatus`（足した） | UI | `leading` `waiting` `error` | |
| `undoable-tail` | 純粋関数 | `keep` | `cutOf` |
| `current-tasks` | 派生状態（reducer） | `events` `first` | `tasks` |
| `undo-redo` | 派生状態とアクション | `events` `append` | `active` `canUndo` `canRedo` `undo` `redo` |
| `move-branch` | アクション | `tasks` `append` | `move` |
| `move-lines` | 派生状態 | `events` `tasks` `limit` | `lines` |
| `saved-value` | 状態 | `key` `first` `storage` | `value` `set` |
| `count-below` | 派生状態 | `items` | `counts` |
| `branch-rows` | 派生状態 | `items` `counts` | `rows` |
| `status-columns` | 派生状態 | `items` `counts` | `columnsOf` |
| `BranchList` | UI | `rows` `pickedId` `onPick` | |
| `Board` | UI | `rootId` `columnsOf` `onMove` `Inside` | |
| `UndoButtons` | UI | `canUndo` `canRedo` `onUndo` `onRedo` | |
| `MoveLog` | UI | `lines` | |

### 足したパーツ

**`parts/TabStatus.tsx`**

```tsx
type Props = { leading: boolean; waiting: number; error: string | null }

export const TabStatus = ({ leading, waiting, error }: Props) => {
  return (
    <div style={{ marginBottom: 8, fontSize: 13 }}>
      <span role="status">
        {leading ? 'このタブが保存している' : '別のタブが保存している'}
        {waiting > 0 && `（返事待ち ${waiting}件）`}
      </span>
      {error !== null && <p role="alert">操作を保存できませんでした：{error}</p>}
    </div>
  )
}
```

### 015 と同じパーツ

**`parts/undoable-tail.ts`**

```ts
type Event = { type: 'moved' | 'undone' | 'redone' }

/** 新しいほうから keep 回の移動を取り消せるように残し、それより前を消してよいとする。 */
export const undoableTail = ({ keep }: { keep: number }) => {
  const cutOf = (events: Event[]) => {
    // events[i] から後だけを残すとして、取り消せる移動の数と、i より前に必要な移動・取り消しの数
    let undoable = 0
    let movesBefore = 0
    let undosBefore = 0
    for (let i = events.length - 1; i >= 0; i--) {
      const { type } = events[i]!
      if (type === 'undone') {
        undoable--
        movesBefore++
        undosBefore = Math.max(undosBefore - 1, 0)
      } else {
        undoable++
        movesBefore = Math.max(movesBefore - 1, 0)
        if (type === 'redone') undosBefore++
      }
      if (undoable >= keep && movesBefore === 0 && undosBefore === 0) return i
    }
    return 0
  }
  return { cutOf }
}
```

**`parts/current-tasks.ts`**

```ts
import { replay } from '../library/event-log'
import type { Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Moved = { type: 'moved'; leaves: string[]; to: Status }
type Needs<T> = { events: Value<Moved[]>; first: T[] }

/** 最初のタスクに、動かしたイベントを古い順に当てはめて、いまのタスクを計算する。 */
export const currentTasks = <T extends { id: string; status: Status }>({ events, first }: Needs<T>) => {
  const tasks = replay(events, first, (all, { leaves, to }) => {
    const moving = new Set(leaves)
    return all.map((t) => (moving.has(t.id) ? { ...t, status: to } : t))
  })
  return { tasks }
}
```

**`parts/undo-redo.ts`**

```ts
import { derive, type Value } from '../library/value'

type Mark = { type: 'undone' } | { type: 'redone' }
type Needs<E> = { events: Value<(E | Mark)[]>; append: (event: Mark) => void }

const isMark = (event: { type: string }): event is Mark => event.type === 'undone' || event.type === 'redone'

/** 取り消しも、イベントとして追加する。active は、取り消されたイベントを除いた並び。 */
export const undoRedo = <E extends { type: string }>({ events, append }: Needs<E>) => {
  const stacks = derive([events], (all) => {
    const active: E[] = []
    let undone: E[] = []
    for (const event of all) {
      if (!isMark(event)) {
        active.push(event)
        // 取り消した後に新しく動かしたら、前の取り消しは、もうやり直せない
        undone = []
      } else if (event.type === 'undone') undone.push(active.pop()!)
      else active.push(undone.pop()!)
    }
    return { active, undone }
  })
  const canUndo = derive([stacks], ({ active }) => active.length > 0)
  const canRedo = derive([stacks], ({ undone }) => undone.length > 0)
  return {
    active: derive([stacks], ({ active }) => active),
    canUndo,
    canRedo,
    undo: () => canUndo.getState() && append({ type: 'undone' }),
    redo: () => canRedo.getState() && append({ type: 'redone' }),
  }
}
```

**`parts/move-branch.ts`**

```ts
import type { Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Item = { id: string; parentId: string | null; status: Status }
/** leaves は、実際に status が変わった末端のタスク */
type Moved = { type: 'moved'; id: string; to: Status; leaves: string[] }
type Needs = { tasks: Value<Item[]>; append: (event: Moved) => void }

/** 枝を動かす。どの作業が変わるかをここで決め、state は更新せずに、イベントを追加する。 */
export const moveBranch = ({ tasks, append }: Needs) => {
  const move = (id: string, to: Status) => {
    const all = tasks.getState()
    const parents = new Set(all.map((t) => t.parentId))
    const branch = new Set([id])
    // 親は子より前に並んでいる
    for (const t of all) if (t.parentId !== null && branch.has(t.parentId)) branch.add(t.id)
    const below = all.filter((t) => branch.has(t.id) && !parents.has(t.id))
    // 上位を「進行中」にしても、済んだ作業は戻さない
    const keepDone = to === 'doing' && below.some((t) => t.status !== 'done')
    const leaves = below.filter((t) => t.status !== to && !(keepDone && t.status === 'done')).map((t) => t.id)
    if (leaves.length > 0) append({ type: 'moved', id, to, leaves })
  }
  return { move }
}
```

**`parts/move-lines.ts`**

```ts
import { derive, type Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Event = { at: number } & (
  | { type: 'moved'; id: string; to: Status; leaves: string[] }
  | { type: 'undone' }
  | { type: 'redone' }
)
type Needs = { events: Value<Event[]>; tasks: Value<{ id: string; title: string }[]>; limit: number }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

/** 新しい順に limit 件を、表示する文にする。取り消した操作も、記録には残る。 */
export const moveLines = ({ events, tasks, limit }: Needs) => {
  const lines = derive([events, tasks], (all, now) => {
    const titles = new Map(now.map((t) => [t.id, t.title]))
    const textOf = (event: Event) => {
      if (event.type === 'undone') return '取り消した'
      if (event.type === 'redone') return 'やり直した'
      return `${titles.get(event.id)}を${LABELS[event.to]}へ（作業${event.leaves.length}件）`
    }
    const start = Math.max(all.length - limit, 0)
    return all
      .slice(start)
      .map((event, i) => ({ id: start + i, at: event.at, text: textOf(event) }))
      .reverse()
  })
  return { lines }
}
```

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

**`parts/UndoButtons.tsx`**

```tsx
type Props = { canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void }

export const UndoButtons = ({ canUndo, canRedo, onUndo, onRedo }: Props) => {
  return (
    <div style={{ marginBottom: 8 }}>
      <button disabled={!canUndo} onClick={onUndo}>
        取り消す
      </button>{' '}
      <button disabled={!canRedo} onClick={onRedo}>
        やり直す
      </button>
    </div>
  )
}
```

**`parts/MoveLog.tsx`**

```tsx
type Line = { id: number; at: number; text: string }

const TIME = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' })

export const MoveLog = ({ lines }: { lines: Line[] }) => {
  return (
    <ol aria-label="動かした記録" style={{ listStyle: 'none', padding: 0, fontSize: 13 }}>
      {lines.map((line) => (
        <li key={line.id}>
          <time dateTime={new Date(line.at).toISOString()}>{TIME.format(line.at)}</time> <span>{line.text}</span>
        </li>
      ))}
    </ol>
  )
}
```

## 組み立て

015 からの変更は、+19 −14 です。`move`・`undo`・`redo` を `share` に渡し、戻り値の関数を UI に渡します。最初の state がリーダーから届くのを待つので、`assemble` は非同期になりました。

**`assemble.tsx`**

```tsx
import { openEventLog, type Tabs } from './library/event-log'
import { createEventStore } from './library/event-store'
import { state, useValue } from './library/value'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { currentTasks } from './parts/current-tasks'
import { moveBranch } from './parts/move-branch'
import { moveLines } from './parts/move-lines'
import { MoveLog } from './parts/MoveLog'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TabStatus } from './parts/TabStatus'
import { undoableTail } from './parts/undoable-tail'
import { undoRedo } from './parts/undo-redo'
import { UndoButtons } from './parts/UndoButtons'

type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status }

/** 保存するイベント。過去のイベントも読み続けるので、いちど保存した形は変えられない。 */
type Moved = { type: 'moved'; id: string; to: Status; leaves: string[] }
type TaskEvent = Moved | { type: 'undone' } | { type: 'redone' }

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
/** compactAt 件以上たまっていたら、開いたときに、移動を keep 回取り消せる分だけを残してまとめる */
const LIMITS = { compactAt: 500, keep: 100 }

/** スナップショットに入れるタスク。画面と同じパーツで計算する。 */
const fold = (base: Task[], events: TaskEvent[]) => {
  const { active } = undoRedo<Moved>({ events: state(events).value, append: () => {} })
  return currentTasks({ events: active, first: base }).tasks.getState()
}

export const assemble = async (first: Task[], storage: Store, tabs: Tabs, now = Date.now, limits = LIMITS) => {
  // 保存するもの：スナップショットと、その後に起きたことの並びと、選んだ枝
  const { compactAt, keep } = limits
  const { cutOf } = undoableTail({ keep })
  const store = createEventStore<TaskEvent, Task[]>({ key: 'events', storage, first, compactAt, cutOf, fold })
  const { base, events, status, append, share } = await openEventLog({ store, tabs, now })
  const picked = savedValue({ key: 'picked', first: first[0]!.id, storage })

  // スナップショットとイベントから計算するもの
  const history = undoRedo<Moved>({ events, append })
  const { active, canUndo, canRedo } = history
  const { tasks } = currentTasks({ events: active, first: base })
  const { counts } = countBelow({ items: tasks })
  const { rows } = branchRows({ items: tasks, counts })
  const { columnsOf } = statusColumns({ items: tasks, counts })
  const { lines } = moveLines({ events, tasks, limit: 5 })

  // 操作。どのタブで呼んでも、保存しているタブで実行される
  const { move, ...asked } = share({
    ...moveBranch({ tasks, append }),
    undo: () => void history.undo(),
    redo: () => void history.redo(),
  })
  // onClick の event は、ほかのタブに送れない。引数を渡さずに呼ぶ
  const undo = () => asked.undo()
  const redo = () => asked.redo()

  const Inside = ({ rootId }: { rootId: string }) => {
    return <Board rootId={rootId} columnsOf={useValue(columnsOf)} onMove={move} />
  }
  const Screen = () => {
    const pickedId = useValue(picked.value)
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <BranchList rows={useValue(rows)} pickedId={pickedId} onPick={picked.set} />
        <div>
          <TabStatus {...useValue(status)} />
          <UndoButtons canUndo={useValue(canUndo)} canRedo={useValue(canRedo)} onUndo={undo} onRedo={redo} />
          <Board rootId={pickedId} columnsOf={useValue(columnsOf)} onMove={move} Inside={Inside} />
          <MoveLog lines={useValue(lines)} />
        </div>
      </div>
    )
  }
  return { Screen }
}
```

動かすための残りのファイルです。例のデータは 001 と同じです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'
import { browserTabs } from './library/browser-tabs'

const { Screen } = await assemble(example, localStorage, browserTabs('tasks'))
createRoot(document.getElementById('root')!).render(<Screen />)
```

**`example.ts`**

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

検証したのは、どのタブで動かしても、どの時点でタブを閉じても、操作がちょうど1回だけ反映されるかです。結果は、**015 のパーツを直さずにできました。引き継ぎは10ミリ秒前後で、ほかのタブで動かしたときの画面の遅れは4ミリ秒ほどでした**。

`node scripts/try-approach.mjs approaches/018-tab-leader /tmp/try` で、このファイルのコードを取り出し、型の確認・下の12のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **不規則に開き、動かし、閉じても、操作は消えず、重ならない。** 偽のブラウザーで、書き込みと送信のどの時点でも閉じるようにし、メッセージとロックの届く順番も入れかえて、5,000通りを動かした（下のテストは、そのうちの100通り）。開いているタブが頼んだ操作は全部1回ずつ保存され、保存したイベントが上書きされることもなく、全部のタブが同じ並びになった。
- **テストが、抜けを見つけることも確かめた。** 頼み直す処理・`handled` の引き継ぎ・localStorage の読み直し・「ほかのタブがないときだけまとめる」を1つずつ外すと、どれもテストが失敗した。
- **Chromium でも、同じ結果だった。** 3つのタブから数ミリ秒おきに操作を頼み続け、途中でリーダーのプロセスを落とす（`Page.crash`）のを150回、タブを閉じるのを40回。合わせて約6万9千件の操作に、抜けも重なりもなかった。
- **ほかのタブが開いている間は、まとまらない。** 閉じて引き継いだときも、新しいタブを開いたときも、イベントは減らなかった。全部閉じてから開くと、015 と同じようにまとまり、その後に開いたタブも同じ画面になった。
- **4つのタブを同時に開いても、リーダーは1つ。** ほかのタブから操作を頼んだ直後に、リーダーをリロードしても、4つの画面が同じになった（15回とも）。
- **別のページへ移って、戻るボタンで戻っても続けられる。** リーダーのタブでは、移っている間に別のタブが引き継いだ。戻ったタブは、どちらの場合も読み込み直しになった（back/forward cache は使われなかった）。
- **本物の容量不足では、頼んだタブに理由が出て、どの画面も変わらない。**
- **つなぎ間違いは型エラーになる。** `share` した関数に、元のパーツが受け付けない引数は渡せない。

### 速さ

作った例（1,102件、サマリー224行、カード68枚）を Chromium で動かし、015 も同じ例で測り直しました。「動かす」は、上位のカードのボタンを押してから、サマリーの件数が変わってレイアウトが終わるまでの100回の中央値です。「開く」は、ページの読み込みを始めてから最初の表示のレイアウトまでの5回の中央値で、015 の表とは測り始めが違います。

| | 開く | 動かす | 開く（CPU 4倍スロットリング） | 動かす（同） |
| --- | --- | --- | --- | --- |
| 015 | 78ミリ秒 | 6.4ミリ秒 | 270ミリ秒 | 27ミリ秒 |
| 018 タブが1つ | 82ミリ秒 | 6.1ミリ秒 | 355ミリ秒 | 30ミリ秒 |
| 018 タブが2つ、リーダーで動かす | | 6.3ミリ秒 | | 27ミリ秒 |
| 018 タブが2つ、ほかのタブで動かす | 77ミリ秒 | 10.4ミリ秒 | 331ミリ秒 | 39ミリ秒 |

- リーダーで動かす時間は、015 とばらつきの範囲で同じ。ほかのタブで動かすと、リーダーの計算と往復の分だけ延びる。
- 開く時間は、CPU を遅くすると延びて見えるが、5回ずつなのでばらつきも大きい（015 は270〜365ミリ秒、018 は355〜432ミリ秒）。

引き継ぎの時間は、リーダーを閉じ始めてから、次のタブがリーダーになるまでです。

| | 回数 | 中央値 | 最大 |
| --- | --- | --- | --- |
| プロセスを落とす | 150回 | 6〜9ミリ秒（2回に分けて測った） | 14ミリ秒 |
| タブを閉じる | 40回 | 12ミリ秒 | 16ミリ秒 |

### リーダーが止まったとき

- リーダーのタブで2秒かかる処理を動かすと、ほかのタブで頼んだ操作は1.9秒待った。その間、画面には「返事待ち」が出る。落ちたのではなく止まっているだけなら、ロックは解放されず、引き継ぎも起きない。
- 背景のタブの凍結（freeze）は、試したが再現できなかった。Chrome の[公式の説明](https://developer.chrome.com/blog/freezing-on-energy-saver)では、ほかのタブを待たせている Web Lock を持つページは、省エネの凍結の対象から外れる。

作りながら分かったこと：

- はじめは、パーツの `append` を、イベントをリーダーに送る関数に差しかえるつもりだった。それだと、2つのタブが同時に「取り消す」を押したとき、取り消すものがない `undone` が保存されうる。操作を頼む形にすると、`undo-redo` が実行のときに `canUndo` を見直すので、2件目は何もしない。
- `onClick={onUndo}` は、`onUndo` に event を渡す。型は `() => void` なので型エラーにならないが、event は複製できず、送るときに例外になる。`assemble.tsx` で、引数を渡さない関数に包んだ。
- その関数を `Screen` の JSX の中に `() => asked.undo()` の形で書くと、押したときに `ReferenceError` になった。React Compiler が、`assemble` の中で定義した `Screen` のインラインの関数をモジュールの最上位に移し、`assemble` のローカル変数が見えなくなるため。コンポーネントの外に書くと動く。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import { example } from './example'
import { openEventLog, type Channel, type Tabs } from './library/event-log'
import { createEventStore } from './library/event-store'
import { state } from './library/value'
import { moveBranch } from './parts/move-branch'
import { undoableTail } from './parts/undoable-tail'
import { undoRedo } from './parts/undo-redo'

afterEach(cleanup)

type Tab = Tabs & {
  id: number
  alive: () => boolean
  closeAfter: (steps: number) => void
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
}

/** ロックの then のように、続けて動く非同期の処理を待つ */
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

/**
 * 1つのブラウザーの、偽の localStorage・Web Locks・BroadcastChannel。
 * 通信とロックは、deliver を呼ぶまで届かない。送ったタブと受け取るタブの組が違えば、届く順番は決まらない。
 */
const browser = () => {
  const kept = new Map<string, string>()
  const queues = new Map<string, (() => void)[]>()
  const tabs: Tab[] = []
  const waiting: { tab: Tab; grant: () => void }[] = []
  let holder: Tab | undefined
  const post = (route: string, task: () => void) => queues.set(route, [...(queues.get(route) ?? []), task])
  const release = () => {
    while (holder && !holder.alive()) {
      const next = waiting.shift()
      holder = next?.tab
      if (next) post(`lock ${next.tab.id}`, next.grant)
    }
  }
  const open = (): Tab => {
    const id = tabs.length
    /** 書き込みと送信を、あと何回できるか。0 になると、そこで閉じたように何も残さない。 */
    let left = Infinity
    const channel: Channel = {
      onmessage: null,
      postMessage: (message) => {
        const data = structuredClone(message)
        if (left-- <= 0) return
        for (const to of tabs) {
          if (to.id === id || !to.alive()) continue
          post(`${id} ${to.id}`, () => to.alive() && to.channel.onmessage?.(new MessageEvent('message', { data })))
        }
      },
    }
    let ids = 0
    const tab: Tab = {
      id,
      channel,
      alive: () => left > 0,
      closeAfter: (steps: number) => {
        left = steps
        release()
      },
      newId: () => `tab${id}-${ids++}`,
      lock: (ifAvailable) =>
        new Promise((resolve) => {
          release()
          if (!holder) {
            holder = tab
            resolve(true)
          } else if (ifAvailable) resolve(false)
          else waiting.push({ tab, grant: () => resolve(true) })
        }),
      storage: {
        getItem: (k: string) => kept.get(k) ?? null,
        setItem: (k: string, v: string) => void (left-- > 0 && kept.set(k, v)),
        removeItem: (k: string) => void (left-- > 0 && kept.delete(k)),
      },
    }
    tabs.push(tab)
    return tab
  }
  /** 届いていないものを1つ届ける。なければ false */
  const deliverOne = async (random = (_: number) => 0) => {
    await flush()
    release()
    const routes = [...queues].filter(([, tasks]) => tasks.length > 0)
    if (routes.length === 0) return false
    routes[random(routes.length)]![1].shift()!()
    await flush()
    return true
  }
  const deliver = async () => {
    while (await deliverOne());
  }
  return { kept, open, deliver, deliverOne }
}
type Browser = ReturnType<typeof browser>

const NEVER = { compactAt: Infinity, keep: 1 }
/** タブを1つ開いて、画面を出す */
const openTab = async (from: Browser, limits = NEVER, over: Partial<Tab['storage']> = {}) => {
  const tab = from.open()
  const opening = assemble(example, { ...tab.storage, ...over }, tab, () => 0, limits)
  await from.deliver()
  const { Screen } = await opening
  const view = render(<Screen />)
  const ui = within(view.container)
  const press = (name: string) => fireEvent.click(ui.getByRole('button', { name }))
  return {
    tab,
    ui,
    press,
    pick: (name: RegExp) => fireEvent.click(within(ui.getByRole('navigation')).getByRole('button', { name })),
    /** サマリーの件数と、全部のカードがどの列にあるか */
    board: () => `${ui.getByRole('navigation').textContent}${ui.getByRole('list').previousSibling?.textContent}`,
    columnOf: (title: string) => ui.getByRole('article', { name: title }).closest('section')?.ariaLabel,
    status: () => ui.getByRole('status').textContent,
    isDisabled: (name: string) => ui.getByRole<HTMLButtonElement>('button', { name }).disabled,
    close: () => {
      tab.closeAfter(0)
      view.unmount()
    },
  }
}
const settle = (from: Browser) => act(() => from.deliver())

const ROUNDS = 100

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(14)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|event-log))$/.test(x))).toEqual([])
})

test('どちらのタブで上位のタスクを動かしても、両方の画面と保存データが同じになる', async () => {
  const chrome = browser()
  const [a, b] = [await openTab(chrome), await openTab(chrome)]
  expect([a.status(), b.status()]).toEqual(['このタブが保存している', '別のタブが保存している'])
  b.press('古いデータの移行を終わったへ')
  // 返事が届くまでは、画面は変わらない
  expect([b.columnOf('古いデータの移行'), b.status()]).toEqual(['これから', '別のタブが保存している（返事待ち 1件）'])
  await settle(chrome)
  expect(b.ui.getByRole('button', { name: /^受注システムの入れ替え/ }).textContent).toContain('4 / 7')
  a.press('利用者への案内を進行中へ')
  await settle(chrome)
  expect(b.columnOf('利用者への案内')).toBe('進行中')
  expect(a.board()).toBe(b.board())
  expect([...chrome.kept.keys()]).toEqual(['events/0', 'events/1'])
  expect((await openTab(chrome)).board()).toBe(a.board())
})

test('取り消しは、どのタブで動かしたかによらず、最後の操作を取り消す', async () => {
  const chrome = browser()
  const [a, b] = [await openTab(chrome), await openTab(chrome)]
  const before = a.board()
  a.press('受注の受付をこれからへ')
  await settle(chrome)
  b.press('取り消す')
  await settle(chrome)
  expect([a.board(), b.board()]).toEqual([before, before])
  expect([a.isDisabled('やり直す'), b.isDisabled('取り消す')]).toEqual([false, true])
})

test('古い画面を見て同時に押しても、操作は最新の state で実行される', async () => {
  const chrome = browser()
  const [a, b, c] = [await openTab(chrome), await openTab(chrome), await openTab(chrome)]
  const before = a.board()
  a.press('利用者への案内を終わったへ')
  await settle(chrome)
  // 取り消せる操作は1件。b と c が同時に取り消しても、2件目は何もしない
  b.press('取り消す')
  c.press('取り消す')
  await settle(chrome)
  expect([a, b, c].map((t) => t.board())).toEqual([before, before, before])
  expect([b.status(), c.status()]).toEqual(['別のタブが保存している', '別のタブが保存している'])
  expect(chrome.kept.size).toBe(2)
})

test('保存しているタブを閉じると、待っているタブが引き継ぎ、返事のない操作を頼み直す', async () => {
  // 0: 何もせず閉じる。1: イベントを書いた直後に閉じる。2: 結果を送った後に閉じる
  for (const steps of [0, 1, 2]) {
    const chrome = browser()
    const [a, b, c] = [await openTab(chrome), await openTab(chrome), await openTab(chrome)]
    c.press('利用者への案内を終わったへ')
    a.tab.closeAfter(steps)
    await settle(chrome)
    expect([b.status(), c.status()]).toEqual(['このタブが保存している', '別のタブが保存している'])
    expect([b.columnOf('利用者への案内'), b.board()]).toEqual(['終わった', c.board()])
    expect([...chrome.kept.keys()]).toEqual(['events/0'])
    cleanup()
  }
})

test('保存に失敗したら、頼んだタブに理由を出し、どの画面も変えない', async () => {
  const chrome = browser()
  let full = true
  const setItem = (k: string, v: string) => {
    if (full) throw new Error('容量不足')
    chrome.kept.set(k, v)
  }
  const [a, b] = [await openTab(chrome, NEVER, { setItem }), await openTab(chrome)]
  const before = a.board()
  b.press('利用者への案内を終わったへ')
  await settle(chrome)
  expect(b.ui.getByRole('alert').textContent).toContain('容量不足')
  expect(a.ui.queryByRole('alert')).toBeNull()
  expect([a.board(), b.board(), b.status()]).toEqual([before, before, '別のタブが保存している'])
  full = false
  b.press('利用者への案内を終わったへ')
  await settle(chrome)
  expect([b.columnOf('利用者への案内'), b.ui.queryByRole('alert')]).toEqual(['終わった', null])
})

test('古いイベントをまとめるのは、ほかのタブが開いていないときだけ', async () => {
  const chrome = browser()
  const limits = { compactAt: 10, keep: 4 }
  const [a, b] = [await openTab(chrome, limits), await openTab(chrome, limits)]
  for (let i = 0; i < 12; i++) a.press(`利用者への案内を${i % 2 ? 'これから' : '終わった'}へ`)
  await settle(chrome)
  // a が閉じて b が引き継ぎ、c が開いても、まとめない
  a.close()
  await settle(chrome)
  const c = await openTab(chrome, limits)
  expect(chrome.kept.size).toBe(12)
  const before = b.board()
  b.close()
  c.close()
  const d = await openTab(chrome, limits)
  expect([...chrome.kept.keys()].sort()).toEqual(['events/10', 'events/11', 'events/8', 'events/9', 'events/snapshot'])
  // まとめた後に開いたタブも、同じスナップショットから計算する
  const e = await openTab(chrome, limits)
  expect([d.board(), e.board()]).toEqual([before, before])
  for (let i = 0; i < 4; i++) {
    e.press('取り消す')
    await settle(chrome)
  }
  expect([d.isDisabled('取り消す'), e.isDisabled('取り消す'), d.board()]).toEqual([true, true, e.board()])
})

test('まとめている途中のどこで閉じても、開き直すと同じ状態になり、消し残しも片付く', async () => {
  const made = browser()
  const first = await openTab(made)
  for (let i = 0; i < 12; i++) first.press(`利用者への案内を${i % 2 ? 'これから' : '終わった'}へ`)
  const before = first.board()
  // 書き込みは、スナップショット1回と、イベント8件の削除
  for (let steps = 1; steps <= 9; steps++) {
    const chrome = browser()
    for (const [k, v] of made.kept) chrome.kept.set(k, v)
    const tab = chrome.open()
    tab.closeAfter(steps)
    void assemble(example, tab.storage, tab, () => 0, { compactAt: 10, keep: 4 })
    await chrome.deliver()
    const again = await openTab(chrome, { compactAt: 10, keep: 4 })
    expect(again.board()).toBe(before)
    expect(chrome.kept.size).toBe(5)
    cleanup()
  }
})

type Added = { type: 'added'; what: string }
/** 頼まれた操作を、そのまま1件のイベントにするだけのアプリ */
const openCounter = async (tab: Tab) => {
  const { storage } = tab
  const store = createEventStore<Added, number>({
    key: 'n',
    storage,
    first: 0,
    compactAt: 6,
    cutOf: (events) => events.length - 2,
    fold: (sum, events) => sum + events.length,
  })
  const log = await openEventLog({ store, tabs: tab, now: () => 0 })
  const { add } = log.share({ add: (what: string) => log.append({ type: 'added', what }) })
  return { ...log, add }
}

test('不規則に動かし、開き、どの時点で閉じても、操作はちょうど1回だけ反映される', async () => {
  let handedOver = 0
  let compacted = 0
  for (let seed = 1; seed <= ROUNDS; seed++) {
    let x = seed
    const random = (n: number) => (x = (x * 48271) % 2147483647) % n
    const chrome = browser()
    const open: { tab: Tab; log?: Awaited<ReturnType<typeof openCounter>>; asked: string[] }[] = []
    /** いちど保存したイベントを、消された後も覚えておく */
    const everSaved = new Map<string, string>()
    const watch = () => {
      for (const [k, v] of chrome.kept) {
        if (k === 'n/snapshot') continue
        const { what } = JSON.parse(v) as Added
        // 保存したイベントは、ほかのイベントで上書きされない
        expect(everSaved.get(k) ?? what).toBe(what)
        everSaved.set(k, what)
      }
      const saved = [...everSaved.values()]
      expect(new Set(saved).size).toBe(saved.length)
      return saved
    }
    const openOne = () => {
      const one: (typeof open)[number] = { tab: chrome.open(), asked: [] }
      open.push(one)
      void openCounter(one.tab).then((log) => (one.log = log))
    }
    const steps = async (times: number) => {
      for (let i = 0; i < times; i++) {
        const living = open.filter(({ tab }) => tab.alive())
        const one = living[random(Math.max(living.length, 1))]
        const dice = random(20)
        if (living.length === 0 || (dice === 0 && living.length < 4)) openOne()
        else if (dice < 6 && one?.log) {
          const what = `${open.indexOf(one)}-${one.asked.length}`
          one.asked.push(what)
          one.log.add(what)
        } else if (dice === 6) {
          if (one?.log?.status.getState().leading) handedOver++
          // このまま、あと0〜4回だけ書き込みか送信をして閉じる
          one?.tab.closeAfter(random(5))
        } else await chrome.deliverOne(random)
        watch()
      }
    }
    await steps(120)
    openOne()
    await chrome.deliver()
    const saved = watch()
    const living = open.filter(({ tab }) => tab.alive())
    const total = (log: Awaited<ReturnType<typeof openCounter>>) => log.base + log.events.getState().length
    for (const { log, asked } of living) {
      expect(asked.filter((what) => !saved.includes(what))).toEqual([])
      expect(log!.status.getState().waiting).toBe(0)
      expect(total(log!)).toBe(saved.length)
      expect(log!.events.getState().map((e) => e.what)).toEqual(saved.slice(log!.base))
    }
    if (living.filter(({ log }) => log!.status.getState().leading).length !== 1) throw new Error('リーダーは1つ')
    if (chrome.kept.has('n/snapshot')) compacted++
  }
  expect(handedOver).toBeGreaterThan(ROUNDS)
  expect(compacted).toBeGreaterThan(ROUNDS / 10)
})

test('1回の操作で2件のイベントを追加しようとすると、2件目は保存せずに失敗にする', async () => {
  const { append, share, events, status } = await openCounter(browser().open())
  const { twice } = share({
    twice: () => {
      append({ type: 'added', what: 'a' })
      append({ type: 'added', what: 'b' })
    },
  })
  twice()
  expect(events.getState().map((e) => e.what)).toEqual(['a'])
  expect(status.getState().error).toContain('1件だけ')
})

test('操作のパーツは、変わる作業だけをイベントに書き、何も変わらなければ追加しない', () => {
  const append = vi.fn()
  const { move } = moveBranch({ tasks: state(example).value, append })
  move('t2', 'doing')
  move('t3', 'done')
  expect(append).toHaveBeenCalledExactlyOnceWith({ type: 'moved', id: 't2', to: 'doing', leaves: ['t7'] })
})

test('間違いは、型エラーになる', () => {
  type Known = { type: 'moved'; id: string; to: 'todo' | 'doing' | 'done'; leaves: string[] }
  const tab = browser().open()
  const needs = { key: 'events', storage: tab.storage, first: example, compactAt: 9, fold: () => example }
  const { cutOf } = undoableTail({ keep: 1 })
  const store = createEventStore<Known, typeof example>({ ...needs, cutOf })
  void (async () => {
    const { append, events, share } = await openEventLog({ store, tabs: tab, now: () => 0 })
    const { move } = share(moveBranch({ tasks: state(example).value, append }))
    move('t2', 'done')
    // @ts-expect-error 頼む操作の引数の型も、パーツの関数と同じ
    move('t2', 'finished')
    // @ts-expect-error 定義にないイベントは追加できない
    append({ type: 'renamed' })
    // @ts-expect-error 取り消しのイベントを追加できない並びに、取り消しのパーツはつなげない
    undoRedo<Known>({ events, append })
  })
})
```

## ほかの方式との違い

| | [012 マージ](../012-merged-events/README.md) | [013 楽観的更新](../013-optimistic-updates/README.md) | [015 スナップショット](../015-snapshots/README.md) | 018 この案 |
| --- | --- | --- | --- | --- |
| 書き込むのは | 全員が、自分の複製に | 保存先が1つ | 開いているタブ（1つの前提） | リーダーのタブ |
| 操作の順番 | 論理時計の順に並べ直す | 保存先に届いた順 | 押した順 | リーダーに届いた順 |
| 同時に動かした作業 | 競合として画面に出す | 後から届いたほうが残る | 片方の操作が消える | 後から届いたほうが残る |
| 画面に出るまで | すぐ | すぐ（失敗したら戻る） | すぐ | リーダーの返事の後 |
| 取り消し | できない | できない | できる | できる。全部のタブで1つの履歴 |
| ほかの端末・オフライン | そろえられる | 送信待ちにためる | 対象外 | 対象外 |

同じブラウザーの中のタブだけをそろえるなら、012 よりこの案のほうが単純です。何人かで使うなら、リーダーに当たるものはサーバーに置くことになり、013 に近い形になります。

## 弱い点とオーナーの指摘

弱い点：

- **リーダーのタブが止まると、全部のタブで動かせない。** 待っている件数は出るが、代わりのタブが引き継ぐ手段はない。Web Locks の `steal` で奪う形は作っていない。止まっていたタブが動き出したときに、リーダーが2つになる問題が残る。
- **取り消しは、自分のタブの操作とは限らない。** 最後の操作を取り消すので、別のタブで動かした直後に押すと、画面でまだ見ていない操作を取り消すことがある。
- **頼んだタブを、返事の前に閉じると、その操作は残らないことがある。** リーダーに届いていれば実行される。どちらになったかを、後から知らせる画面はない。
- **アプリの版が違うタブが同時に開くと、メッセージやイベントの形が食い違う。** 前の版のタブがリーダーだと、新しい操作を知らない。→ A-021（#275）で試す。
- **開いたままのタブが1つでもあると、まとまらない。** 015 の「閉じずに使うと増え続ける」が、起きやすくなる。
- **操作の引数は、複製できる値に限られる。** 型では見つけられない。リーダーのタブでは動き、ほかのタブでだけ例外になる。
- **「変わらなかった」と「失敗した」操作の ID は、保存されない。** 引き継ぎと重なって `request` が遅れて届くと、次のリーダーがもう一度実行する見込み（動かして起こしたことはない）。
- **1回の操作で、イベントを2件以上追加できない。** まとめて動かす操作は、1件のイベントとして設計する。
- **選んだ枝は、最後に選んだタブのものが保存される。** 開き直したタブは、自分が前に見ていた枝とは限らない。
- 共通ライブラリが 015 の2倍になった。通信と引き継ぎの正しさは、不規則に動かすテストに頼っている。
- 1件動かすと、開いているタブの数だけ、全件を数え直す。

オーナーの指摘：まだない。
