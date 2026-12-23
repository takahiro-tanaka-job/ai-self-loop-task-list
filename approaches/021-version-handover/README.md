# 021 新しい版のタブが開いたら、古い版のタブは保存をやめて譲る

## 狙い

アプリの版が違うタブが同時に開いていても、保存データに書き込むのを、いちばん新しい版のタブだけにする、シングルリーダーのイベントソーシングのアーキテクチャです。

- **構成**：018 のリーダーの選出と通信に、版の番号と、古い形を最新の形に変える純粋関数を足す。足すのは共通ライブラリと、知らせを出す UI のパーツ2個だけ
- **状態の持ち方**：正本は 018 と同じ localStorage のスナップショットとイベントで、1件ごとに、書いた版の番号を付ける。保存済みのイベントは書き直さず、読むときに最新の形に変える（upcasting）。メモリーの state は、いつも自分の版の形
- **データフロー**：新しい版のタブが開く → 古い版のタブがロックを放し、操作を受け付けなくなる → 新しい版がリーダーになり、読むときに変換する → 古い版が頼んだままの操作も変換して実行する。同じ版どうしは 018 と同じ単方向
- **依存の向き**：パーツどうしは import しない。パーツは自分の版の形しか知らない。版の違いを知るのは `format-v1.ts`・`format-v2.ts` と共通ライブラリだけ
- **トレードオフ**：古いタブが新しいデータを壊さず、頼んだ操作も残る。一方、タブの間のメッセージの形と、古い版の型と変換を、公開した後も守り続ける。新しい版が一度保存したら、古い版には戻せない

## 全体の形

```mermaid
sequenceDiagram
  participant B as 版1のタブ
  participant A as 版1のリーダー
  participant C as 版2のタブ
  participant D as localStorage
  B->>A: request（move, 進行中）
  C->>C: ロックを待つ列に並ぶ
  C-->>A: join（版2）
  C-->>B: join（版2）
  Note over A: 操作を止め、ロックを放す
  Note over B: 操作を止め、待つのをやめる
  Note over C: ロックを受け取る
  D->>C: 版1のイベントを、版2の形に変えて読む
  C-->>B: state（版2、リーダーが代わった）
  B->>C: 返事のない request を頼み直す（版1）
  Note over C: 版2の操作に変えて実行する
  C->>D: 版2のイベントを書く
  C-->>B: done（操作の ID）
```

例の2つの版は、次のように決めました。

| 版 | 保存するデータとメッセージの形 | 画面 |
| --- | --- | --- |
| 印なし | 018 が保存した形。版1と同じ | 018 |
| 1 | `status` は `todo`・`doing`・`done` | 018 に、知らせだけを足したもの |
| 2 | `doing` を `working` と `review` に分けた | 「進行中」の列が「作業中」と「確認待ち」になる |

保存データのキーは 018 と同じで、値の前に版の番号を付けます。例：`events/0` は `1:{"type":"moved",…}`。`picked` は、どの版でも同じ形なので番号を付けません。

決まりは5つです。

1. パーツは、ほかのパーツを import しない。import してよいのは、`library/` と React だけ。
2. **自分より新しい版のメッセージかデータを1つでも見たら、そのタブは保存も操作もやめる。** 続けるには読み込み直す。
3. **古い版の形のデータは、ロックを取ってから読み、書き直さない。** 読むたびに変換する。書き直しの途中で閉じて、新旧の形が混ざる心配がない。
4. **メッセージの外側の形は、版が変わっても変えない。** 下の表の「変えない」の部分を、古い版が読むため。
5. いちど公開した版の型（`V1`）と変換は、変えない。形を変えるときは、次の版を足す。

| メッセージ | 版をまたいで変えない | 版ごとに変わってよい |
| --- | --- | --- |
| すべて | `version` `body.type` | |
| `state` | `newLeader` | `base` `events` |
| `request` | `id` | `name` `args`（新しい版が変換する） |
| `done` | `id` `error` | `events` |

## 共通ライブラリ

5ファイル、合わせて398行です（018 は293行）。`value.ts` は 018 と同じです。

**`library/formats.ts`** 版ごとの形と変換

```ts
/** 版によって形が変わるもの：イベント、スナップショットの state、ほかのタブに頼む操作 */
export type Shape = { event: { type: string }; state: unknown; request: { name: string; args: unknown[] } }

/** どの版の形で書かれたものも、最新の形 F にして返せる。 */
export type Formats<F extends Shape> = {
  version: number
  read: <K extends keyof Shape>(kind: K, from: number, raw: unknown) => F[K]
}

/** いちばん古い版。 */
export const firstFormat = <F extends Shape>(): Formats<F> => ({ version: 1, read: (_, __, raw) => raw as never })

/** 次の版を足す。upgrade は、1つ前の版の形を、新しい版の形にする純粋関数の組。 */
export const nextFormat = <Old extends Shape, New extends Shape>(
  older: Formats<Old>,
  upgrade: { [K in keyof Shape]: (old: Old[K]) => New[K] },
): Formats<New> => {
  const version = older.version + 1
  return {
    version,
    read: (kind, from, raw) => (from === version ? (raw as never) : upgrade[kind](older.read(kind, from, raw))),
  }
}
```

`nextFormat` は、イベント・state・操作の3つの変換を求めます。1つでも書き忘れるか、新しい版の形にならなければ、型エラーになります。中身が型のとおりかは、実行時には確かめません（確かめるなら 017 の検証と合わせます）。

**`library/event-log.ts`** 操作の依頼・実行・引き継ぎ。018 に、版の確認を足した

```ts
import { NewerDataError, type Logged, type Snapshot } from './event-store'
import type { Formats, Shape } from './formats'
import { derive, state, type Value } from './value'

/**
 * 版の違うタブにも届くので、この形は、版が変わっても変えない。
 * 版によって変わってよいのは、base・events・name・args の中身だけ。
 */
type Message<E, S> = { version: number; body: Body<E, S> }
type Body<E, S> =
  | { type: 'join' }
  | { type: 'state'; base: Snapshot<S>; events: Logged<E>[]; newLeader: boolean }
  | { type: 'request'; id: string; name: string; args: unknown[] }
  | { type: 'done'; id: string; from: number; events: Logged<E>[]; error: string | null }

/** BroadcastChannel のうち、使うものだけ。送ったものは、自分のほかの全部のタブに届く。 */
export type Channel = { postMessage: (message: unknown) => void; onmessage: ((event: MessageEvent) => void) | null }

export type Tabs = {
  /** ロックを取り、タブを閉じるまで持ち続ける。ifAvailable なら待たずに、取れたかどうかを返す。 */
  lock: (ifAvailable: boolean) => Promise<boolean>
  /** ロックを放す。待っている途中なら、待つのをやめる。 */
  unlock: () => void
  channel: Channel
  newId: () => string
}

type Needs<F extends Shape, E = F['event'], S = F['state']> = {
  formats: Formats<F>
  store: {
    load: () => { base: Snapshot<S>; saved: Logged<E>[] }
    loadAndCompact: () => { base: Snapshot<S>; saved: Logged<E>[] }
    readFrom: (from: number) => Logged<E>[]
    write: (number: number, event: Logged<E>) => void
  }
  tabs: Tabs
  now: () => number
}

/** 頼める操作。名前と引数は、formats の request と同じでなければならない。 */
type Actions<R extends Shape['request']> = {
  [Name in R['name']]: (...args: Extract<R, { name: Name }>['args']) => void
}

/** 全部のタブで同じイベントの並び。ロックを持つタブ（リーダー）だけが操作を実行し、イベントを保存する。 */
export const openEventLog = async <F extends Shape>({ formats, store, tabs, now }: Needs<F>) => {
  type E = F['event']
  type S = F['state']
  type Asked = { from: number; name: string; args: unknown[] }
  const { value: events, set } = state<Logged<E>[]>([])
  /**
   * waiting は、頼んで返事を待っている操作の件数。error は、最後の操作が失敗した理由。
   * outdated は、新しい版のタブかデータを見つけて、もう操作も保存もしないこと
   */
  const { value: status, set: setStatus } = state({ leading: false, outdated: false, waiting: 0, error: null as string | null })
  const opened = Promise.withResolvers<Snapshot<S> | undefined>()
  const me = tabs.newId()
  let base: Snapshot<S> | undefined
  let actions: Record<string, (...args: never[]) => void> = {}
  let requested = 0
  /** このタブで頼み、まだ結果を受け取っていない操作 */
  const pending = new Map<string, Omit<Asked, 'from'>>()
  /** リーダーが実行した操作の ID。送り直されたものを、もう一度実行しないため。 */
  let handled = new Set<string>()
  /** リーダーがいま実行している操作の ID */
  let running: string | undefined

  const send = (body: Body<E, S>) => {
    const message: Message<E, S> = { version: formats.version, body }
    tabs.channel.postMessage(message)
  }
  const sendState = (newLeader: boolean) => send({ type: 'state', base: base!, events: events.getState(), newLeader })
  /** 新しい版に譲る。run は途中で待たないので、実行している操作の途中で呼ばれることはない。 */
  const retire = () => {
    if (status.getState().outdated) return
    setStatus({ ...status.getState(), leading: false, outdated: true })
    tabs.unlock()
    opened.resolve(undefined)
  }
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
  const run = (id: string, asked: Asked) => {
    // 版の違うタブは、state のイベントから結果を読めないので、もう実行したことも知らせる
    if (handled.has(id)) return send({ type: 'done', id, from: count(), events: [], error: null })
    handled.add(id)
    const from = count()
    let error: string | null = null
    running = id
    try {
      // 古い版のタブが頼んだ操作は、いまの版の操作に直して実行する
      const { name, args } = formats.read('request', asked.from, { name: asked.name, args: asked.args })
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
    // ロックを受け取るのと同時に、新しい版のタブを見つけていた
    if (status.getState().outdated) return
    try {
      if (base) take(count(), store.readFrom(count()))
      else {
        const { base: first, saved } = alone ? store.loadAndCompact() : store.load()
        start(first, saved)
      }
    } catch (e) {
      if (e instanceof NewerDataError) return retire()
      throw e
    }
    handled = new Set(events.getState().map((e) => e.request))
    setStatus({ ...status.getState(), leading: true })
    sendState(true)
    for (const [id, request] of pending) run(id, { from: formats.version, ...request })
  }

  tabs.channel.onmessage = ({ data }: MessageEvent<Message<E, S>>) => {
    const { version: from, body } = data
    // 版を付ける前のアプリのメッセージ
    if (from === undefined) return
    if (from > formats.version) retire()
    const same = from === formats.version
    if (status.getState().leading) {
      if (body.type === 'join') sendState(false)
      if (body.type === 'request') run(body.id, { from, name: body.name, args: body.args })
    } else if (from < formats.version) {
      // 古い版のタブが、こちらが開いたことをまだ知らない
      if (!base && body.type !== 'request') send({ type: 'join' })
    } else if (body.type === 'state') {
      if (same && base) take(body.base.count, body.events)
      else if (same) start(body.base, body.events)
      // 前のリーダーに頼んだまま、結果が残っていない操作を頼み直す
      if (body.newLeader) for (const [id, request] of pending) send({ type: 'request', id, ...request })
    } else if (body.type === 'done') {
      if (same && base) take(body.from, body.events)
      if (!same || base) settle(body.id, body.error)
    }
  }

  if (await tabs.lock(true)) lead(true)
  else if (!status.getState().outdated) {
    // リーダーが閉じるのを待つ列に並んでから、いまの state をもらう
    void tabs.lock(false).then((locked) => locked && lead(false))
    send({ type: 'join' })
  }

  /** 操作の関数を、リーダーで実行する関数に変える。結果は、events が変わることで分かる。 */
  const share = (own: Actions<F['request']>): Actions<F['request']> => {
    actions = own
    const shared = Object.keys(own).map((name) => {
      const request = (...args: unknown[]) => {
        if (status.getState().outdated) return
        const id = `${me}/${requested++}`
        // 複製できない引数は、ここで例外になる
        if (!status.getState().leading) send({ type: 'request', id, name, args })
        pending.set(id, { name, args })
        setStatus({ ...status.getState(), waiting: pending.size })
        if (status.getState().leading) run(id, { from: formats.version, name, args })
      }
      return [name, request]
    })
    return Object.fromEntries(shared)
  }
  const first = await opened.promise
  // 開いたときには、もう新しい版が動いていた
  if (!first) return { status, log: null }
  return { status, log: { base: first.state, events, append, share } }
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

- **`retire` が、古い版のタブを止める。** `run` は途中で `await` しないので、保存の途中で止まることはない。
- **古い版のタブは、新しい版の `state` から `newLeader` だけを読む。** それを合図に、返事のない操作を頼み直す。結果は `done` の `id` と `error` で受け取る。
- **もう実行した操作を頼み直されたら、`done` を返す。** 018 は何も返さず、頼んだタブが `state` のイベントから見つけていた。版が違うと、イベントを読めない。
- **`share` に渡す関数は、`formats` の `request` と同じ名前と引数でなければ、型エラーになる。** 版2が版1の操作を変換できるように、頼める操作も型に書く。

**`library/event-store.ts`** スナップショットとイベントの読み書き。018 に、版の番号を足した

```ts
import type { Formats, Shape } from './formats'

/** 保存したイベント。at は追加した時刻（エポックからのミリ秒）、request は頼んだ操作の ID。 */
export type Logged<E> = E & { at: number; request: string }

/** はじめの count 件のイベントを当てはめた state。その count 件は、保存データから消してよい。 */
export type Snapshot<S> = { count: number; state: S }

type Needs<F extends Shape> = {
  key: string
  formats: Formats<F>
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  first: F['state']
  /** 開いたときに、イベントがこの件数以上あれば、古いものをスナップショットにまとめる */
  compactAt: number
  /** 先頭から何件をまとめてよいか。残したイベントだけで、続きを計算できるところで切る */
  cutOf: (events: Logged<F['event']>[]) => number
  /** state にイベントを順に当てはめる */
  fold: (state: F['state'], events: Logged<F['event']>[]) => F['state']
}

/** 自分より新しい版のアプリが書いたデータを読もうとした */
export class NewerDataError extends Error {}

/** スナップショットとイベントの読み書き。どのタブが書いてよいかは、ここでは決めない。 */
export const createEventStore = <F extends Shape>(needs: Needs<F>) => {
  type E = F['event']
  type S = F['state']
  const { key, formats, storage, first, compactAt, cutOf, fold } = needs

  /** 「版の番号:JSON」の形で書く。JSON ではないので、版を付ける前のアプリは、読もうとすると例外になる。 */
  const write = (name: string, value: object) => storage.setItem(name, `${formats.version}:${JSON.stringify(value)}`)
  /** 書いた版と中身。番号のないものは、版を付ける前のアプリが書いたもので、版1と同じ形 */
  const parse = (text: string) => {
    const mark = /^(\d+):/.exec(text)
    const from = mark ? Number(mark[1]) : 1
    if (from > formats.version) throw new NewerDataError(`版${from}のアプリが保存したデータ`)
    return { from, raw: JSON.parse(text.slice(mark?.[0].length ?? 0)) }
  }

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
      const text = storage.getItem(`${key}/${from + saved.length}`)
      if (text === null) return saved
      const { from: version, raw } = parse(text)
      saved.push({ ...formats.read('event', version, raw), at: raw.at, request: raw.request })
    }
  }
  const load = (): { base: Snapshot<S>; saved: Logged<E>[] } => {
    const text = storage.getItem(`${key}/snapshot`)
    if (text === null) return { base: { count: 0, state: first }, saved: readFrom(0) }
    const { from, raw } = parse(text)
    return { base: { count: raw.count, state: formats.read('state', from, raw.state) }, saved: readFrom(raw.count) }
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
      write(`${key}/snapshot`, next)
    } catch {
      // 容量不足。イベントは全部残っているので、まとめずに開く
      return { base, saved }
    }
    // 消すのは、スナップショットを書いた後
    removeBefore(next.count)
    return { base: next, saved: saved.slice(cut) }
  }
  return { load, loadAndCompact, readFrom, write: (number: number, event: Logged<E>) => write(`${key}/${number}`, event) }
}
```

値を `1:{…}` の形にしたのは、版を付ける前のアプリ（018）に読ませないためです。JSON の中に `version` を足すだけだと、018 は気づかずに読んでしまいます。

**`library/browser-tabs.ts`** Web Locks と BroadcastChannel。`unlock` を足した

```ts
import type { Tabs } from './event-log'

/** ブラウザーの Web Locks と BroadcastChannel。どちらも、同じオリジンのタブの間だけで働く。 */
export const browserTabs = (name: string): Tabs => {
  const held = Promise.withResolvers<void>()
  const waiting = new AbortController()
  return {
    lock: (ifAvailable) =>
      new Promise((resolve) => {
        // ifAvailable と signal は、一緒に渡せない
        const options = ifAvailable ? { ifAvailable } : { signal: waiting.signal }
        const holding = navigator.locks.request(name, options, (lock) => {
          resolve(lock !== null)
          // unlock を呼ぶかタブを閉じるまで、ロックを持ち続ける
          return lock && held.promise
        })
        // 待つのをやめると、AbortError になる
        holding.catch(() => resolve(false))
      }),
    unlock: () => {
      waiting.abort()
      held.resolve()
    },
    channel: new BroadcastChannel(name),
    newId: () => crypto.randomUUID(),
  }
}
```

**`library/value.ts`** 018 と同じ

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

版1は16個です。018 の14個は**1文字も直さず**、UI を2個足しました。版2は、そのうち6個を直しました（合わせて19行）。

| パーツ | 種類 | 引数（UI は Props） | 版2で |
| --- | --- | --- | --- |
| `OutdatedNotice`（足した） | UI | `waiting` `onReload` | 同じ |
| `WaitingNotice`（足した） | UI | | 同じ |
| `move-branch` | アクション | `tasks` `append` | 3行直した |
| `status-columns` | 派生状態 | `items` `counts` | 7行直した |
| `count-below` | 派生状態 | `items` | 4行直した |
| `branch-rows` | 派生状態 | `items` `counts` | 2行直した |
| `move-lines` | 派生状態 | `events` `tasks` `limit` | 2行直した |
| `current-tasks` | 派生状態（reducer） | `events` `first` | 1行直した（型だけ） |
| `undoable-tail` `undo-redo` `saved-value` `BranchList` `Board` `UndoButtons` `MoveLog` `TabStatus` | | 018 と同じ | 同じ |

本物の開発では、版2を作るときに版1のパーツを直接書きかえます。ここでは両方を動かすために、版2で直したものを `parts-v2/` に分けました。**版2のアプリに残る版1のコードは、`format-v1.ts` だけです。**

### 足したパーツ

**`parts/OutdatedNotice.tsx`**

```tsx
type Props = { waiting: number; onReload: () => void }

export const OutdatedNotice = ({ waiting, onReload }: Props) => {
  return (
    <div role="alert" style={{ background: '#fff4d6', padding: 12, marginBottom: 12 }}>
      アプリの新しい版が使われています。このタブは古い版なので、もう動かせません。{' '}
      {waiting > 0 && `まだ返事のない操作が${waiting}件あります。`}
      <button onClick={onReload}>読み込み直す</button>
    </div>
  )
}
```

**`parts/WaitingNotice.tsx`**

```tsx
export const WaitingNotice = () => {
  return (
    <p role="status">
      ほかのタブが保存を終えるのを待っています。続くときは、このアプリを開いているほかのタブを閉じてください。
    </p>
  )
}
```

### 版2で直したパーツ

**`parts-v2/move-branch.ts`**

```ts
import type { Value } from '../library/value'

type Status = 'todo' | 'working' | 'review' | 'done'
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
    // 上位を「作業中」や「確認待ち」にしても、済んだ作業は戻さない
    const keepDone = (to === 'working' || to === 'review') && below.some((t) => t.status !== 'done')
    const leaves = below.filter((t) => t.status !== to && !(keepDone && t.status === 'done')).map((t) => t.id)
    if (leaves.length > 0) append({ type: 'moved', id, to, leaves })
  }
  return { move }
}
```

**`parts-v2/status-columns.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; working: number; review: number; done: number }
type Needs = { items: Value<Item[]>; counts: Value<Map<string, Count>> }

const LABELS = { todo: 'これから', working: '作業中', review: '確認待ち', done: '終わった' } as const

export const statusColumns = ({ items, counts }: Needs) => {
  const columnsOf = derive([items, counts], (all, byId) => {
    const children = Map.groupBy(all, (t) => t.parentId)
    return (rootId: string) => {
      const cards = (children.get(rootId) ?? []).map((t) => {
        const c = byId.get(t.id)!
        const total = c.todo + c.working + c.review + c.done
        // 残りが全部「確認待ち」なら、上位も「確認待ち」
        const open = c.review > 0 && c.review + c.done === total ? 'review' : 'working'
        const status = c.done === total ? 'done' : c.todo === total ? 'todo' : open
        const upper = children.has(t.id)
        return { id: t.id, title: t.title, note: upper ? `${c.done} / ${total}` : '', upper, status }
      })
      return (['todo', 'working', 'review', 'done'] as const).map((id) => ({
        id,
        label: LABELS[id],
        cards: cards.filter((card) => card.status === id),
      }))
    }
  })
  return { columnsOf }
}
```

**`parts-v2/count-below.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; status: 'todo' | 'working' | 'review' | 'done' }
type Count = { todo: number; working: number; review: number; done: number }

export const countBelow = ({ items }: { items: Value<Item[]> }) => {
  const counts = derive([items], (all) => {
    const parents = new Set(all.map((t) => t.parentId))
    const byId = new Map<string, Count>(all.map((t) => [t.id, { todo: 0, working: 0, review: 0, done: 0 }]))
    // 親は子より前に並んでいるので、後ろから足し上げる
    for (const t of all.toReversed()) {
      const own = byId.get(t.id)!
      if (!parents.has(t.id)) own[t.status] = 1
      const above = t.parentId === null ? undefined : byId.get(t.parentId)
      if (above) for (const s of ['todo', 'working', 'review', 'done'] as const) above[s] += own[s]
    }
    return byId
  })
  return { counts }
}
```

**`parts-v2/branch-rows.ts`**

```ts
import { derive, type Value } from '../library/value'

type Item = { id: string; parentId: string | null; title: string }
type Count = { todo: number; working: number; review: number; done: number }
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
        return { id: t.id, title: t.title, depth: depth.get(t.id)!, done: c.done, total: c.todo + c.working + c.review + c.done }
      })
  })
  return { rows }
}
```

**`parts-v2/move-lines.ts`**

```ts
import { derive, type Value } from '../library/value'

type Status = 'todo' | 'working' | 'review' | 'done'
type Event = { at: number } & (
  | { type: 'moved'; id: string; to: Status; leaves: string[] }
  | { type: 'undone' }
  | { type: 'redone' }
)
type Needs = { events: Value<Event[]>; tasks: Value<{ id: string; title: string }[]>; limit: number }

const LABELS = { todo: 'これから', working: '作業中', review: '確認待ち', done: '終わった' } as const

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

**`parts-v2/current-tasks.ts`**

```ts
import { replay } from '../library/event-log'
import type { Value } from '../library/value'

type Status = 'todo' | 'working' | 'review' | 'done'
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

### 018 と同じパーツ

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

## 組み立て

版ごとの形です。版2は、版1の形に変換を足して作ります。

**`format-v1.ts`**

```ts
import { firstFormat } from './library/formats'

type Status = 'todo' | 'doing' | 'done'
type Task = { id: string; parentId: string | null; title: string; status: Status }
type Moved = { type: 'moved'; id: string; to: Status; leaves: string[] }

/** 版1の形。いちど公開したら変えず、変えるときは次の版を足す。 */
export type V1 = {
  state: Task[]
  event: Moved | { type: 'undone' } | { type: 'redone' }
  request: { name: 'move'; args: [id: string, to: Status] } | { name: 'undo'; args: [] } | { name: 'redo'; args: [] }
}
export const formatsV1 = firstFormat<V1>()
```

**`format-v2.ts`**

```ts
import { formatsV1, type V1 } from './format-v1'
import { nextFormat } from './library/formats'

type Status = 'todo' | 'working' | 'review' | 'done'
type Task = { id: string; parentId: string | null; title: string; status: Status }
type Moved = { type: 'moved'; id: string; to: Status; leaves: string[] }

/** 版2の形。「進行中」を「作業中」と「確認待ち」に分けた。 */
export type V2 = {
  state: Task[]
  event: Moved | { type: 'undone' } | { type: 'redone' }
  request: { name: 'move'; args: [id: string, to: Status] } | { name: 'undo'; args: [] } | { name: 'redo'; args: [] }
}

/** 版1の「進行中」は、版2の「作業中」にする。 */
const statusOf = (old: V1['state'][number]['status']): Status => (old === 'doing' ? 'working' : old)

export const formatsV2 = nextFormat<V1, V2>(formatsV1, {
  state: (tasks) => tasks.map((t) => ({ ...t, status: statusOf(t.status) })),
  event: (event) => (event.type === 'moved' ? { ...event, to: statusOf(event.to) } : event),
  request: (asked) => (asked.name === 'move' ? { name: 'move', args: [asked.args[0], statusOf(asked.args[1])] } : asked),
})
```

版2の `assemble.tsx` です。古い版になったタブでは、画面を残したまま `inert` で操作を止め、読み込み直しのボタンを出します。

**`assemble.tsx`**

```tsx
import { formatsV2, type V2 } from './format-v2'
import { openEventLog, type Tabs } from './library/event-log'
import { createEventStore } from './library/event-store'
import { state, useValue } from './library/value'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts-v2/branch-rows'
import { countBelow } from './parts-v2/count-below'
import { currentTasks } from './parts-v2/current-tasks'
import { moveBranch } from './parts-v2/move-branch'
import { moveLines } from './parts-v2/move-lines'
import { MoveLog } from './parts/MoveLog'
import { OutdatedNotice } from './parts/OutdatedNotice'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts-v2/status-columns'
import { TabStatus } from './parts/TabStatus'
import { undoableTail } from './parts/undoable-tail'
import { undoRedo } from './parts/undo-redo'
import { UndoButtons } from './parts/UndoButtons'

type Tasks = V2['state']
type TaskEvent = V2['event']
type Moved = Extract<TaskEvent, { type: 'moved' }>

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
/** compactAt 件以上たまっていたら、開いたときに、移動を keep 回取り消せる分だけを残してまとめる */
const LIMITS = { compactAt: 500, keep: 100 }

/** スナップショットに入れるタスク。画面と同じパーツで計算する。 */
const fold = (base: Tasks, events: TaskEvent[]) => {
  const { active } = undoRedo<Moved>({ events: state(events).value, append: () => {} })
  return currentTasks({ events: active, first: base }).tasks.getState()
}

type Needs = { first: Tasks; storage: Store; tabs: Tabs; reload: () => void; now?: () => number; limits?: typeof LIMITS }

export const assemble = async ({ first, storage, tabs, reload, now = Date.now, limits = LIMITS }: Needs) => {
  // 保存するもの：スナップショットと、その後に起きたことの並びと、選んだ枝
  const { compactAt, keep } = limits
  const { cutOf } = undoableTail({ keep })
  const store = createEventStore<V2>({ key: 'events', formats: formatsV2, storage, first, compactAt, cutOf, fold })
  const { status, log } = await openEventLog({ formats: formatsV2, store, tabs, now })
  if (!log) return { Screen: () => <OutdatedNotice waiting={0} onReload={reload} /> }
  const { base, events, append, share } = log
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
    move: moveBranch({ tasks, append }).move,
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
    const { leading, outdated, waiting, error } = useValue(status)
    const screen = (
      <div inert={outdated} style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <BranchList rows={useValue(rows)} pickedId={pickedId} onPick={picked.set} />
        <div>
          <TabStatus leading={leading} waiting={waiting} error={error} />
          <UndoButtons canUndo={useValue(canUndo)} canRedo={useValue(canRedo)} onUndo={undo} onRedo={redo} />
          <Board rootId={pickedId} columnsOf={useValue(columnsOf)} onMove={move} Inside={Inside} />
          <MoveLog lines={useValue(lines)} />
        </div>
      </div>
    )
    return (
      <>
        {outdated && <OutdatedNotice waiting={waiting} onReload={reload} />}
        {screen}
      </>
    )
  }
  return { Screen }
}
```

版1の組み立てです。018 からの変更は +24 −14 で、版2との違いは、import する形とパーツの11行だけです。

**`assemble-v1.tsx`**

```tsx
import { formatsV1, type V1 } from './format-v1'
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
import { OutdatedNotice } from './parts/OutdatedNotice'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TabStatus } from './parts/TabStatus'
import { undoableTail } from './parts/undoable-tail'
import { undoRedo } from './parts/undo-redo'
import { UndoButtons } from './parts/UndoButtons'

type Tasks = V1['state']
type TaskEvent = V1['event']
type Moved = Extract<TaskEvent, { type: 'moved' }>

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
/** compactAt 件以上たまっていたら、開いたときに、移動を keep 回取り消せる分だけを残してまとめる */
const LIMITS = { compactAt: 500, keep: 100 }

/** スナップショットに入れるタスク。画面と同じパーツで計算する。 */
const fold = (base: Tasks, events: TaskEvent[]) => {
  const { active } = undoRedo<Moved>({ events: state(events).value, append: () => {} })
  return currentTasks({ events: active, first: base }).tasks.getState()
}

type Needs = { first: Tasks; storage: Store; tabs: Tabs; reload: () => void; now?: () => number; limits?: typeof LIMITS }

export const assemble = async ({ first, storage, tabs, reload, now = Date.now, limits = LIMITS }: Needs) => {
  // 保存するもの：スナップショットと、その後に起きたことの並びと、選んだ枝
  const { compactAt, keep } = limits
  const { cutOf } = undoableTail({ keep })
  const store = createEventStore<V1>({ key: 'events', formats: formatsV1, storage, first, compactAt, cutOf, fold })
  const { status, log } = await openEventLog({ formats: formatsV1, store, tabs, now })
  if (!log) return { Screen: () => <OutdatedNotice waiting={0} onReload={reload} /> }
  const { base, events, append, share } = log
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
    move: moveBranch({ tasks, append }).move,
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
    const { leading, outdated, waiting, error } = useValue(status)
    const screen = (
      <div inert={outdated} style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        <BranchList rows={useValue(rows)} pickedId={pickedId} onPick={picked.set} />
        <div>
          <TabStatus leading={leading} waiting={waiting} error={error} />
          <UndoButtons canUndo={useValue(canUndo)} canRedo={useValue(canRedo)} onUndo={undo} onRedo={redo} />
          <Board rootId={pickedId} columnsOf={useValue(columnsOf)} onMove={move} Inside={Inside} />
          <MoveLog lines={useValue(lines)} />
        </div>
      </div>
    )
    return (
      <>
        {outdated && <OutdatedNotice waiting={waiting} onReload={reload} />}
        {screen}
      </>
    )
  }
  return { Screen }
}
```

動かすための残りのファイルです。例のデータは 001 と同じで、版1の形で書いてあります。

**`main.tsx`** 版2のアプリ。版1は、`./assemble-v1` と `example` をそのまま使う

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'
import { formatsV2 } from './format-v2'
import { browserTabs } from './library/browser-tabs'
import { WaitingNotice } from './parts/WaitingNotice'

const root = createRoot(document.getElementById('root')!)
// 引き継ぎはふつう一瞬で終わるので、続いたときだけ知らせる
const timer = setTimeout(() => root.render(<WaitingNotice />), 500)
const { Screen } = await assemble({
  first: formatsV2.read('state', 1, example),
  storage: localStorage,
  tabs: browserTabs('tasks'),
  reload: () => location.reload(),
})
clearTimeout(timer)
root.render(<Screen />)
```

**`example.ts`**

```ts
import type { V1 } from './format-v1'

type Task = V1['state'][number]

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

検証したのは、018 に版の確認を足すだけで、古い版のタブが開いていても、データを壊さず、操作も失わずに引き継げるかです。結果は、**この仕組みを持つ版どうしなら引き継げました。仕組みを入れる前の版（018）のタブは止められず、閉じるまで待つことになりました**。

`node scripts/try-approach.mjs approaches/021-version-handover /tmp/try` で、このファイルのコードを取り出し、型の確認・下の12のテスト・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

- **2つの版を不規則に開き、動かし、閉じても、操作は消えず、重ならない。** 018 と同じ偽のブラウザーで、書き込みと送信のどの時点でも閉じるようにして5,000通りを動かした（下のテストは、そのうちの150通り）。版2が書いた後に版1が書くことも、保存したイベントが上書きされることもなかった。最後に開いていた版1のタブは、全部が譲っていた。
- **テストが、抜けを見つけることも確かめた。** `unlock`・メッセージの版の確認・データの版の確認・もう実行した操作への返事・版2の `join` の送り直し・`lead` の中の確認・頼み直し・操作の変換・`share` の中の確認を1つずつ外すと、どれもテストが通らなくなった。
- **Chromium でも、同じ結果だった。** 版1の3つのタブから1〜4ミリ秒おきに操作を頼み続け、その間に版2を開くのを80回。半分では、版1のリーダーのプロセスを落とした。開いているタブが頼んだ8,017件は全部1回ずつ保存され、版の順番も逆転しなかった。版1のタブが譲ったとき、のべ118のタブに返事のない操作が残っていて、どれも版2が実行した。このときだけ、どの操作もイベントになるように `move-branch` を直して数えた。
- **サーバーがまだ古い版を返しても、壊れない。** 読み込み直したら版1がまた開いた場合は、もう一度知らせが出るだけだった。版2を返すようにすると、続きから動かせた。自動で読み込み直すと、この間は繰り返しになるので、ボタンにした。
- **版2が一度も保存していなければ、版1に戻せる。** 開いただけでは、データを書きかえないため。
- **サマリーから枝を選び、2つの階層を見ながら、上位のタスクを「確認待ち」に動かせた。**

### 仕組みを入れる前の版のタブ

018 をそのままビルドして、同じオリジンで開きました。

| 状況 | 起きたこと |
| --- | --- |
| 018 のタブが先に開いていて、版2を開く | 版2は待ち、0.5秒後に「ほかのタブを閉じてください」と出る。018 は動かし続けられる。018 を閉じると、その続きから版2が始まる |
| 版2が開いているときに、018 を開く | 018 は何も表示しない。版2は動かせる |
| その後に版2を閉じる、または、版2が保存した後に 018 だけを開く | 018 は `JSON.parse` の例外で開けず、何も書かない。ただしロックを持ったままなので、次に開いた版2は、そのタブを閉じるまで待つ |
| 018 のタブが2つあり、版2がリーダーになった後に、残った 018 で動かす | 「返事待ち」のまま、操作は残らない。データは壊れない |

つまり、データは守れますが、古いタブに知らせることも、譲らせることもできません。**この仕組みは、最初に公開する版から入れておく必要があります。**

### 版を確かめないと、どう壊れるか

版1のパーツに版2のタスクを渡すと、「確認待ち」の作業が「終わった」の列に出ました（下の「比較」のテスト）。どの状態にも数えられず、合計が0件になって、`done === total` が成り立つためです。例外は出ないので、画面を見ても気づきにくい壊れ方です。

### 速さ

作った例（1,102件、イベント400件）を Chromium で開き、ページの読み込みを始めてから、最初の表示のレイアウトまでを測りました。12回の中央値で、かっこの中は最小と最大です。

| | 開く |
| --- | --- |
| 018 1つめのタブ | 163ミリ秒（126〜184） |
| 018 2つめのタブ | 169ミリ秒（128〜185） |
| 版1 1つめのタブ | 170ミリ秒（121〜190） |
| 版1 2つめのタブ | 176ミリ秒（139〜200） |
| 版2 1つめのタブ（版1のデータを変換する） | 184ミリ秒（148〜204） |
| 版2 版1のリーダーから引き継ぐ | 180ミリ秒（165〜203） |

差は、どれもばらつきの範囲でした。版1のタブに知らせが出てから、版2の画面が出るまでは、128ミリ秒（111〜137）でした。

作りながら分かったこと：

- 018 は、もう実行した操作を頼み直されると、何も返さなかった。版が同じなら `state` のイベントで分かるが、版が違うと「返事のない操作が1件」のまま残った。テストで見つけ、`done` を返すようにした。
- 古いイベントをまとめて残す件数が少ないと、同じ操作が2回実行された。操作の ID はイベントと一緒に消えるため。テストで残すのを3件にすると5,000通りの途中で起き、10件にするか、まとめるのをやめると起きなかった。アプリでは、移動を100回取り消せる分を残す。
- 譲るのと同時にロックを受け取ることがある。`lead` の最初で確かめないと、版1が版2の後に書いた。

**`app.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { assemble as assembleV2 } from './assemble'
import { assemble as assembleV1 } from './assemble-v1'
import { example } from './example'
import { formatsV1, type V1 } from './format-v1'
import { formatsV2 } from './format-v2'
import { openEventLog, type Channel, type Tabs } from './library/event-log'
import { createEventStore } from './library/event-store'
import { firstFormat, nextFormat, type Formats } from './library/formats'
import { state } from './library/value'
import { countBelow } from './parts/count-below'
import { moveBranch as moveBranchV1 } from './parts/move-branch'
import { statusColumns } from './parts/status-columns'
import { moveBranch } from './parts-v2/move-branch'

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
  const unlocked = new Set<Tab>()
  const post = (route: string, task: () => void) => queues.set(route, [...(queues.get(route) ?? []), task])
  const release = () => {
    while (holder && (!holder.alive() || unlocked.has(holder))) {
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
          if (unlocked.has(tab)) resolve(false)
          else if (!holder) {
            holder = tab
            resolve(true)
          } else if (ifAvailable) resolve(false)
          else waiting.push({ tab, grant: () => resolve(true) })
        }),
      unlock: () => {
        unlocked.add(tab)
        const at = waiting.findIndex((one) => one.tab === tab)
        if (at >= 0) waiting.splice(at, 1)
        release()
      },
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
const openTab = async (from: Browser, version: 1 | 2, limits = NEVER) => {
  const tab = from.open()
  const reload = vi.fn()
  const rest = { storage: tab.storage, tabs: tab, reload, now: () => 0, limits }
  const first = formatsV2.read('state', 1, example)
  const opening = version === 1 ? assembleV1({ first: example, ...rest }) : assembleV2({ first, ...rest })
  await act(() => from.deliver())
  const { Screen } = await opening
  const view = render(<Screen />)
  const ui = within(view.container)
  const press = (name: string) => fireEvent.click(ui.getByRole('button', { name }))
  return {
    tab,
    ui,
    press,
    reload,
    /** サマリーの件数と、全部のカードがどの列にあるか */
    board: () => `${ui.getByRole('navigation').textContent}${ui.getByRole('list').previousSibling?.textContent}`,
    columnOf: (title: string) => ui.getByRole('article', { name: title }).closest('section')?.ariaLabel,
    status: () => ui.getByRole('status').textContent,
    notice: () => ui.queryByRole('alert')?.textContent,
    close: () => {
      tab.closeAfter(0)
      view.unmount()
    },
  }
}
const settle = (from: Browser) => act(() => from.deliver())

const ROUNDS = 150

/** 保存したデータの版。番号のないものは、版を付ける前のアプリが書いたもの */
const versionsIn = (from: Browser) => [...from.kept].map(([k, v]) => `${k} 版${/^(\d+):/.exec(v)?.[1] ?? 'なし'}`)
const OLD = 'アプリの新しい版が使われています'

test('パーツは、共通ライブラリと React のほかを import していない', () => {
  const files = import.meta.glob<string>('./{parts,parts-v2}/*', { query: '?raw', import: 'default', eager: true })
  const imports = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`),
  )
  expect(Object.keys(files)).toHaveLength(22)
  expect(imports.filter((x) => !/ (react|\.\.\/library\/(value|event-log))$/.test(x))).toEqual([])
})

test('版1どうしは、018 と同じように、どちらのタブで上位のタスクを動かしてもそろう', async () => {
  const chrome = browser()
  const [a, b] = [await openTab(chrome, 1), await openTab(chrome, 1)]
  b.press('古いデータの移行を終わったへ')
  await settle(chrome)
  expect(b.ui.getByRole('button', { name: /^受注システムの入れ替え/ }).textContent).toContain('4 / 7')
  expect([a.board(), a.notice(), b.notice()]).toEqual([b.board(), undefined, undefined])
  expect(versionsIn(chrome)).toEqual(['events/0 版1'])
})

test('版2が開くと、版1のタブは譲り、版2が変換した state から続ける', async () => {
  const chrome = browser()
  const [a, b] = [await openTab(chrome, 1), await openTab(chrome, 1)]
  a.press('利用者への案内を進行中へ')
  await settle(chrome)
  const c = await openTab(chrome, 2)
  await settle(chrome)
  expect([a.notice(), b.notice()]).toEqual([expect.stringContaining(OLD), expect.stringContaining(OLD)])
  expect([c.status(), c.columnOf('利用者への案内')]).toEqual(['このタブが保存している', '作業中'])
  // 上位のタスクを、版2で足した列へ動かす。済んだ作業は戻らない
  c.press('受注の受付を確認待ちへ')
  await settle(chrome)
  expect(c.columnOf('受注の受付')).toBe('確認待ち')
  expect(c.ui.getByRole('button', { name: /^受注の受付 2 \/ 4/ })).toBeTruthy()
  // 版1のタブでは、もう何も起きない
  const before = [...chrome.kept]
  for (const old of [a, b]) old.press('利用者への案内を終わったへ')
  await settle(chrome)
  expect([...chrome.kept]).toEqual(before)
  expect(versionsIn(chrome)).toEqual(['events/0 版1', 'events/1 版2'])
  a.press('読み込み直す')
  expect(a.reload).toHaveBeenCalledOnce()
})

test('版1のリーダーがどの時点で閉じても、版1のタブが頼んだ操作は、版2の操作に直して1回だけ実行される', async () => {
  // 0: 何もせず閉じる。1: イベントを書いた直後に閉じる。2: 結果を送った後に閉じる。Infinity: 閉じない
  for (const steps of [0, 1, 2, Infinity]) {
    const chrome = browser()
    const [a, b] = [await openTab(chrome, 1), await openTab(chrome, 1)]
    a.tab.closeAfter(steps)
    b.press('利用者への案内を進行中へ')
    const c = await openTab(chrome, 2)
    await settle(chrome)
    expect([c.columnOf('利用者への案内'), c.status()]).toEqual(['作業中', 'このタブが保存している'])
    expect(b.notice()).toContain(OLD)
    expect(b.notice()).not.toContain('返事のない操作')
    expect(chrome.kept.size).toBe(1)
    cleanup()
  }
})

test('版2が保存した後に版1を開いても、データを書き換えず、読み込み直しを促す', async () => {
  const chrome = browser()
  const c = await openTab(chrome, 2)
  c.press('利用者への案内を確認待ちへ')
  const before = [...chrome.kept]
  // 版2が開いている間に開く
  const a = await openTab(chrome, 1)
  expect(a.ui.getByRole('alert').textContent).toContain(OLD)
  c.close()
  a.close()
  // 版2のタブがないときに開く
  const b = await openTab(chrome, 1)
  expect(b.ui.getByRole('alert').textContent).toContain(OLD)
  expect([...chrome.kept]).toEqual(before)
  // 版1のタブが開いたままでも、版2は待たずに開ける
  expect((await openTab(chrome, 2)).columnOf('利用者への案内')).toBe('確認待ち')
})

test('版2が1度も保存していなければ、版1に戻しても続けられる', async () => {
  const chrome = browser()
  const a = await openTab(chrome, 1)
  a.press('利用者への案内を進行中へ')
  a.close()
  ;(await openTab(chrome, 2)).close()
  expect((await openTab(chrome, 1)).columnOf('利用者への案内')).toBe('進行中')
})

test('古い版のイベントは、ほかのタブがないときに、版2のスナップショットにまとまる', async () => {
  const chrome = browser()
  const limits = { compactAt: 10, keep: 4 }
  const a = await openTab(chrome, 1, limits)
  for (let i = 0; i < 12; i++) a.press(`利用者への案内を${i % 2 ? '進行中' : '終わった'}へ`)
  const b = await openTab(chrome, 2, limits)
  await settle(chrome)
  // 版1のタブが開いていたので、まだまとめない
  expect(versionsIn(chrome)).toHaveLength(12)
  const before = b.board()
  a.close()
  b.close()
  const c = await openTab(chrome, 2, limits)
  expect(c.board()).toBe(before)
  expect(versionsIn(chrome).sort()).toEqual([8, 9, 10, 11].map((i) => `events/${i} 版1`).concat('events/snapshot 版2').sort())
  c.press('取り消す')
  expect(c.columnOf('利用者への案内')).toBe('終わった')
})

test('版を付ける前のアプリ（018）のデータは開けて、こちらのデータは 018 には読めない', async () => {
  const chrome = browser()
  chrome.kept.set('events/0', JSON.stringify({ type: 'moved', id: 't11', to: 'doing', leaves: ['t11'], at: 0, request: 'x' }))
  const c = await openTab(chrome, 2)
  expect(c.columnOf('利用者への案内')).toBe('作業中')
  c.press('利用者への案内を確認待ちへ')
  // 018 は、JSON.parse の例外で開けない。書き込みもしない
  expect(() => JSON.parse(chrome.kept.get('events/1')!)).toThrow(SyntaxError)
  // 018 のメッセージには答えず、018 に分かるメッセージも送らない
  const got = vi.fn()
  const old = chrome.open()
  old.channel.onmessage = ({ data }) => got(data.type)
  old.channel.postMessage({ type: 'request', id: 'y', name: 'move', args: ['t11', 'doing'] })
  old.channel.postMessage({ type: 'join' })
  await settle(chrome)
  expect(c.columnOf('利用者への案内')).toBe('確認待ち')
  c.press('利用者への案内を終わったへ')
  await settle(chrome)
  expect(got.mock.calls).toEqual([[undefined]])
})

test('比較：版を確かめずに版1で版2のデータを読むと、「確認待ち」が「終わった」に見える', () => {
  const items = state(example.with(10, { ...example[10]!, status: 'review' as 'doing' })).value
  const { counts } = countBelow({ items })
  const done = statusColumns({ items, counts }).columnsOf.getState()('t1').find((column) => column.id === 'done')!
  expect(done.cards.map((card) => card.title)).toEqual(['利用者への案内'])
})

/** 頼まれた操作を、そのまま1件のイベントにするだけのアプリ。版2で、名前と形を変えた */
type C1 = { event: { type: 'added'; what: string }; state: number; request: { name: 'add'; args: [string] } }
type C2 = { event: { type: 'put'; text: string }; state: { sum: number }; request: { name: 'put'; args: [{ text: string }] } }
const c1 = firstFormat<C1>()
const c2 = nextFormat<C1, C2>(c1, {
  event: ({ what }) => ({ type: 'put', text: what }),
  state: (sum) => ({ sum }),
  request: ({ args: [text] }) => ({ name: 'put', args: [{ text }] }),
})
const openCounter = async (tab: Tab, version: 1 | 2) => {
  const common = { key: 'n', storage: tab.storage, compactAt: 14, cutOf: (events: unknown[]) => events.length - 10 }
  const now = () => 0
  if (version === 1) {
    const store = createEventStore<C1>({ ...common, formats: c1, first: 0, fold: (sum, events) => sum + events.length })
    const { status, log } = await openEventLog({ formats: c1, store, tabs: tab, now })
    if (!log) return { status, add: () => {}, seen: () => [], total: () => 0 }
    const { add } = log.share({ add: (what) => log.append({ type: 'added', what }) })
    const seen = () => log.events.getState().map((e) => e.what)
    return { status, add, seen, total: () => log.base + seen().length }
  }
  const store = createEventStore<C2>({
    ...common,
    formats: c2,
    first: { sum: 0 },
    fold: ({ sum }, events) => ({ sum: sum + events.length }),
  })
  const { status, log } = await openEventLog({ formats: c2, store, tabs: tab, now })
  if (!log) throw new Error('版2より新しい版はない')
  const { put } = log.share({ put: ({ text }) => log.append({ type: 'put', text }) })
  const seen = () => log.events.getState().map((e) => e.text)
  return { status, add: (text: string) => put({ text }), seen, total: () => log.base.sum + seen().length }
}

test('2つの版を不規則に開き、動かし、どの時点で閉じても、操作はちょうど1回だけ反映され、版2の後に版1は書かない', async () => {
  const times = { handedOver: 0, upgraded: 0, compacted: 0 }
  for (let seed = 1; seed <= ROUNDS; seed++) {
    let x = seed
    const random = (n: number) => (x = (x * 48271) % 2147483647) % n
    const chrome = browser()
    const open: { tab: Tab; version: 1 | 2; log?: Awaited<ReturnType<typeof openCounter>>; asked: string[] }[] = []
    /** いちど保存したイベントを、消された後も覚えておく */
    const everSaved = new Map<string, string>()
    let newest = 1
    const watch = () => {
      for (const [k, v] of chrome.kept) {
        const version = Number(v[0])
        const raw = JSON.parse(v.slice(2))
        const what: string = k === 'n/snapshot' ? v : (raw.what ?? raw.text)
        if (everSaved.get(k) === what) continue
        // 保存したイベントは、ほかのイベントで上書きされない。書く版は、古くならない
        if (k !== 'n/snapshot') expect(everSaved.has(k)).toBe(false)
        expect(version).toBeGreaterThanOrEqual(newest)
        newest = version
        everSaved.set(k, what)
      }
      const saved = [...everSaved].filter(([k]) => k !== 'n/snapshot').map(([, what]) => what)
      expect(new Set(saved).size).toBe(saved.length)
      return saved
    }
    const openOne = (version: 1 | 2) => {
      const one: (typeof open)[number] = { tab: chrome.open(), version, asked: [] }
      open.push(one)
      void openCounter(one.tab, version).then((log) => (one.log = log))
    }
    const steps = async (count: number, newer: number) => {
      for (let i = 0; i < count; i++) {
        const living = open.filter(({ tab }) => tab.alive())
        const one = living[random(Math.max(living.length, 1))]
        const dice = random(20)
        if (living.length === 0 || (dice === 0 && living.length < 5)) openOne(random(10) < newer ? 2 : 1)
        else if (dice < 6 && one?.log && !one.log.status.getState().outdated) {
          const what = `${open.indexOf(one)}-${one.asked.length}`
          one.asked.push(what)
          one.log.add(what)
        } else if (dice === 6) {
          if (one?.log?.status.getState().leading) times.handedOver++
          // このまま、あと0〜4回だけ書き込みか送信をして閉じる
          one?.tab.closeAfter(random(5))
        } else await chrome.deliverOne(random)
        watch()
      }
    }
    await steps(60, 0)
    if (open.some(({ log }) => log && log.status.getState().waiting > 0)) times.upgraded++
    await steps(80, 5)
    openOne(2)
    await chrome.deliver()
    const saved = watch()
    const living = open.filter(({ tab }) => tab.alive())
    for (const { version, log, asked } of living) {
      expect(asked.filter((what) => !saved.includes(what))).toEqual([])
      expect(log!.status.getState()).toMatchObject({ waiting: 0, outdated: version === 1 })
      if (version === 1) continue
      expect(log!.total()).toBe(saved.length)
      expect(log!.seen()).toEqual(saved.slice(saved.length - log!.seen().length))
    }
    expect(living.filter(({ log }) => log!.status.getState().leading)).toHaveLength(1)
    if (chrome.kept.has('n/snapshot')) times.compacted++
  }
  expect(times.handedOver).toBeGreaterThan(ROUNDS)
  expect(times.upgraded).toBeGreaterThan(ROUNDS / 4)
  expect(times.compacted).toBeGreaterThan(ROUNDS / 10)
})

test('版2の操作は、残りが全部「確認待ち」の上位を「確認待ち」の列に置けるように、済んだ作業を戻さない', () => {
  const append = vi.fn()
  const { move } = moveBranch({ tasks: state(formatsV2.read('state', 1, example)).value, append })
  move('t4', 'review')
  expect(append).toHaveBeenCalledExactlyOnceWith({ type: 'moved', id: 't4', to: 'review', leaves: ['t6', 't7'] })
})

test('間違いは、型エラーになる', () => {
  const tab = browser().open()
  const base = { key: 'events', storage: tab.storage, first: example, compactAt: 9, fold: () => example, cutOf: () => 0 }
  const store = createEventStore<V1>({ ...base, formats: formatsV1 })
  type V3 = Omit<V1, 'state'> & { state: { owner: string }[] }
  // @ts-expect-error 新しい版の形にならない変換は、足せない
  const v3: Formats<V3> = nextFormat<V1, V3>(formatsV1, { state: (s) => s, event: (e) => e, request: (r) => r })
  // @ts-expect-error 変換を書き忘れた種類がある
  nextFormat<V1, V1>(formatsV1, { state: (s) => s, event: (e) => e })
  void (async () => {
    const { log } = await openEventLog({ formats: formatsV1, store, tabs: tab, now: () => 0 })
    const { move } = moveBranchV1({ tasks: state(example).value, append: log!.append })
    const nothing = () => {}
    log!.share({ move, undo: nothing, redo: nothing })
    // @ts-expect-error 形に書いた操作を、実装し忘れている
    log!.share({ move, undo: nothing })
    // @ts-expect-error 形に書いていない操作は、頼めない
    log!.share({ move, undo: nothing, redo: nothing, rename: nothing })
    // @ts-expect-error 版1の store に、版2の formats は使えない
    await openEventLog({ formats: formatsV2, store, tabs: tab, now: () => 0 })
  })
  expect(v3.version).toBe(2)
})
```

## ほかの方式との違い

| | [015 スナップショット](../015-snapshots/README.md) | [017 検証して読み込む](../017-validated-loading/README.md) | [018 タブのリーダー](../018-tab-leader/README.md) | 021 この案 |
| --- | --- | --- | --- | --- |
| 前提にするタブ | 1つ | 1つ | いくつでも。全部が同じ版 | いくつでも。版が違ってもよい |
| 古い形のデータ | 扱わない | 開くときに変換し、書き直す | 扱わない | 読むときに変換し、書き直さない |
| 開いたままの古いタブ | 上書きする | 上書きする | 形の違うイベントを混ぜる | 書くのをやめ、読み込み直しを促す |
| 新しすぎるデータ | 気づかない | 開かずに理由を出す | 気づかない | 開かずに読み込み直しを促す |
| 壊れたデータ | 気づかない | 1件ずつ分けて残す | 気づかない | 気づかない |

IndexedDB には、新しい版で開くと、古い版のタブに `versionchange` イベントが届き、接続を閉じるまで待つ仕組みがあります。この案は、同じ役割を localStorage・Web Locks・BroadcastChannel で作ったものです。保存先を IndexedDB にできるなら、譲る部分はブラウザーに任せられます。頼んだままの操作を引き継ぐ部分は、それでも要ります。

## 弱い点とオーナーの指摘

弱い点：

- **最初の版から入れておかないと、効かない。** 入れる前の版のタブには、閉じてもらうしかない。
- **新しい版に不具合があっても、古い版には戻せない。** 版2が1件でも保存すると、版1では開けない。直した版3を出すことになる。
- **メッセージの外側の形を変えられない。** 決まりは型のコメントに書いただけで、変えても型エラーにならない。
- **古い版の型と変換を、消せない。** まとめていないイベントは、古い形のまま残る。いつなくなるかは分からない。
- **版2のタブが返事の前に全部閉じると、版1が頼んだままの操作は残らない。** 版1のタブは、もうリーダーになれない。「まだ返事のない操作」の件数は出るが、版2をもう一度開く前に読み込み直すと消える。
- **引き継ぎと重なると、1つのタブが続けて頼んだ操作の順番が入れかわることがある。** 先の操作を頼み直す前に、後の操作が新しいリーダーに届くため。Chromium で数ミリ秒おきに頼み続けたときに、そう見られる結果が出た。018 も頼み直し方は同じ。手で押す間隔では起きにくい見込み。
- **古いタブで開いていた画面の状態は、読み込み直すと消える。** この例には入力欄がないので、困るものはない。書きかけの文章があるアプリでは、先に保存する処理が要る。
- **`picked` の形は変えられない。** 版の番号を付けていないため。形を変えるなら、別のキーにする。
- **同じ版の番号のまま形を変えると、見つけられない。** 番号を上げるかどうかは、作る人が決める。

オーナーの指摘：まだありません。
