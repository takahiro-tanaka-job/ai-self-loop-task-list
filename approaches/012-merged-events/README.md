# 012 複数のタブのイベントをマージして、同じ state にそろえる

## 狙い

利用者ごとに追加したイベントを交換し、どのタブでも同じ順番に並べて state を計算する、マルチリーダー（local-first）のイベントソーシングのアーキテクチャです。

- **構成**：イベントを追加・受信・整列する event log、足りないイベントを交換する sync、イベントから state を計算する reducer と競合解決のパーツ、Presentational コンポーネント
- **状態の持ち方**：正本は、全員分のイベント。利用者ごとに、全員分の複製を localStorage に持つ。タスクの一覧と競合の一覧は派生状態で、保存しない
- **データフロー**：UI → コールバック → イベントを追加 → ほかのタブへ送信 → 論理時計の順に整列 → 競合を解決 → reducer → Props → UI の単方向。受信したイベントも、整列から先は同じ
- **依存の向き**：パーツどうしは import しない。通信を知るのは共通ライブラリの sync だけで、パーツは、イベントの store と追加する関数だけに依存する。`assemble.tsx` だけが全体を知る
- **トレードオフ**：オフラインでも動かせて、つなぎ直すと全員が同じ state にそろい、同時に動かした作業は画面に出る。一方、全員が全部のイベントを持つので、保存データと開く時間が増え続ける。サーバーがないので、そろえるには両方のタブが開いている必要がある

## 全体の形

```mermaid
flowchart LR
  V["Board"] -->|onMove| M["move-branch"]
  M -->|"append（moved）"| Y["sync"]
  C["ConflictList"] -->|onChoose| S["settle-conflicts"]
  S -->|"append（moved）"| Y
  Y -->|"append / receive"| L[("event log<br/>localStorage")]
  Y <-->|BroadcastChannel| O["ほかのタブの sync"]
  L -->|"全員のイベント（整列済み）"| S
  S -->|settled| T["current-tasks<br/>（reducer）"]
  T -->|tasks| D["count-below / branch-rows<br/>status-columns"]
  D -->|Props| V
  T -->|tasks| M
  S -->|conflicts| K["conflict-lines"] -->|Props| C
  Y -->|status| N["SyncStatus"]
```

イベントは、009 と同じ `moved`（`id` `to` `leaves`）の1種類です。event log が、次の情報を付けて保存します。

| 項目 | 中身 | 使い道 |
| --- | --- | --- |
| `client` `seq` | タブの ID と、その中の番号 | イベントの ID。保存するキーが重ならない |
| `clock` | 論理時計（Lamport timestamp） | 全員で同じ順番に並べる |
| `seen` | 追加したときに持っていた、`client` ごとの件数（version vector） | 2つの操作が同時かどうかを見分ける |
| `by` | 利用者 | 表示 |

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. イベントは書き換えない・消さない。追加できるのは、自分の `client` の分だけ。
3. 順番は `clock` で決め、同じなら `client` の ID で決める。時刻は使わない。利用者の時計がずれていても、相手の操作を見た後の操作は、必ず後になる。
4. 「同時」とは、時刻が近いことではなく、**互いの操作を見ていないこと**をいう。何時間もオフラインだった人の操作も、相手の操作を見ていなければ同時とみなす。
5. state は、イベントの集まりだけから計算する。受け取った順番や、どのタブで計算したかに左右されない。

試すときは、タブを利用者に、`BroadcastChannel` を通信に見立てます。`?user=A` と `?user=B` で2つのタブを開くと、別の利用者になります。localStorage はタブの間で共有されるので、キーの先頭に利用者を付けて分け、相手のキーは読みません。

## 共通ライブラリ

4ファイル、合わせて223行です。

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

**`library/event-log.ts`** イベントの追加・受信・整列と、イベントからの計算。`replay` は 009 と同じ

```ts
import { derive, state, type Value } from './value'

/** client ごとの、持っているイベントの件数（version vector）。 */
export type Counts = Record<string, number>

/** 追加したときに付ける情報。client はタブの ID、seq はその client の中の番号。 */
export type Stamp = {
  client: string
  seq: number
  /** 論理時計（Lamport timestamp）。それまでに見たどのイベントよりも、1つ以上大きい。 */
  clock: number
  /** 追加したときに持っていたイベントの件数 */
  seen: Counts
  /** 動かした利用者 */
  by: string
}
export type Logged<E> = E & Stamp

/** later を追加したとき、earlier をもう見ていたか。どちらも見ていなければ、2つは同時（concurrent）。 */
export const hasSeen = (later: Stamp, earlier: Stamp) => (later.seen[earlier.client] ?? 0) > earlier.seq

/** どの client でも同じになる順番。先に見たイベントが必ず前になり、同時のものは client の ID で決める。 */
const inOrder = (a: Stamp, b: Stamp) => a.clock - b.clock || (a.client < b.client ? -1 : a.client > b.client ? 1 : 0)

export type LogStorage = Pick<Storage, 'getItem' | 'setItem' | 'key' | 'length'>
type Needs = { key: string; client: string; by: string; storage: LogStorage }

/** 追加だけができるイベントの並び。ほかの client のイベントも受け取り、同じ順番に並べる。 */
export const createEventLog = <E extends { type: string }>({ key, client, by, storage }: Needs) => {
  const load = () => {
    const saved: Logged<E>[] = []
    for (let i = 0; i < storage.length; i++) {
      const name = storage.key(i)
      if (name?.startsWith(`${key}/`)) saved.push(JSON.parse(storage.getItem(name)!))
    }
    return saved.toSorted(inOrder)
  }
  const { value: events, set } = state(load())
  let counts: Counts = {}
  for (const event of events.getState()) counts[event.client] = (counts[event.client] ?? 0) + 1

  // client と seq の組は重ならないので、同じキーに書くのは、同じイベントだけ
  const save = (event: Logged<E>) => storage.setItem(`${key}/${event.client}/${event.seq}`, JSON.stringify(event))

  const append = (event: E): Logged<E> => {
    const all = events.getState()
    const seq = counts[client] ?? 0
    const logged = { ...event, client, seq, clock: (all.at(-1)?.clock ?? 0) + 1, seen: counts, by }
    // 保存に失敗したら例外になり、state も変わらない
    save(logged)
    counts = { ...counts, [client]: seq + 1 }
    set([...all, logged])
    return logged
  }

  /** ほかの client のイベントを足す。前提になるイベントがまだ届いていないものは足さず、false を返す。 */
  const receive = (incoming: Logged<E>[]) => {
    const next = { ...counts }
    const added: Logged<E>[] = []
    let complete = true
    for (const event of incoming) {
      if (event.seq < (next[event.client] ?? 0)) continue
      if (Object.entries(event.seen).some(([from, count]) => (next[from] ?? 0) < count)) {
        complete = false
        continue
      }
      save(event)
      next[event.client] = event.seq + 1
      added.push(event)
    }
    if (added.length > 0) {
      counts = next
      set([...events.getState(), ...added].toSorted(inOrder))
    }
    return complete
  }

  /** 相手の件数と比べて、相手が持っていないイベント */
  const missingFrom = (theirs: Counts) => events.getState().filter((e) => e.seq >= (theirs[e.client] ?? 0))

  return { events, append, receive, missingFrom, counts: () => counts }
}

/** 途中の state を、この件数ごとにメモリーに残す。途中にイベントが入ったときに、最初から計算し直さないため。 */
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

- **`receive` は、何度同じものを受け取っても結果が変わらない。** `client` と `seq` で見分け、持っているものは飛ばす。
- **前提になるイベントが欠けたままにはしない。** `seen` と比べ、足りなければ足さずに `false` を返す。このため `counts` は、「`client` ごとに、先頭から何件持っているか」をいつも正しく表す。
- **`replay` は、直さずに使えた。** 受信したイベントは並びの途中に入ることがある。前回と同じ部分までのチェックポイントから計算するので、009 の取り消しと同じ仕組みで済む。

**`library/sync.ts`** ほかのタブとの交換

```ts
import type { Counts, Logged } from './event-log'
import { state } from './value'

type Message<E> = { type: 'have'; counts: Counts; reply: boolean } | { type: 'events'; events: Logged<E>[] }

/** BroadcastChannel のうち、使うものだけ。送ったものは、自分のほかの全員に届く。 */
export type Channel = {
  postMessage: (message: unknown) => void
  onmessage: ((event: MessageEvent) => void) | null
  close: () => void
}

type Needs<E> = {
  log: {
    append: (event: E) => Logged<E>
    receive: (events: Logged<E>[]) => boolean
    missingFrom: (theirs: Counts) => Logged<E>[]
    counts: () => Counts
  }
  open: () => Channel
}

/** イベントの並びを、ほかの client とそろえる。つなぐたびに、持っている件数を教え合い、足りない分だけを送る。 */
export const syncLog = <E>({ log, open }: Needs<E>) => {
  /** waiting は、オフラインの間に追加した件数 */
  const { value: status, set } = state({ online: false, waiting: 0 })
  let channel: Channel | undefined
  const send = (message: Message<E>) => channel?.postMessage(message)
  const ask = () => send({ type: 'have', counts: log.counts(), reply: true })

  const connect = () => {
    channel = open()
    channel.onmessage = ({ data }: MessageEvent<Message<E>>) => {
      if (data.type === 'events') {
        if (!log.receive(data.events)) ask()
        return
      }
      const missing = log.missingFrom(data.counts)
      if (missing.length > 0) send({ type: 'events', events: missing })
      if (data.reply) send({ type: 'have', counts: log.counts(), reply: false })
    }
    set({ online: true, waiting: 0 })
    ask()
  }
  const disconnect = () => {
    channel?.close()
    channel = undefined
    set({ online: false, waiting: 0 })
  }
  const append = (event: E) => {
    const logged = log.append(event)
    if (channel) send({ type: 'events', events: [logged] })
    else set({ online: false, waiting: status.getState().waiting + 1 })
  }
  connect()
  return { status, append, toggle: () => (channel ? disconnect() : connect()) }
}
```

つなぐたびに、`client` ごとの件数を教え合い、足りないイベントだけを送ります。オフラインの間に動かした分を別に溜める必要はありません。イベントの並びそのものが、送る前の控えになります。

**`library/client-id.ts`** タブの ID

```ts
/** 開いているほかのタブと重ならない、番号の一番小さい ID を取る。タブを閉じると、次に開いたタブが同じ ID を使う。 */
export const takeClientId = async (user: string) => {
  for (let n = 1; ; n++) {
    const id = `${user}-${n}`
    const taken = await new Promise<boolean>((resolve) => {
      void navigator.locks.request(id, { ifAvailable: true }, (lock) => {
        resolve(lock !== null)
        // 終わらない Promise を返して、タブを閉じるまでロックを持ち続ける
        return lock && new Promise<void>(() => {})
      })
    })
    if (taken) return id
  }
}
```

はじめは、ページを開くたびに `crypto.randomUUID()` で作っていました。すると、開いた回数だけ `client` が増え、`seen` がイベントごとに長くなり続けます。Web Locks API で、閉じたタブの ID を使い回すようにしました。

## パーツ群

12個です。**8個は、009 の案のコードを1文字も直していません**（うち6個は 001 のもの）。

| パーツ | 種類 | 引数（UI は Props） | 戻り値 |
| --- | --- | --- | --- |
| `current-tasks`（009 と同じ） | 派生状態（reducer） | `events` `first` | `tasks` |
| `move-branch`（009 と同じ） | アクション | `tasks` `append` | `move` |
| `saved-value`（001 と同じ） | 状態 | `key` `first` `storage` | `value` `set` |
| `count-below`（001 と同じ） | 派生状態 | `items` | `counts` |
| `branch-rows`（001 と同じ） | 派生状態 | `items` `counts` | `rows` |
| `status-columns`（001 と同じ） | 派生状態 | `items` `counts` | `columnsOf` |
| `BranchList`（001 と同じ） | UI | `rows` `pickedId` `onPick` | |
| `Board`（001 と同じ） | UI | `rootId` `columnsOf` `onMove` `Inside` | |
| `SyncStatus` | UI | `user` `online` `waiting` `onToggle` | |
| `settle-conflicts`（後から足した） | 派生状態とアクション | `events` `append` | `settled` `conflicts` `choose` |
| `conflict-lines`（後から足した） | 派生状態 | `conflicts` `tasks` | `lines` |
| `ConflictList`（後から足した） | UI | `lines` `onChoose` | |

### 競合を解決するパーツ

**`parts/settle-conflicts.ts`**

```ts
import { hasSeen, type Logged } from '../library/event-log'
import { derive, type Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Moved = { type: 'moved'; id: string; to: Status; leaves: string[] }
type Move = Logged<Moved>
type Needs = { events: Value<Move[]>; append: (event: Moved) => void }
/** 同じ作業 leaves を、互いに知らずに別々の列へ動かした moves。kept は、いま残しているもの。 */
type Conflict = { key: string; leaves: string[]; moves: Move[]; kept: Move }

/** 同時に動かしたときは、進んでいるほうを残す */
const RANK = { todo: 0, doing: 1, done: 2 } as const

/** 同時に動かした作業を見つけ、残すほうを決める。settled は、残さないほうを除いた並び。 */
export const settleConflicts = ({ events, append }: Needs) => {
  const result = derive([events], (all) => {
    // 作業ごとの、ほかのどの操作にも見られていない最後の操作。2件以上なら同時に動かしている
    const lastMoves = new Map<string, Move[]>()
    for (const move of all) {
      for (const leaf of move.leaves) {
        const before = lastMoves.get(leaf) ?? []
        lastMoves.set(leaf, [...before.filter((m) => !hasSeen(move, m)), move])
      }
    }
    const conflicts = new Map<string, Conflict>()
    const keptOf = new Map<string, Move>()
    for (const [leaf, moves] of lastMoves) {
      if (moves.every((m) => m.to === moves[0]!.to)) continue
      const kept = moves.reduce((a, b) => (RANK[b.to] >= RANK[a.to] ? b : a))
      keptOf.set(leaf, kept)
      const key = moves.map((m) => `${m.client}/${m.seq}`).join(' ')
      const same = conflicts.get(key)
      if (same) same.leaves.push(leaf)
      else conflicts.set(key, { key, leaves: [leaf], moves, kept })
    }
    if (keptOf.size === 0) return { settled: all, conflicts: [] }
    // 残すものより後に並ぶ操作からだけ除く。前の操作は、どちらにしても上書きされる
    const passed = new Set<string>()
    const settled = all.map((move) => {
      const leaves = move.leaves.filter((leaf) => !passed.has(leaf))
      for (const leaf of move.leaves) if (keptOf.get(leaf) === move) passed.add(leaf)
      return leaves.length === move.leaves.length ? move : { ...move, leaves }
    })
    return { settled, conflicts: [...conflicts.values()] }
  })
  const conflicts = derive([result], (now) => now.conflicts)
  /** 選んだほうへ、もう一度動かす。両方を見た後の操作になるので、同時ではなくなる。 */
  const choose = (key: string, to: Status) => {
    const conflict = conflicts.getState().find((c) => c.key === key)
    const move = conflict?.moves.find((m) => m.to === to)
    if (conflict && move) append({ type: 'moved', id: move.id, to, leaves: conflict.leaves })
  }
  return { settled: derive([result], (now) => now.settled), conflicts, choose }
}
```

- 上位のタスクどうしを動かしたときも、比べるのは末端の作業ごと。別々の列へ動いた作業だけが競合になる。
- 選び直すのも、普通の `moved` を1件追加するだけ。両方の操作を見た後の操作なので、競合は全員の画面から消える。「解決した」という印は要らない。
- このパーツを外しても、全員が同じ state にそろう。そのときは並びの最後の操作が残り、もう一方は黙って上書きされる。

**`parts/conflict-lines.ts`**

```ts
import { derive, type Value } from '../library/value'

type Status = 'todo' | 'doing' | 'done'
type Move = { id: string; to: Status; by: string }
type Conflict = { key: string; leaves: string[]; moves: Move[]; kept: Move }
type Needs = { conflicts: Value<Conflict[]>; tasks: Value<{ id: string; title: string }[]> }

const LABELS = { todo: 'これから', doing: '進行中', done: '終わった' } as const

/** 同時に動かした作業を、表示する文と、選べる列にする。 */
export const conflictLines = ({ conflicts, tasks }: Needs) => {
  const lines = derive([conflicts, tasks], (all, now) => {
    if (all.length === 0) return []
    const titles = new Map(now.map((t) => [t.id, t.title]))
    return all.map(({ key, leaves, moves, kept }) => ({
      key,
      title: leaves.length === 1 ? titles.get(leaves[0]!)! : `作業${leaves.length}件`,
      moves: moves.map((m) => `${m.by}：${titles.get(m.id)}を${LABELS[m.to]}へ`),
      choices: (['todo', 'doing', 'done'] as const)
        .filter((id) => moves.some((m) => m.to === id))
        .map((id) => ({ id, label: LABELS[id], kept: id === kept.to })),
    }))
  })
  return { lines }
}
```

**`parts/ConflictList.tsx`**

```tsx
type Choice<Id extends string> = { id: Id; label: string; kept: boolean }
type Line<Id extends string> = { key: string; title: string; moves: string[]; choices: Choice<Id>[] }
type Props<Id extends string> = { lines: Line<Id>[]; onChoose: (key: string, to: Id) => void }

export const ConflictList = <Id extends string>({ lines, onChoose }: Props<Id>) => {
  if (lines.length === 0) return null
  return (
    <section aria-label="同時に動かした作業" style={{ background: '#fff4d6', padding: 8, marginBottom: 8 }}>
      <h3 style={{ margin: 0, fontSize: 13 }}>同時に動かした作業</h3>
      {lines.map((line) => (
        <div key={line.key} role="group" aria-label={line.title} style={{ marginTop: 6 }}>
          <strong>{line.title}</strong>（{line.moves.join('、')}）
          <div>
            {line.choices.map((choice) => (
              <button key={choice.id} onClick={() => onChoose(line.key, choice.id)}>
                {choice.kept ? `${choice.label}のままにする` : `${choice.label}に変える`}
              </button>
            ))}
          </div>
        </div>
      ))}
    </section>
  )
}
```

### 通信の状態を出すパーツ

**`parts/SyncStatus.tsx`**

```tsx
type Props = { user: string; online: boolean; waiting: number; onToggle: () => void }

export const SyncStatus = ({ user, online, waiting, onToggle }: Props) => {
  return (
    <div style={{ marginBottom: 8 }}>
      利用者 {user}：<span role="status">{online ? 'オンライン' : `オフライン（未送信 ${waiting}件）`}</span>{' '}
      <button onClick={onToggle}>{online ? 'オフラインにする' : 'オンラインにする'}</button>
    </div>
  )
}
```

### 009 と同じパーツ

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

### 001 と同じパーツ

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

## 組み立て

009 と違うのは、`append` を event log から直接ではなく `syncLog` から受け取ることと、`current-tasks` に、競合を解決した後の `settled` を渡すことです。

**`assemble.tsx`** `events`・`tasks`・`move` は、テストで確かめるために返す

```tsx
import { createEventLog, type LogStorage } from './library/event-log'
import { syncLog, type Channel } from './library/sync'
import { useValue } from './library/value'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { conflictLines } from './parts/conflict-lines'
import { ConflictList } from './parts/ConflictList'
import { countBelow } from './parts/count-below'
import { currentTasks } from './parts/current-tasks'
import { moveBranch } from './parts/move-branch'
import { savedValue } from './parts/saved-value'
import { settleConflicts } from './parts/settle-conflicts'
import { statusColumns } from './parts/status-columns'
import { SyncStatus } from './parts/SyncStatus'

type Status = 'todo' | 'doing' | 'done'
export type Task = { id: string; parentId: string | null; title: string; status: Status }
type Moved = { type: 'moved'; id: string; to: Status; leaves: string[] }

/** client は、同時に開いているタブの間で重ならない ID。storage の中は、利用者ごとにキーを分ける。 */
type Needs = { first: Task[]; user: string; client: string; storage: LogStorage; open: () => Channel }

export const assemble = ({ first, user, client, storage, open }: Needs) => {
  // 保存するもの：全員のイベントと、選んだ枝
  const log = createEventLog<Moved>({ key: `${user}/events`, client, by: user, storage })
  const { status, append, toggle } = syncLog<Moved>({ log, open })
  const picked = savedValue({ key: `${user}/picked`, first: first[0]!.id, storage })

  // イベントから計算するもの
  const { settled, conflicts, choose } = settleConflicts({ events: log.events, append })
  const { tasks } = currentTasks({ events: settled, first })
  const { counts } = countBelow({ items: tasks })
  const { rows } = branchRows({ items: tasks, counts })
  const { columnsOf } = statusColumns({ items: tasks, counts })
  const { lines } = conflictLines({ conflicts, tasks })

  // 操作
  const { move } = moveBranch({ tasks, append })

  const Inside = ({ rootId }: { rootId: string }) => {
    return <Board rootId={rootId} columnsOf={useValue(columnsOf)} onMove={move} />
  }
  const Screen = () => {
    const pickedId = useValue(picked.value)
    const { online, waiting } = useValue(status)
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <BranchList rows={useValue(rows)} pickedId={pickedId} onPick={picked.set} />
        <div>
          <SyncStatus user={user} online={online} waiting={waiting} onToggle={toggle} />
          <ConflictList lines={useValue(lines)} onChoose={choose} />
          <Board rootId={pickedId} columnsOf={useValue(columnsOf)} onMove={move} Inside={Inside} />
        </div>
      </div>
    )
  }
  return { Screen, events: log.events, tasks, move }
}
```

動かすための残りのファイルです。例のデータは 001 と同じです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'
import { takeClientId } from './library/client-id'

const user = new URLSearchParams(location.search).get('user') ?? 'A'
const { Screen } = assemble({
  first: example,
  user,
  client: await takeClientId(user),
  storage: localStorage,
  open: () => new BroadcastChannel('events'),
})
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

検証したのは、別々に追加したイベントをマージすると、どのタブも同じ state になるかと、競合の扱いを1つのパーツとして足せるかです。結果は、**どちらもできました。009 のパーツは、1つも直していません**。

`node scripts/try-approach.mjs approaches/012-merged-events /tmp/try` で、このファイルのコードを取り出し、型の確認・下の12のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **不規則に動かしても、全員がそろう。** 3人が、移動・オフラインとオンラインの切り替え・受信を、合わせて40回、不規則な順番で行い、最後につなぎ直すことを30通り試した。どれも、3人のイベント・タスク・競合の表示が同じになり、追加したイベントは1件も消えなかった。
- **競合の解決は、`assemble.tsx` の +7 −1 で足せた。** 足した3個を除いたものも型の確認を通し、差分を数えた。前からあるパーツは直していない。
- **009 の「片方の操作が消える」が起きない。** 009 を2つのタブで開き、別々の作業を動かして開き直すと、イベントは1件しか残っていなかった。この案では、同じ利用者のタブを2つ開いて動かしても、両方のイベントが残った。
- **タブを閉じても続けられる。** オフラインで動かしてから閉じ、開き直すと、ほかの利用者とそろった。
- **途中のイベントが届かなくても、もらい直す。** 1件を届かないようにすると、次のイベントを受け取ったときに気づき、足りない分を受け取った。
- **パーツは独立している。** 12個のパーツの import は、`library/` の2ファイルだけだった。通信のファイル（`sync.ts`）を import したパーツはない。
- **つなぎ間違いは型エラーになる。** 定義にないイベントの追加と、`seen` のない並びを `settle-conflicts` に渡すことの2つを確かめた。
- **Chromium の本物の `BroadcastChannel` でも動いた。** 2人のタブで、オフラインの間の移動・競合の表示・選び直し・リロードを確かめた。

### 速さ

作った例（1,102件、サマリー224行、カード90枚）を Chromium で動かし、同じ条件で 009 も測り直しました。例の木を作り直したので、009 の解説の表とは比べられません。「開く」は、最初の表示のレイアウトまでの7回の中央値、「動かす」は、クリックからレイアウトまでの20回の中央値です。イベントは2人が10件ずつ交互に動かしたもので、保存データは1人分です。

| | 保存データ | 開く | 開く（CPU 4倍スロットリング） | 動かす |
| --- | --- | --- | --- | --- |
| 009 イベント0件 | 0 | 100ミリ秒 | 375ミリ秒 | 6ミリ秒 |
| 009 1,000件 | 8万1千文字 | 140ミリ秒 | 546ミリ秒 | 6ミリ秒 |
| 009 10,000件 | 82万9千文字 | 357ミリ秒 | 1,526ミリ秒 | 7ミリ秒 |
| 012 0件 | 0 | 86ミリ秒 | 341ミリ秒 | 6ミリ秒 |
| 012 1,000件 | 13万6千文字 | 130ミリ秒 | 448ミリ秒 | 6ミリ秒 |
| 012 10,000件 | 142万1千文字 | 411ミリ秒 | 1,890ミリ秒 | 10ミリ秒 |
| 012 10,000件（20人で動かした） | 346万7千文字 | 444ミリ秒 | 1,772ミリ秒 | 11ミリ秒 |

イベントが0件と1,000件のとき、開く時間の差は測るたびのばらつきの範囲で、012 が速いとは言えません。

2人のタブの間でも測りました。「マージ」は、オフラインで100件ずつ動かした後、オンラインに戻すクリックから、相手の100件が画面に出るまでの1回の時間です。

| 元のイベント | 相手の画面に出るまで | 100件ずつのマージ | 競合が約30件残っているときの、動かす時間 |
| --- | --- | --- | --- |
| 0件 | 8ミリ秒 | 32ミリ秒 | 14ミリ秒 |
| 1,000件 | 10ミリ秒 | 32ミリ秒 | 14ミリ秒 |
| 10,000件 | 22ミリ秒 | 77ミリ秒 | 20ミリ秒 |

- 保存データは 009 の1.7倍で、20人では4.2倍になった。`seen` に、動かした人数分の件数を書くため。
- 10,000件で動かす時間が延びるのは、`settle-conflicts` が毎回、全部のイベントを見るため。

作りながら分かったこと：

- 競合した作業の操作を全部除いて残す1件だけにすると、古いイベントまで変わり、計算し直す範囲が広がった。1,000件の例で、競合が残っているときの動かす時間が41ミリ秒かかった。残すものより後の操作からだけ除くように直し、14ミリ秒になった。
- 競合の一覧に作業の名前を出そうとすると、`settle-conflicts` が `tasks` を必要とし、`tasks` は `settled` から計算するので循環する。名前を付けるところを `conflict-lines` に分けた。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { assemble } from './assemble'
import { example } from './example'
import { createEventLog } from './library/event-log'
import type { Channel } from './library/sync'
import { state } from './library/value'
import { currentTasks } from './parts/current-tasks'
import { settleConflicts } from './parts/settle-conflicts'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

/** BroadcastChannel の代わり。送った順に、ほかの全員へ届ける。lose が true を返した相手には届けない。 */
const network = () => {
  const open = new Set<Channel>()
  const queue: [Channel, unknown][] = []
  let lose = (_message: unknown) => false
  return {
    open: () => {
      const channel: Channel = {
        postMessage: (message) => open.forEach((to) => to !== channel && queue.push([to, structuredClone(message)])),
        onmessage: null,
        close: () => void open.delete(channel),
      }
      open.add(channel)
      return channel
    },
    loseIf: (when: typeof lose) => void (lose = when),
    deliver: () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [to, data] = next
        if (open.has(to) && !lose(data)) to.onmessage?.({ data } as MessageEvent)
      }
    },
  }
}

/** 利用者のタブを1つ開く */
const openTab = (user: string, net: ReturnType<typeof network>, client = `${user}-1`) => {
  const app = assemble({ first: example, user, client, storage: localStorage, open: net.open })
  const { container } = render(<app.Screen />)
  const view = within(container)
  const press = (name: string) => fireEvent.click(view.getByRole('button', { name }))
  const statusOf = (id: string) => app.tasks.getState().find((t) => t.id === id)?.status
  const total = () => within(view.getByRole('navigation')).getAllByRole('button')[0]?.textContent
  const conflict = () => view.queryByRole('region', { name: '同時に動かした作業' })
  return { ...app, view, press, statusOf, total, conflict }
}
const settle = (net: ReturnType<typeof network>) => act(() => net.deliver())

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(12)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|event-log))$/.test(x))).toEqual([])
})

test('上位のカードを動かすと、ほかの利用者の画面でも、下の作業とサマリーの件数が変わる', () => {
  const net = network()
  const [a, b] = [openTab('A', net), openTab('B', net)]
  a.press('古いデータの移行を終わったへ')
  settle(net)
  expect([a.total(), b.total()]).toEqual(['受注システムの入れ替え 4 / 7', '受注システムの入れ替え 4 / 7'])
  expect(b.view.getByRole('article', { name: '古いデータの移行' }).closest('section')?.ariaLabel).toBe('終わった')
})

test('オフラインの間に別々に動かしても、つなぎ直すと、両方の操作が残る', () => {
  const net = network()
  const [a, b] = [openTab('A', net), openTab('B', net)]
  settle(net)
  b.press('オフラインにする')
  a.press('利用者への案内を終わったへ')
  b.press('古いデータの移行を終わったへ')
  settle(net)
  expect(b.view.getByRole('status').textContent).toBe('オフライン（未送信 1件）')
  expect([a.total(), b.total()]).toEqual(['受注システムの入れ替え 3 / 7', '受注システムの入れ替え 4 / 7'])
  b.press('オンラインにする')
  settle(net)
  expect([a.total(), b.total()]).toEqual(['受注システムの入れ替え 5 / 7', '受注システムの入れ替え 5 / 7'])
  expect([a.conflict(), b.conflict()]).toEqual([null, null])
})

test('同じ作業を同時に別々の列へ動かすと、進んでいるほうを残し、選び直せる', () => {
  const net = network()
  const [a, b] = [openTab('A', net), openTab('B', net)]
  a.press('受注の受付を終わったへ')
  b.press('受注の受付をこれからへ')
  settle(net)
  for (const tab of [a, b]) {
    // 在庫との照合だけが、両方の操作で別々の列へ動いた
    expect(tab.statusOf('t6')).toBe('done')
    expect(within(tab.conflict()!).getByRole('group', { name: '在庫との照合' }).textContent).toContain(
      'A：受注の受付を終わったへ、B：受注の受付をこれからへ',
    )
  }
  b.press('これからに変える')
  settle(net)
  expect([a.statusOf('t6'), b.statusOf('t6')]).toEqual(['todo', 'todo'])
  expect([a.conflict(), b.conflict()]).toEqual([null, null])
})

test('相手の操作を見た後で動かしたときは、同時とはみなさず、後の操作になる', () => {
  const net = network()
  const [a, b] = [openTab('A', net), openTab('B', net)]
  a.press('利用者への案内を終わったへ')
  settle(net)
  b.press('利用者への案内をこれからへ')
  settle(net)
  expect([a.statusOf('t11'), b.statusOf('t11')]).toEqual(['todo', 'todo'])
  expect(a.conflict()).toBeNull()
})

test('オフラインで動かしてタブを閉じても、開き直せば、ほかの利用者とそろう', () => {
  const net = network()
  const [a, b] = [openTab('A', net), openTab('B', net)]
  b.press('オフラインにする')
  b.press('利用者への案内を終わったへ')
  settle(net)
  expect(a.statusOf('t11')).toBe('todo')
  const again = openTab('B', net)
  again.press('古いデータの移行を終わったへ')
  settle(net)
  expect([a.total(), again.total()]).toEqual(['受注システムの入れ替え 5 / 7', '受注システムの入れ替え 5 / 7'])
  expect(a.events.getState()).toEqual(again.events.getState())
})

test('同じ利用者がタブを2つ開いて同時に動かしても、イベントを上書きしない', () => {
  const net = network()
  const [one, two] = [openTab('A', net), openTab('A', net, 'A-2')]
  one.press('利用者への案内を終わったへ')
  two.press('古いデータの移行を終わったへ')
  settle(net)
  expect([one.total(), two.total()]).toEqual(['受注システムの入れ替え 5 / 7', '受注システムの入れ替え 5 / 7'])
  expect(Object.keys(localStorage).filter((k) => k.startsWith('A/events/'))).toHaveLength(2)
  expect(openTab('A', net, 'A-3').total()).toBe('受注システムの入れ替え 5 / 7')
})

test('途中のイベントが届かなかったら、足りない分をもう一度もらう', () => {
  const net = network()
  const [a, b] = [openTab('A', net), openTab('B', net)]
  settle(net)
  net.loseIf(() => true)
  a.move('t11', 'doing')
  settle(net)
  net.loseIf(() => false)
  a.move('t9', 'done')
  settle(net)
  expect(b.events.getState()).toEqual(a.events.getState())
  expect(b.events.getState()).toHaveLength(2)
})

test('3人がオンラインとオフラインを行き来しながら不規則に動かしても、全員が同じ state になる', () => {
  // 結果を再現できる乱数（線形合同法）
  let seed = 1
  const pick = <T,>(from: readonly T[]) => from[(seed = (seed * 48271) % 2147483647) % from.length]!
  let conflicts = 0
  for (let round = 0; round < 30; round++) {
    const net = network()
    const tabs = ['A', 'B', 'C'].map((user) => openTab(user, net))
    let made = 0
    for (let step = 0; step < 40; step++) {
      const tab = pick(tabs)
      const before = tab.events.getState().length
      const what = pick(['move', 'move', 'move', 'toggle', 'deliver'] as const)
      if (what === 'move') tab.move(pick(example).id, pick(['todo', 'doing', 'done'] as const))
      if (what === 'toggle') fireEvent.click(tab.view.getByRole('button', { name: /ラインにする$/ }))
      if (what === 'deliver') settle(net)
      else made += tab.events.getState().length - before
    }
    for (const tab of tabs) {
      const online = tab.view.queryByRole('button', { name: 'オンラインにする' })
      if (online) fireEvent.click(online)
    }
    settle(net)
    const [first, ...others] = tabs
    expect(first!.events.getState()).toHaveLength(made)
    for (const tab of others) {
      expect(tab.events.getState()).toEqual(first!.events.getState())
      expect(tab.tasks.getState()).toEqual(first!.tasks.getState())
      expect(tab.conflict()?.textContent).toBe(first!.conflict()?.textContent)
    }
    if (first!.conflict()) conflicts++
    cleanup()
    localStorage.clear()
  }
  // 同時に動かした場合も、実際に試せている
  expect(conflicts).toBeGreaterThan(5)
})

test('見つけられない：動かす前から終わっていた作業は、もう一方の操作だけが効く', () => {
  const net = network()
  const [a, b] = [openTab('A', net), openTab('B', net)]
  // A は枝の全部を「終わった」にしたつもりでも、画面の設計はもう終わっていたので、イベントに書かれない
  a.move('t2', 'done')
  b.move('t3', 'todo')
  settle(net)
  expect([a.statusOf('t3'), b.statusOf('t3')]).toEqual(['todo', 'todo'])
  expect(a.conflict()).toBeNull()
})

test('保存に失敗したら、state も変わらない', () => {
  const storage = {
    getItem: () => null,
    key: () => null,
    length: 0,
    setItem: () => {
      throw new Error('容量不足')
    },
  }
  const log = createEventLog({ key: 'events', client: 'a', by: 'A', storage })
  expect(() => log.append({ type: 'moved' })).toThrow('容量不足')
  expect([log.events.getState(), log.counts()]).toEqual([[], {}])
})

test('間違いは、型エラーになる', () => {
  type Known = { type: 'moved'; id: string; to: 'todo' | 'doing' | 'done'; leaves: string[] }
  const log = createEventLog<Known>({ key: 'events', client: 'a', by: 'A', storage: localStorage })
  const plain = state<Known[]>([]).value
  void (() => currentTasks({ events: plain, first: example }))
  // @ts-expect-error 定義にないイベントは追加できない
  void (() => log.append({ type: 'renamed' }))
  // @ts-expect-error 何を見た後の操作かが分からない並びからは、同時に動かした作業を見つけられない
  void (() => settleConflicts({ events: plain, append: log.append }))
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [009 イベントソーシング](../009-event-sourcing/README.md) | 012 この案 |
| --- | --- | --- | --- |
| 正本 | タスクの一覧 | 1つのタブのイベント | 全員のイベントの集まり |
| イベントの順番 | なし | 追加した順の番号 | 論理時計と `client` の ID |
| 2つのタブで動かす | 後から保存したほうが、一覧ごと上書きする見込み | 同じ番号に上書きし、片方が消える | 両方残り、同じ state になる |
| 同じ作業を同時に動かす | 気づけない | 気づけない | 画面に出し、選び直せる |
| 取り消し・やり直し | できない | できる | できない |

パーツのつなぎ方は 001・009 と同じです。違うのは、イベントの並びの作り方だけです。

1人で使うなら、009 のほうが仕組みも保存データも小さくて済みます。何人かで同じボードを動かし、通信が切れても続けたいなら、この案が向いています。いつもオンラインで、サーバーが操作の順番を1つに決められるなら、論理時計も `seen` も要りません（作って比べてはいません）。

## 弱い点とオーナーの指摘

弱い点：

- **両方のタブが開いているときしか、そろわない。** 預かるサーバーがないため。A が閉じた後に B を開くと、A の操作は届かない。本番では、いつもつながっている中継役が要る。
- **保存データと開く時間が、増え続ける。** 全員が、全員のイベントを持つ。古いイベントを消すには、全員がそれを受け取ったことを確かめる必要がある。
- **競合を見つけるのは、イベントに書いた作業だけ。** A が枝をまとめて「終わった」へ動かしても、もともと終わっていた作業はイベントに書かれない。B が同時にそれを「これから」へ戻すと、競合にならず、B の操作だけが効く（テストで確かめた）。上位の1回の操作の一部だけが相手の操作で変わることもある。
- **「進んでいるほうを残す」が正しいとは限らない。** やり直しのために戻した作業も、相手が「終わった」にしていれば、選び直すまで終わったと数える。サマリーの件数にも、競合しているとは出ない。
- **取り消しを外した。** 009 の `undone` は「最後の1件」を指すので、ほかの人の操作を取り消しうる。どのイベントを取り消すかを、ID で書く必要がある。
- **localStorage を消した利用者は、同じ番号を使い直しうる。** 消した後、ほかのタブから受け取る前に動かすと、別のイベントが同じ `client` と `seq` を持ち、そろわなくなる見込み。
- **受信したイベントの中身を検証しない。** 古い版のアプリや、悪意のある相手が送ったものも、そのまま足す。利用者の名前も名乗るだけ。
- **最初のタスクの一覧は、全員が同じものを持つ前提。** タスクの追加・削除・移動は扱っていない。
- 1件動かすと、全件を数え直す。001 と同じ。

オーナーの指摘：まだない。
