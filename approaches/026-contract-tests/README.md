# 026 差し替えられるパーツに、共通の契約テストを当てる

## 狙い

同じ役割のパーツが守る動作を、役割ごとに1つの契約テストにまとめ、差し替えの候補を全部そのテストに通してからつなぐアーキテクチャです。

- **構成**：001 の依存性注入のまま、テストでだけ使う契約（`contracts/`）を足す。契約は、役割の Props・引数の型と、守る動作のテストを持つ。`checks.tsx` が、どのパーツにどの契約を当て、組み立てのどの場所がどの契約を求めるかを書く
- **状態の持ち方**：001 と同じく、1つの Zustand の store にタスクの全件を持つ。契約は state を持たず、アプリの動作には関わらない
- **データフロー**：store → 派生状態 → Props → UI → コールバック → アクション → store の単方向で、001 と同じ。テストでは、契約 → パーツ、組み立て → つないだパーツの一覧 → 契約テストの抜けの確認
- **依存の向き**：パーツは、契約もほかのパーツも import しない。契約もパーツを import しない。両方を知っているのは `checks.tsx` だけ
- **トレードオフ**：型は合うのに動作が違うパーツを、つなぐ前に見つけられる。一方、役割ごとに契約を書く手間がかかり、契約に書いていない動作の違いは見つからない

## 全体の形

```mermaid
flowchart TB
  subgraph app["ビルドに入る"]
    A["assemble.ts"] --> P["parts/<br/>savedChunks / savedValue<br/>VirtualList / CssList<br/>Board / PlainBoard"]
  end
  subgraph dev["テストだけで使う"]
    K["checks.tsx<br/>パーツ × 契約、場所 × 契約"] --> C["contracts/<br/>saving / listing / boarding"]
    T["app.test.tsx"] --> K
  end
  K --> P
  T -->|"placed：どの場所に、どのパーツをつないだか"| A
```

決まりは4つです。

1. パーツは、ほかのパーツも契約も import しない。import してよいのは、`library/value` と React だけ。
2. 契約は、パーツを import しない。どれか1つのパーツの作りに合わせたテストは、契約ではなく、そのパーツのテストに書く。
3. 組み立ての場所ごとに、求める契約を `places` に書く。契約を決めない場所も、`null` と書く。書いていない場所があれば、テストが失敗する。
4. 場所につなぐパーツは、その場所の契約テストを受けていなければならない。受けていなければ、テストが失敗する。

| 契約 | 当てるパーツ | つなぐ場所 |
| --- | --- | --- |
| `saving` 一覧の保存 | `saved-chunks`（023）、`saved-value`（001） | タスクの保存、選んだ枝の保存 |
| `listing` 項目の一覧 | `VirtualList`、`CssList`（どちらも 019） | 行の一覧、カードの一覧 |
| `boarding` ボード | `Board`（019）、`PlainBoard`（001 の `Board`） | 外側のボード、内側のボード |

## 共通ライブラリ

3ファイルです。`value.ts` は 001 のまま、`app.ts` は 001 から +8 −3 行、足したのは `contract.ts`（39行）です。

**`library/contract.ts`** 契約を書き、パーツに当て、抜けを探す

```ts
/** 同じ役割のパーツが守る約束。rules の1つずつがテストで、破られていたら例外を投げる。 */
export type Contract<Role> = { name: string; rules: Record<string, (role: Role) => void | Promise<void>> }

export const contract = <Role>(name: string, rules: Contract<Role>['rules']): Contract<Role> => ({ name, rules })

/** パーツ1つに契約を当てたもの。tests を順に動かすと、契約テストになる。 */
export type Check = { contract: object; part: object; name: string; tests: [string, () => void | Promise<void>][] }

/** パーツに契約を当てる。引数の形が役割と違うパーツは、adapt で合わせる。合わなければ型エラーになる。 */
export const check = <Role, Part extends { name: string }>(
  { name, rules }: Contract<Role>,
  part: Part,
  adapt: (part: Part) => NoInfer<Role>,
): Check => ({
  contract: rules,
  part,
  name: `${name}：${part.name}`,
  tests: Object.entries(rules).map(([rule, run]) => [rule, () => run(adapt(part))]),
})

type Placed = { place: string; part: object }[]
/** 組み立ての場所ごとの契約。null は、契約を決めないと決めた場所。 */
type Places = Record<string, { name: string; rules: object } | null>

/** 組み立てたアプリのうち、契約テストを受けていないところを、文で返す。全部受けていれば空。 */
export const uncovered = (placed: Placed, places: Places, checks: Check[]): string[] => {
  const known = new Set(placed.map((p) => p.place))
  return [
    ...placed.flatMap(({ place, part }) => {
      const need = places[place]
      if (need === undefined) return [`「${place}」の契約を決めていない`]
      if (need === null || checks.some((c) => c.part === part && c.contract === need.rules)) return []
      return [`「${place}」の ${(part as { name?: string }).name} は、契約「${need.name}」のテストを受けていない`]
    }),
    ...Object.keys(places)
      .filter((place) => !known.has(place))
      .map((place) => `「${place}」という場所はない`),
  ]
}
```

- **`check` は、テストを作るだけで、動かさない。** 契約も `check` も Vitest の `test` を呼ばないので、同じ契約を、Vitest でもブラウザーの中でも動かせます。
- **契約とパーツは、名前ではなく参照で比べます。** 同じ名前の別のパーツを、テスト済みと取り違えません。
- **`adapt` は、引数の形を役割に合わせる関数です。** 組み立てで先に渡す Props（`estimate` など）を、ここで渡します。`NoInfer` を付けて、合わない形を型エラーにしています。

**`library/app.ts`** 001 に、どの場所にどのパーツをつないだか（`placed`）の記録を足した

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
  const placed: { place: string; part: object }[] = []

  const connect = (name: string, part: object, needs: object) => {
    if (names.has(name)) throw new Error(`「${name}」という名前は、もう使っている`)
    names.add(name)
    placed.push({ place: name, part })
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
      connect(name, part, needs)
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
      connect(name, View, needs)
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

    /** どの場所に、どのパーツをつないだか。契約テストの抜けを調べるのに使う。 */
    placed,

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

## パーツ群

13個です。直したのは `saved-value` だけで、001 から +10 −2 行です。ほかの12個は 001・019・023 のままです（`PlainBoard` は、001 の `Board` の名前だけを変えたもの）。

| パーツ | 引数（UI は Props） | 戻り値 | 契約 |
| --- | --- | --- | --- |
| **`saved-value` 状態の永続化** | `key` `first` `storage` | `value` `set` `unsaved` | `saving` |
| `saved-chunks` 配列をチャンクに分けて永続化 | `key` `first` `storage` `size` | `value` `set` `unsaved` | `saving` |
| `VirtualList` 見えている項目だけを描画する | `ids` `estimate` `overscan` `children` | （UI） | `listing` |
| `CssList` 全部を DOM に置く一覧 | `ids` `estimate` `children` | （UI） | `listing` |
| `Board` 列とカード | `rootId` `columnsOf` `onMove` `Inside` `List` | （UI） | `boarding` |
| `PlainBoard` 列とカード（全部を描画する） | `rootId` `columnsOf` `onMove` `Inside` | （UI） | `boarding` |
| `move-branch` 枝を動かすアクション | `items` `save` | `move` | なし |
| `count-below` 下の件数を数える | `items` | `counts` | なし |
| `branch-rows` 枝を行に並べる | `items` `counts` | `rows` | なし |
| `status-columns` 状態の列に分ける | `items` `counts` | `columnsOf` | なし |
| `BranchList` 枝の一覧 | `rows` `pickedId` `onPick` `List` | （UI） | なし |
| `TwoPanes` 左右に並べる | `Left` `Right` | （UI） | なし |
| `WithNotice` 保存できていないことを知らせる | `unsaved` `Body` | （UI） | なし |

### 契約

契約は、役割の型と、守る動作のテストです。テストの名前が、そのまま約束の文になります。

**`contracts/saving.ts`** 一覧を保存するパーツの契約。約束は8つ

```ts
import { expect } from 'vitest'
import { contract } from '../library/contract'
import type { Value } from '../library/value'

type Item = { id: string; title: string }
type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
/** 一覧を保存するパーツ。 */
export type Saving = (env: { key: string; first: Item[]; storage: Kept }) => {
  value: Value<Item[]>
  set: (next: Item[]) => void
  /** 最後の変更を保存できていなければ true。 */
  unsaved: Value<boolean>
}

/** 書き込みを順番に記録する localStorage。limit 文字を超えると、本物と同じく例外を投げる。 */
const memory = (kept = new Map<string, string>()) => {
  const room = { limit: Infinity }
  const log: ((to: Map<string, string>) => void)[] = []
  const change = (write: (to: Map<string, string>) => void) => {
    log.push(write)
    write(kept)
  }
  const setItem = (key: string, text: string) => {
    const used = [...kept].reduce((sum, [k, v]) => sum + (k === key ? 0 : k.length + v.length), 0)
    if (used + key.length + text.length > room.limit) throw new DOMException('容量不足', 'QuotaExceededError')
    change((to) => to.set(key, text))
  }
  const getItem = (key: string) => kept.get(key) ?? null
  return { kept, room, log, getItem, setItem, removeItem: (key: string) => change((to) => to.delete(key)) }
}
const many = (n: number): Item[] => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `作業${i}` }))
const rename = (all: Item[], at: number, title: string) => all.map((t, i) => (i === at ? { ...t, title } : t))
const open = (make: Saving, storage: Kept, first = many(600)) => make({ key: 'k', first, storage })
/** 例外を出して開かなかったら undefined。 */
const tryOpen = (make: Saving, storage: Kept) => {
  try {
    return open(make, storage)
  } catch {
    return undefined
  }
}

/** 1件の変更・全件の変更・追加・削除・全部の削除。 */
const EDITS: ((all: Item[]) => Item[])[] = [
  (all) => rename(all, 3, '1件だけ変更'),
  (all) => all.map((t) => ({ ...t, title: `${t.title}+` })),
  (all) => all.toSpliced(100, 0, { id: 'new', title: '途中に追加' }),
  (all) => all.slice(0, 200),
  () => [],
]

export const saving = contract<Saving>('一覧の保存', {
  'set した配列が、すぐに同じ参照で読め、購読している側にも1回だけ届く': (make) => {
    const { value, set } = open(make, memory())
    const seen: Item[][] = []
    value.subscribe((now) => seen.push(now))
    const next = rename(value.getState(), 3, '変更')
    set(next)
    expect(value.getState()).toBe(next)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toBe(next)
  },
  '何も保存していなければ first で始まり、set が戻った時点で保存が済んでいる': (make) => {
    const storage = memory()
    const { value, set } = open(make, storage)
    expect(value.getState()).toEqual(many(600))
    set(rename(many(600), 599, '変更'))
    expect(open(make, storage, []).value.getState()).toEqual(rename(many(600), 599, '変更'))
  },
  '保存できなくても、set は例外を出さず、画面の state は変わり、unsaved で知らせる': (make) => {
    const storage = memory()
    const { value, set, unsaved } = open(make, storage)
    set(rename(many(600), 0, '保存できる'))
    let told = 0
    value.subscribe(() => told++)
    const before = new Map(storage.kept)
    storage.room.limit = 0
    set(rename(value.getState(), 1, '保存できない'))
    expect(told).toBe(1)
    expect(value.getState()[1]!.title).toBe('保存できない')
    expect(unsaved.getState()).toBe(true)
    expect(storage.kept).toEqual(before)
    storage.room.limit = Infinity
    set(rename(value.getState(), 2, '空きができた'))
    expect(unsaved.getState()).toBe(false)
    expect(open(make, storage).value.getState()).toEqual(value.getState())
  },
  '書き込みのどこで止まっても、開き直すと、前か後の state と完全に一致する': (make) => {
    const storage = memory()
    const { value, set } = open(make, storage)
    set([...many(600)])
    for (const edit of EDITS) {
      const before = value.getState()
      const kept = new Map(storage.kept)
      storage.log.length = 0
      set(edit(before))
      storage.log.forEach((write) => {
        write(kept)
        const shown = JSON.stringify(open(make, memory(new Map(kept))).value.getState())
        expect([before, value.getState()].map((all) => JSON.stringify(all)).includes(shown)).toBe(true)
      })
    }
  },
  '2つのタブで交互に保存しても混ざらず、最後に保存した state になる': (make) => {
    const storage = memory()
    const tabs = [open(make, storage), open(make, storage)]
    for (let i = 0; i < 12; i++) {
      const { value, set } = tabs[i % 2]!
      // 離れた1件ずつを変える。全件を変えると、前のタブの分まで書き直され、食い違いが隠れる
      set(rename(value.getState(), (i * 251) % 600, `変更${i}`))
      expect(open(make, storage).value.getState()).toEqual(value.getState())
    }
  },
  '前の版が保存した JSON の配列を開け、開いただけでは書きかえない': (make) => {
    const storage = memory(new Map([['k', JSON.stringify(many(300))]]))
    expect(open(make, storage).value.getState()).toEqual(many(300))
    expect(storage.log).toHaveLength(0)
  },
  '保存データの一部が消えていたら、欠けたままでは開かない': (make) => {
    const storage = memory()
    open(make, storage).set(rename(many(600), 0, '変更'))
    for (const key of storage.kept.keys()) {
      const rest = memory(new Map(storage.kept))
      rest.kept.delete(key)
      // 全部が消えたのと見分けられないときは、first で始まってよい
      expect([undefined, many(600)]).toContainEqual(tryOpen(make, rest)?.value.getState())
    }
  },
  '読めない保存データを、上書きして消さない': (make) => {
    const storage = memory()
    open(make, storage).set(many(600))
    for (const key of storage.kept.keys()) {
      const broken = memory(new Map(storage.kept).set(key, '{読めない'))
      tryOpen(make, broken)?.set(many(3))
      expect([...broken.kept.values()].join()).toContain('{読めない')
    }
  },
})
```

保存の契約は、保存データの形を決めていません。書き込みを1つずつ止める・キーを1つずつ消すといったテストは、キーがいくつあっても動きます。

**`contracts/listing.tsx`** 項目を並べるコンポーネントの契約。約束は6つ

```tsx
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentType, ReactNode } from 'react'
import { expect } from 'vitest'
import { contract } from '../library/contract'

/** 項目を縦に並べるコンポーネント。画面の外の項目は、描画しなくてもよい。 */
export type Listing = ComponentType<{ ids: string[]; children: (index: number) => ReactNode }>

const HEIGHT = 64
const many = (n: number) => Array.from({ length: n }, (_, i) => `i${i}`)

const show = (List: Listing, first: string[]) => {
  const page = (ids: string[]) => (
    <div data-testid="box" style={{ height: 400, overflowY: 'auto' }}>
      <List ids={ids}>
        {(index) => {
          if (ids[index] === undefined) throw new Error(`${index} 番目の項目はない`)
          return <input aria-label={ids[index]} style={{ display: 'block', height: HEIGHT, boxSizing: 'border-box' }} />
        }}
      </List>
    </div>
  )
  const { rerender } = render(page(first))
  return { change: (ids: string[]) => rerender(page(ids)) }
}
const settle = () => act(() => new Promise((done) => setTimeout(done, 30)))
const scrollTo = async (index: number) => {
  // 高さの見積もりが測った値に替わると行き先がずれるので、合わせ直す
  for (let i = 0; i < 3; i++) {
    const box = screen.getByTestId('box')
    box.scrollTop = index * HEIGHT
    fireEvent.scroll(box)
    await settle()
  }
}
const inputs = () => screen.queryAllByRole<HTMLInputElement>('textbox')
const names = () => inputs().map((e) => e.getAttribute('aria-label'))
const item = (id: string) => screen.getByRole<HTMLInputElement>('textbox', { name: id })

/** 描画したものを片付けてから、次の約束に進む。 */
const shown = (run: (List: Listing) => Promise<void>) => async (List: Listing) => {
  try {
    await run(List)
  } finally {
    cleanup()
  }
}

export const listing = contract<Listing>('項目の一覧', {
  '見えている項目を ids の順に並べ、最後の項目までスクロールで届く': shown(async (List) => {
    show(List, many(300))
    await settle()
    expect(names().slice(0, 6)).toEqual(many(6))
    await scrollTo(297)
    expect(names().slice(-6)).toEqual(many(300).slice(-6))
  }),
  'フォーカスのある項目は、スクロールしても残り、前後の項目にも Tab で移れる': shown(async (List) => {
    show(List, many(300))
    await settle()
    act(() => item('i4').focus({ preventScroll: true }))
    await scrollTo(200)
    expect(document.activeElement).toBe(item('i4'))
    expect(names()).toEqual(expect.arrayContaining(['i3', 'i4', 'i5']))
  }),
  '隣の項目へフォーカスが移る途中で、移動先を消さない': shown(async (List) => {
    show(List, many(300))
    await settle()
    act(() => item('i4').focus({ preventScroll: true }))
    await scrollTo(200)
    const next = item('i5')
    fireEvent.blur(item('i4'), { relatedTarget: next })
    expect(next.isConnected).toBe(true)
  }),
  '前の項目が減っても、残った項目を作り直さない': shown(async (List) => {
    const { change } = show(List, many(300))
    await settle()
    const kept = item('i3')
    kept.value = '入力の途中'
    change(many(300).slice(2))
    await settle()
    expect(item('i3')).toBe(kept)
    expect(names()[0]).toBe('i2')
  }),
  'スクロールした後に項目が減っても、なくなった項目を描画しない': shown(async (List) => {
    const { change } = show(List, many(300))
    await scrollTo(290)
    change(many(3))
    await scrollTo(0)
    expect(names()).toEqual(many(3))
    change([])
    await settle()
    expect(names()).toEqual([])
  }),
  '支援技術に、全部の件数が伝わる': shown(async (List) => {
    show(List, many(300))
    await settle()
    const items = screen.getAllByRole('listitem')
    expect(Number(items[0]!.getAttribute('aria-setsize') ?? items.length)).toBe(300)
  }),
})
```

「画面の外の項目は、描画しなくてもよい」のように、**違ってよいところは約束に書きません**。件数は、`aria-setsize` で伝えても、全部を DOM に置いて伝えてもよいことにしました。

**`contracts/boarding.tsx`** ボードの契約。約束は5つ

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentType } from 'react'
import { expect, vi } from 'vitest'
import { contract } from '../library/contract'

type Card = { id: string; title: string; note: string; upper: boolean }
type Column = { id: string; label: string; cards: Card[] }
/** 1つのタスクの子を、列に分けて見せるコンポーネント。 */
export type Boarding = ComponentType<{
  rootId: string
  columnsOf: (rootId: string) => Column[]
  onMove: (cardId: string, to: string) => void
  Inside?: ComponentType<{ rootId: string }>
}>

const card = (id: string, upper = false): Card => ({ id, title: `作業${id}`, note: upper ? '1 / 2' : '', upper })
/** 列の数も名前も、このアプリのものとは変えてある。 */
const columnsOf = (rootId: string): Column[] => [
  { id: 'x', label: '左', cards: [card(`${rootId}1`, true), card(`${rootId}2`)] },
  { id: 'y', label: '右', cards: [card(`${rootId}3`)] },
]
const column = (name: string) => screen.getByRole('region', { name })
const titles = (name: string) => within(column(name)).queryAllByRole('article').map((e) => e.getAttribute('aria-label'))
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

const shown = (run: (Board: Boarding) => void) => (Board: Boarding) => {
  try {
    run(Board)
  } finally {
    cleanup()
  }
}

export const boarding = contract<Boarding>('ボード', {
  '列ごとに、名前と件数とカードを、渡された順に出す': shown((Board) => {
    render(<Board rootId="a" columnsOf={columnsOf} onMove={() => {}} />)
    expect(titles('左')).toEqual(['作業a1', '作業a2'])
    expect(titles('右')).toEqual(['作業a3'])
    expect(within(column('左')).getByRole('heading').textContent).toBe('左 2')
  }),
  'ほかの列へのボタンだけがあり、押すとカードと列の ID を1回知らせる': shown((Board) => {
    const onMove = vi.fn()
    render(<Board rootId="a" columnsOf={columnsOf} onMove={onMove} />)
    expect(screen.queryByRole('button', { name: '作業a2を左へ' })).toBeNull()
    press('作業a2を右へ')
    expect(onMove.mock.calls).toEqual([['a2', 'y']])
  }),
  '自分では state を持たず、Props が変わるまでカードを動かさない': shown((Board) => {
    const { rerender } = render(<Board rootId="a" columnsOf={columnsOf} onMove={() => {}} />)
    press('作業a2を右へ')
    expect(titles('左')).toEqual(['作業a1', '作業a2'])
    const moved = (id: string) => columnsOf(id).map((c) => ({ ...c, cards: c.id === 'y' ? [card(`${id}2`)] : [] }))
    rerender(<Board rootId="a" columnsOf={moved} onMove={() => {}} />)
    expect([titles('左'), titles('右')]).toEqual([[], ['作業a2']])
    rerender(<Board rootId="b" columnsOf={columnsOf} onMove={() => {}} />)
    expect(titles('左')).toEqual(['作業b1', '作業b2'])
  }),
  '上位のカードの中にだけ Inside を出し、そのカードの ID を渡す': shown((Board) => {
    const Inside = ({ rootId }: { rootId: string }) => <p>{rootId}の中</p>
    render(<Board rootId="a" columnsOf={columnsOf} onMove={() => {}} Inside={Inside} />)
    expect(screen.getAllByText(/の中$/).map((e) => e.textContent)).toEqual(['a1の中'])
  }),
  '入れ子にして内側のカードを動かしても、外側には知らせない': shown((Board) => {
    const outer = vi.fn()
    const inner = vi.fn()
    const Inside = ({ rootId }: { rootId: string }) => <Board rootId={rootId} columnsOf={columnsOf} onMove={inner} />
    render(<Board rootId="a" columnsOf={columnsOf} onMove={outer} Inside={Inside} />)
    press('作業a12を右へ')
    expect(inner.mock.calls).toEqual([['a12', 'y']])
    expect(outer).not.toHaveBeenCalled()
  }),
})
```

### 直したパーツ

**`parts/saved-value.ts`** 保存に失敗しても例外を出さず、`unsaved` で知らせる

```ts
import { state } from '../library/value'

type Needs<T> = { key: string; first: T; storage: Pick<Storage, 'getItem' | 'setItem'> }

export const savedValue = <T>({ key, first, storage }: Needs<T>) => {
  const text = storage.getItem(key)
  const { value, set } = state<T>(text === null ? first : JSON.parse(text))
  const unsaved = state(false)
  value.subscribe((now) => {
    try {
      storage.setItem(key, JSON.stringify(now))
      unsaved.set(false)
    } catch {
      unsaved.set(true)
    }
  })
  return { value, set, unsaved: unsaved.value }
}
```

001 の `saved-value` は、保存の契約の8つのうち1つを守っていませんでした（下の「確かめたこと」）。契約を緩めずに、パーツのほうを直しました。

### 001・019・023 のままのパーツ

**`parts/saved-chunks.ts`** 023 と同じ

```ts
import { state } from '../library/value'

type Needs<T> = {
  key: string
  first: T[]
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  /** 1つのチャンクに入れる件数。 */
  size?: number
}
/** `key` に入れる目次。slots の i 文字目（a か b）が、i 番目のチャンクの、いま正しいほうのキーを表す。 */
type Index = { rev: number; slots: string }

const EMPTY: Index = { rev: 0, slots: '' }
const other = (slot: string | undefined) => (slot === 'a' ? 'b' : 'a')
const same = (a: unknown[], b: unknown[] | undefined) =>
  a.length === b?.length && a.every((item, i) => Object.is(item, b[i]))

export const savedChunks = <T>({ key, first, storage, size = 256 }: Needs<T>) => {
  const keyOf = (i: number, slot: string) => `${key}.${i}.${slot}`
  const readChunk = (slot: string, i: number): T[] => {
    const text = storage.getItem(keyOf(i, slot))
    if (text === null) throw new Error(`保存データの「${keyOf(i, slot)}」がない`)
    return JSON.parse(text)
  }
  /** 目次を読む。配列がそのまま入っていれば、saved-value で保存したデータなので、チャンクはまだない。 */
  const readIndex = (text: string | null): { index: Index; whole?: T[] } => {
    const found: Index | T[] | null = text === null ? null : JSON.parse(text)
    return Array.isArray(found) ? { index: EMPTY, whole: found } : { index: found ?? EMPTY }
  }

  let written = storage.getItem(key)
  const { index: opened, whole } = readIndex(written)
  let index = opened
  let saved = [...index.slots].map(readChunk)
  const { value, set } = state<T[]>(whole ?? (written === null ? first : saved.flat()))
  const unsaved = state(false)

  /** 目次が指していないチャンクを消す。途中で止まった書き込みの残りも、ここで消える。 */
  const sweep = () => {
    const exists = (i: number) => ['a', 'b'].some((slot) => storage.getItem(keyOf(i, slot)) !== null)
    let end = index.slots.length
    while (exists(end)) end += 1
    for (let i = end - 1; i >= 0; i -= 1) {
      for (const slot of ['a', 'b']) if (slot !== index.slots[i]) storage.removeItem(keyOf(i, slot))
    }
  }

  value.subscribe((now) => {
    const found = storage.getItem(key)
    if (found !== written) {
      // 別のタブが保存していた。混ざらないように、全部のチャンクを書き直す
      written = found
      index = readIndex(found).index
      saved = []
    }
    const chunks = Array.from({ length: Math.ceil(now.length / size) }, (_, i) => now.slice(i * size, (i + 1) * size))
    const slots = chunks.map((chunk, i) => (same(chunk, saved[i]) ? index.slots[i]! : other(index.slots[i])))
    try {
      // 変わったチャンクを、使っていないほうのキーに書く。ここで止まっても、目次は前のチャンクを指している
      chunks.forEach((chunk, i) => {
        if (slots[i] !== index.slots[i]) storage.setItem(keyOf(i, slots[i]!), JSON.stringify(chunk))
      })
      const next = { rev: index.rev + 1, slots: slots.join('') }
      const text = JSON.stringify(next)
      // 目次の1回の書き込みで、全部のチャンクが同時に切り替わる
      storage.setItem(key, text)
      index = next
      written = text
      saved = chunks
      unsaved.set(false)
    } catch {
      unsaved.set(true)
    }
    sweep()
  })

  return { value, set, unsaved: unsaved.value }
}
```

**`parts/VirtualList.tsx`** 019 と同じ

```tsx
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

type Props = {
  ids: string[]
  /** まだ描画していない項目の高さの見積もり（px）。描画した項目は、測った高さを使う。 */
  estimate: number
  /** 見えている範囲の前後に、余分に描画しておく高さ（px）。 */
  overscan: number
  children: (index: number) => ReactNode
}

type Layout = { ids: string[]; sizes: Map<string, number>; estimate: number; top: number; bottom: number; keep: string | null }
/** 描画する項目と、その直前に空けておく高さ。 */
type Slot = { index: number; gap: number }

/** top から bottom までに重なる項目と、keep とその前後の項目を選ぶ。残りは高さだけにする。 */
export const pickSlots = ({ ids, sizes, estimate, top, bottom, keep }: Layout): { slots: Slot[]; rest: number } => {
  const kept = keep === null ? -1 : ids.indexOf(keep)
  const slots: Slot[] = []
  let start = 0
  let gap = 0
  ids.forEach((id, index) => {
    const size = sizes.get(id) ?? estimate
    const visible = start < bottom && start + size > top
    if (visible || (kept >= 0 && Math.abs(index - kept) <= 1)) {
      slots.push({ index, gap })
      gap = 0
    } else gap += size
    start += size
  })
  return { slots, rest: gap }
}

type ItemProps = {
  id: string
  index: number
  count: number
  children: (index: number) => ReactNode
  onSize: (id: string, size: number) => void
  onFocused: (id: string) => void
}

const Item = ({ id, index, count, children, onSize, onFocused }: ItemProps) => {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => onSize(id, entry!.borderBoxSize[0]!.blockSize))
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [id, onSize])
  return (
    <div
      ref={box}
      role="listitem"
      aria-setsize={count}
      aria-posinset={index + 1}
      style={{ display: 'flow-root' }}
      onFocus={() => onFocused(id)}
    >
      {children(index)}
    </div>
  )
}

/** 見えている項目だけを描画する。スクロールするのは、祖先の要素でもページ全体でもよい。 */
export const VirtualList = ({ ids, estimate, overscan, children }: Props) => {
  const list = useRef<HTMLDivElement>(null)
  const [sizes, setSizes] = useState(new Map<string, number>())
  const [top, setTop] = useState(0)
  const [bottom, setBottom] = useState(0)
  const [keep, setKeep] = useState<string | null>(null)

  const onSize = (id: string, size: number) =>
    setSizes((now) => (now.get(id) === size ? now : new Map(now).set(id, size)))

  useLayoutEffect(() => {
    const own = list.current!
    const chain: Element[] = []
    for (let e: Element | null = own; e; e = e.parentElement) chain.push(e)
    const clips = chain.slice(1).filter((e) => /auto|scroll|hidden/.test(getComputedStyle(e).overflowY))
    const look = () => {
      const start = own.getBoundingClientRect().top
      const boxes = clips.map((e) => e.getBoundingClientRect())
      const from = Math.max(0, ...boxes.map((b) => b.top)) - start
      const to = Math.min(innerHeight, ...boxes.map((b) => b.bottom)) - start
      // overscan の倍数にそろえ、少しのスクロールでは再レンダリングしない
      setTop((Math.floor(from / overscan) - 1) * overscan)
      setBottom((Math.ceil(to / overscan) + 1) * overscan)
    }
    look()
    // 祖先のどれかの大きさが変わると、この一覧の位置も変わる
    const observer = new ResizeObserver(look)
    chain.forEach((e) => observer.observe(e))
    document.addEventListener('scroll', look, { capture: true, passive: true })
    window.addEventListener('resize', look)
    return () => {
      observer.disconnect()
      document.removeEventListener('scroll', look, { capture: true })
      window.removeEventListener('resize', look)
    }
  }, [overscan])

  const { slots, rest } = pickSlots({ ids, sizes, estimate, top, bottom, keep })
  return (
    <div
      ref={list}
      role="list"
      onBlur={(e) => {
        // ここで隣の項目を消すと、Tab の移動先がなくなる。ウィンドウの切り替えでは、フォーカスのある要素は変わらない
        const stays = [e.relatedTarget, document.activeElement].some((to) => e.currentTarget.contains(to))
        if (!stays) setKeep(null)
      }}
    >
      {slots.flatMap(({ index, gap }) => {
        const id = ids[index]!
        const item = (
          <Item key={id} id={id} index={index} count={ids.length} onSize={onSize} onFocused={setKeep}>
            {children}
          </Item>
        )
        return gap > 0 ? [<div key={`gap ${id}`} style={{ height: gap }} />, item] : [item]
      })}
      <div style={{ height: rest }} />
    </div>
  )
}
```

**`parts/CssList.tsx`** 019 と同じ

```tsx
import type { ReactNode } from 'react'

type Props = { ids: string[]; estimate: number; children: (index: number) => ReactNode }

/** 全部の項目を DOM に置き、画面の外のレイアウトと描画だけを、ブラウザーに省かせる。 */
export const CssList = ({ ids, estimate, children }: Props) => {
  return (
    <div role="list">
      {ids.map((id, index) => (
        <div
          key={id}
          role="listitem"
          style={{ display: 'flow-root', contentVisibility: 'auto', containIntrinsicBlockSize: `auto ${estimate}px` }}
        >
          {children(index)}
        </div>
      ))}
    </div>
  )
}
```

**`parts/Board.tsx`** 019 と同じ

```tsx
import type { ComponentType, ReactNode } from 'react'

type Card = { id: string; title: string; note: string; upper: boolean }
type Column<Id extends string> = { id: Id; label: string; cards: Card[] }
type Props<Id extends string> = {
  rootId: string
  columnsOf: (rootId: string) => Column<Id>[]
  onMove: (cardId: string, to: Id) => void
  /** 上位のカードの中に出すもの。渡さなければ何も出ない。 */
  Inside?: ComponentType<{ rootId: string }>
  /** カードを並べるコンポーネント。どのカードを描画するかは、ここで決まる。 */
  List: ComponentType<{ ids: string[]; children: (index: number) => ReactNode }>
}

export const Board = <Id extends string>({ rootId, columnsOf, onMove, Inside, List }: Props<Id>) => {
  const columns = columnsOf(rootId)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, 1fr)`, gap: 8, alignItems: 'start' }}>
      {columns.map((column) => (
        <section key={column.id} aria-label={column.label} style={{ background: '#eef1f5', padding: 8 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>
            {column.label} {column.cards.length}
          </h3>
          <List ids={column.cards.map((card) => card.id)}>
            {(index) => {
              const card = column.cards[index]!
              return (
                <article aria-label={card.title} style={{ background: '#fff', margin: '6px 0', padding: 6 }}>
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
              )
            }}
          </List>
        </section>
      ))}
    </div>
  )
}
```

**`parts/PlainBoard.tsx`** 001 の `Board` と同じ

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

export const PlainBoard = <Id extends string>({ rootId, columnsOf, onMove, Inside }: Props<Id>) => {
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

**`parts/BranchList.tsx`** 019 と同じ

```tsx
import type { ComponentType, ReactNode } from 'react'

type Row = { id: string; title: string; depth: number; done: number; total: number }
type Props = {
  rows: Row[]
  pickedId: string
  onPick: (id: string) => void
  /** 行を並べるコンポーネント。どの行を描画するかは、ここで決まる。 */
  List: ComponentType<{ ids: string[]; children: (index: number) => ReactNode }>
}

export const BranchList = ({ rows, pickedId, onPick, List }: Props) => {
  return (
    <nav aria-label="上位のタスク">
      <List ids={rows.map((row) => row.id)}>
        {(index) => {
          const row = rows[index]!
          return (
            <button
              aria-pressed={row.id === pickedId}
              onClick={() => onPick(row.id)}
              style={{ display: 'block', width: '100%', textAlign: 'left', paddingLeft: 8 + row.depth * 16 }}
            >
              {row.title} {row.done} / {row.total}
            </button>
          )
        }}
      </List>
    </nav>
  )
}
```

**`parts/TwoPanes.tsx`** 001 と同じ

```tsx
import type { ComponentType } from 'react'

export const TwoPanes = ({ Left, Right }: { Left: ComponentType; Right: ComponentType }) => {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
      <div style={{ height: '100vh', overflow: 'auto' }}>
        <Left />
      </div>
      <div style={{ height: '100vh', overflow: 'auto' }}>
        <Right />
      </div>
    </div>
  )
}
```

**`parts/WithNotice.tsx`** 023 と同じ

```tsx
import type { ComponentType } from 'react'

export const WithNotice = ({ unsaved, Body }: { unsaved: boolean; Body: ComponentType }) => {
  return (
    <>
      {unsaved && (
        <p role="alert" style={{ margin: 0 }}>
          変更を保存できていません。このタブを閉じると、最後に保存できたところまで戻ります。
        </p>
      )}
      <Body />
    </>
  )
}
```

**`parts/move-branch.ts`** 001 と同じ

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

**`parts/count-below.ts`** 001 と同じ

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

**`parts/branch-rows.ts`** 001 と同じ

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

**`parts/status-columns.ts`** 001 と同じ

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

## 組み立て

**`assemble.ts`**

```ts
import { createApp } from './library/app'
import { Board } from './parts/Board'
import { BranchList } from './parts/BranchList'
import { branchRows } from './parts/branch-rows'
import { countBelow } from './parts/count-below'
import { moveBranch } from './parts/move-branch'
import { savedChunks } from './parts/saved-chunks'
import { savedValue } from './parts/saved-value'
import { statusColumns } from './parts/status-columns'
import { TwoPanes } from './parts/TwoPanes'
import { VirtualList } from './parts/VirtualList'
import { WithNotice } from './parts/WithNotice'

export type Task = { id: string; parentId: string | null; title: string; status: 'todo' | 'doing' | 'done' }
type Status = Task['status']

export const assemble = (first: Task[], storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) => {
  const app = createApp()

  // 状態
  const tasks = app.use('タスクの保存', savedChunks<Task>, { key: 'tasks', first, storage })
  const picked = app.use('選んだ枝の保存', savedValue<string>, { key: 'picked', first: first[0]!.id, storage })

  // 計算と操作
  const { move } = app.use('枝を動かす', moveBranch<Task>, { items: tasks.value, save: tasks.set })
  const { counts } = app.use('下の件数', countBelow, { items: tasks.value })
  const { rows } = app.use('枝の行', branchRows, { items: tasks.value, counts })
  const { columnsOf } = app.use('状態の列', statusColumns, { items: tasks.value, counts })

  // UI
  const Rows = app.show('行の一覧', VirtualList, { estimate: 22, overscan: 300 })
  const Cards = app.show('カードの一覧', VirtualList, { estimate: 64, overscan: 300 })
  const Summary = app.show('サマリー', BranchList, { rows, pickedId: picked.value, onPick: picked.set, List: Rows })
  const Inside = app.show('内側のボード', Board<Status>, { columnsOf, onMove: move, List: Cards })
  const Outside = app.show('外側のボード', Board<Status>, {
    columnsOf,
    onMove: move,
    rootId: picked.value,
    Inside,
    List: Cards,
  })
  const Panes = app.show('左右の配置', TwoPanes, { Left: Summary, Right: Outside })
  const Screen = app.show('画面', WithNotice, { unsaved: tasks.unsaved, Body: Panes })

  return { Screen, diagram: app.diagram, placed: app.placed }
}
```

019 の組み立てで、タスクの保存を `saved-chunks` に替え、023 の `WithNotice` をつないだものです。契約のことは何も書いていません。

**`checks.tsx`** テストだけで使う。パーツと契約、場所と契約の対応

```tsx
import type { ComponentProps } from 'react'
import { boarding } from './contracts/boarding'
import { listing, type Listing } from './contracts/listing'
import { saving } from './contracts/saving'
import { check } from './library/contract'
import { Board } from './parts/Board'
import { CssList } from './parts/CssList'
import { PlainBoard } from './parts/PlainBoard'
import { savedChunks } from './parts/saved-chunks'
import { savedValue } from './parts/saved-value'
import { VirtualList } from './parts/VirtualList'

const Cards = (props: ComponentProps<Listing>) => <VirtualList estimate={64} overscan={300} {...props} />

/** 契約テストを当てるパーツ。差し替えの候補は、ここに1行足してから組み立てにつなぐ。 */
export const checks = [
  check(saving, savedChunks, (part) => part),
  check(saving, savedValue, (part) => part),
  check(listing, VirtualList, (List) => (props) => <List estimate={64} overscan={300} {...props} />),
  check(listing, CssList, (List) => (props) => <List estimate={64} {...props} />),
  check(boarding, Board, (Part) => (props) => <Part {...props} List={Cards} />),
  check(boarding, PlainBoard, (part) => part),
]

/** 組み立ての場所ごとの契約。差し替える予定のない場所は null にする。 */
export const places = {
  タスクの保存: saving,
  選んだ枝の保存: saving,
  枝を動かす: null,
  下の件数: null,
  枝の行: null,
  状態の列: null,
  行の一覧: listing,
  カードの一覧: listing,
  サマリー: null,
  内側のボード: boarding,
  外側のボード: boarding,
  左右の配置: null,
  画面: null,
}
```

パーツを差し替えるときの手順は、次の3つです。

1. `checks` に1行足して、契約テストを通す。
2. `assemble.ts` で、つなぐパーツを替える。
3. 1を忘れて2をすると、テストが `「タスクの保存」の savedPersist は、契約「一覧の保存」のテストを受けていない` のような文で失敗する。

動かすための残りのファイルです。

**`main.tsx`**

```tsx
import { createRoot } from 'react-dom/client'
import { assemble } from './assemble'
import { example } from './example'

const { Screen } = assemble(example, localStorage)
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

検証したのは、型は合うのに動作が違うパーツを、共通のテストでつなぐ前に見つけられるかです。結果は、**過去の案で分かっている不具合や食い違い13件のうち、9件を見つけられました。型の確認で見つかったものは0件です**。残りの4件は、レイアウトや、契約を決めていない場所の不具合でした。

`node scripts/try-approach.mjs approaches/026-contract-tests /tmp/try` で、このファイルのコードを取り出し、型の確認・45のテスト（うち38が契約テスト）・ビルドが通りました（React 19.3.1、Zustand 5.1.1、Vite 8.4.5、TypeScript 7.1.2、Vitest 5.1.2）。

### 001 の `saved-value` は、契約を守っていなかった

- **保存に失敗すると、`set` が例外を出し、画面が古いまま残った。** 001 と 014 で分かっていた不具合で、023 の `saved-chunks` では起きない。023 の案は、選んだ枝の保存に `saved-value` を使い続けたので、この違いが残っていた。
- **直した後は、容量を使い切った Chromium でも、枝を選ぶと画面が変わった。** 023 で「画面が変わらない見込み」と書いた弱点がなくなった。
- ほかの5個は、直さずに契約を通った。

### 過去の不具合を、いくつ見つけられるか

001〜025 の解説と記録から、この3つの役割とその周りのパーツに当てはまるものを13件選びました。作っている途中で見つけて直した不具合のほか、比べるために作った形の不具合と、弱い点や前提として書いてあった食い違いも含みます。1件ずつパーツに入れ直し、3つの方法で見つかるかを比べました。

- **型**：`tsc` が失敗するか。
- **役割の契約**：この案の形。契約を、パーツとは別のファイルに書く。
- **使う側の契約**：値を使うパーツが、自分の引数と Props に求める動作を書く形（consumer-driven contract）。同じアプリで作り、組み立てた後の本物の引数で動かした。`List` を使う2つのパーツには、この案の一覧の契約と同じ約束を書いた。

| 過去の不具合 | 出どころ | 型 | 役割の契約 | 使う側の契約 |
| --- | --- | --- | --- | --- |
| 保存に失敗すると、画面が古いまま残る | 001・014 | — | 見つかる | — |
| 2つのタブで交互に動かすと、チャンクが欠ける | 023 | — | 見つかる | — |
| 同じキーに上書きし、途中で止まると新旧が混ざる | 023 | — | 見つかる | — |
| 欠けたチャンクを `null` として開く | 023 | — | 見つかる | — |
| アイドル時まで保存を遅らせ、操作を失う | 023 | — | 見つかる | — |
| Zustand の `persist` が、読めないデータを上書きする | 017 | — | 見つかる | — |
| 一部のタスクだけを読み込んで渡す | 016 | — | 見つかる | — |
| フォーカスのある項目の隣がなく、Tab で移れない | 019 | — | 見つかる | 見つかる |
| 隣へ移る途中で、移動先の項目が消える | 019 | — | 見つかる | 見つかる |
| 列の高さをそろえると、スクロールの位置がずれる | 019 | — | — | — |
| チャンクに分けた後、`saved-value` に戻すと開けない | 023 | — | — | — |
| 変えないタスクも複製し、毎回全件を保存する | 023 | — | — | — |
| 親を移すと、親が子より後ろに並び、件数が狂う | 010 | — | — | 見つかる |
| 合計 |  | 0 | **9** | 3 |

- **使う側のパーツは、`localStorage` を知らない。** 保存の失敗・ほかのタブ・途中で止まることは、使う側の引数には現れないので、約束として書けなかった。
- **使う側の契約だけが見つけたものもある。** 「親は子より前に並ぶ」は、件数を数えるパーツが渡される配列に求めることで、どの役割の契約にもなかった。→ 次の題 A-029（#291）で、この前提を型に出す方式を試す。
- **使う側の契約では、同じ約束を2回書いた。** `BranchList` と `Board` は互いを知らないので、`List` への約束をそれぞれが持つ。
- **この数は、知らない不具合を見つける力ではない。** 契約は、過去の不具合を知ったうえで書いた。しかも、はじめの「2つのタブ」のテストは、チャンクが欠ける不具合を見つけられなかった。全件を変える操作を混ぜていて、食い違いが書き直されていたため。離れた1件ずつを変える形に直した。契約のテストも、わざと壊したパーツで確かめる必要がある。

### 契約テストを受けていないパーツをつないだとき

- **場所とパーツの名前が出て、テストが失敗した。** 一覧の契約だけを受けたパーツを、保存の場所につないだ場合も見つかった。
- **契約を決めていない場所と、なくなった場所も出た。** 場所を足したら、契約を書くか、`null` と書くまで、テストは通らない。

### そのほか

- **3つの役割を全部差し替えても、同じテストが通った。** `saved-value`・`CssList`・`PlainBoard` に替えるのに直したのは `assemble.ts` だけで（`PlainBoard` は一覧を使わないので、`places` からは「カードの一覧」を消した）、組み立てたアプリの操作のテストも変えずに通った。
- **Chromium でも、契約テストの38件が全部通った。** `VirtualList` の項目の高さは、本物のレイアウトで測った値になる。`expect` と `vi.fn` は、使う分だけの小さい代わりを書いて動かした。
- **契約は、ビルドしたファイルに入らなかった。**
- **形の違うパーツは、契約を当てる前に型エラーになる。** `unsaved` を返さない保存のパーツと、`estimate` を渡していない `CssList` で確かめた。
- **サマリーから枝を選び、2つの階層を見ながら上位のタスクを動かせた。** Chromium で、リロードした後も続き、コンソールのエラーは出なかった。

作りながら分かったこと：

- **保存データを1つ消すテストは、「例外にする」とは書けなかった。** キーが1つしかない `saved-value` では、消えたのか、まだ保存していないのかを見分けられない。「例外か、`first` で始まるか。欠けたままでは開かない」と書いた。役割の契約は、どの作りでも守れる文にする必要がある。

**`app.test.tsx`**

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { assemble } from './assemble'
import { checks, places } from './checks'
import { listing } from './contracts/listing'
import { saving } from './contracts/saving'
import { example } from './example'
import { check, uncovered, type Check } from './library/contract'
import { state } from './library/value'
import { CssList } from './parts/CssList'
import { savedValue } from './parts/saved-value'

// jsdom にはレイアウトがない。どの要素も、上端はスクロールした分だけ上、下端は 400 とし、高さは見積もりのまま使う
beforeEach(() => {
  const observer = class {
    observe = () => {}
    disconnect = () => {}
  }
  vi.stubGlobal('ResizeObserver', observer)
  const scrolled = () => document.querySelector('[data-testid="box"]')?.scrollTop ?? 0
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, -scrolled(), 0, scrolled() + 400))
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// 契約テスト。checks に足したパーツの全部に、同じテストを当てる
for (const { name, tests } of checks) describe(name, () => tests.forEach(([rule, run]) => test(rule, run)))

test('組み立てにつないだパーツは、全部その場所の契約テストを受けている', () => {
  expect(uncovered(assemble(example, localStorage).placed, places, checks)).toEqual([])
})

test('契約テストを受けていないパーツや、契約を決めていない場所は、名前が出る', () => {
  const { placed } = assemble(example, localStorage)
  const swap = (place: string, part: object) => placed.map((p) => (p.place === place ? { place, part } : p))
  // 一覧の契約は受けていても、保存の契約は受けていない
  expect(uncovered(swap('タスクの保存', CssList), places, checks)).toEqual([
    '「タスクの保存」の CssList は、契約「一覧の保存」のテストを受けていない',
  ])
  expect(uncovered([...placed, { place: '検索', part: CssList }], places, checks)).toEqual(['「検索」の契約を決めていない'])
  expect(uncovered(placed, { ...places, 検索: null }, checks)).toEqual(['「検索」という場所はない'])
})

const broken = async ({ tests }: Check) => {
  const names: string[] = []
  for (const [rule, run] of tests) {
    try {
      await run()
    } catch {
      names.push(rule)
    }
  }
  return names
}

test('001 の saved-value と、フォーカスのある項目を消す一覧は、契約テストで落ちる', async () => {
  const savedValue001 = <T,>({ key, first, storage }: { key: string; first: T; storage: Storage }) => {
    const text = storage.getItem(key)
    const { value, set } = state<T>(text === null ? first : JSON.parse(text))
    value.subscribe((now) => storage.setItem(key, JSON.stringify(now)))
    return { value, set, unsaved: state(false).value }
  }
  expect(await broken(check(saving, savedValue001, (part) => (env) => part({ ...env, storage: env.storage as Storage })))).toEqual([
    '保存できなくても、set は例外を出さず、画面の state は変わり、unsaved で知らせる',
  ])
  const Ten = ({ ids, children }: Parameters<typeof CssList>[0]) => <>{ids.slice(0, 10).map((_, i) => children(i))}</>
  vi.spyOn(console, 'error').mockImplementation(() => {}) // key を付けていない
  const failed = await broken(check(listing, Ten, (List) => (props) => <List estimate={64} {...props} />))
  expect(failed).toContain('見えている項目を ids の順に並べ、最後の項目までスクロールで届く')
  expect(failed).toContain('前の項目が減っても、残った項目を作り直さない')
})

const importsOf = (files: Record<string, string>) =>
  Object.entries(files).flatMap(([file, text]) => [...text.matchAll(/(?:from|import)\s*\(?'([^']+)'/g)].map((m) => `${file} ${m[1]}`))

test('パーツは共通ライブラリと React のほかを、契約はパーツを、import していない', () => {
  const parts = import.meta.glob<string>('./parts/*', { query: '?raw', import: 'default', eager: true })
  expect(Object.keys(parts)).toHaveLength(13)
  expect(importsOf(parts).filter((x) => !/ (react|\.\.\/library\/value)$/.test(x))).toEqual([])
  const contracts = import.meta.glob<string>('./contracts/*', { query: '?raw', import: 'default', eager: true })
  expect(Object.keys(contracts)).toHaveLength(3)
  expect(importsOf(contracts).filter((x) => !/ (react|vitest|@testing-library\/react|\.\.\/library\/(value|contract))$/.test(x))).toEqual([])
})

const branch = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('button', { name })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const columnOf = (title: string) => screen.getByRole('article', { name: title }).closest('section')?.getAttribute('aria-label')

test('上位のカードを動かすと、下の作業が動き、サマリーの件数も変わる', () => {
  const { Screen } = assemble(example, localStorage)
  render(<Screen />)
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 2 / 7')
  press('古いデータの移行を終わったへ')
  expect(branch(/^受注システムの入れ替え/).textContent).toBe('受注システムの入れ替え 4 / 7')
  expect(columnOf('古いデータの移行')).toBe('終わった')
})

test('選んだ枝にボードが絞られ、内側で動かした結果と一緒に、作り直しても残る', () => {
  const first = assemble(example, localStorage)
  render(<first.Screen />)
  fireEvent.click(branch(/^受注の受付/))
  press('与信の照合を進行中へ')
  cleanup()
  const second = assemble(example, localStorage)
  render(<second.Screen />)
  expect(branch(/^受注の受付/).getAttribute('aria-pressed')).toBe('true')
  expect(columnOf('与信の照合')).toBe('進行中')
  expect(screen.queryByRole('article', { name: '古いデータの移行' })).toBeNull()
})

test('役割と形が違うパーツに契約を当てると、型エラーになる', () => {
  const { unsaved: _, ...rest } = savedValue({ key: 'k', first: [], storage: localStorage })
  // @ts-expect-error unsaved を返していない
  void check(saving, savedValue, () => () => rest)
  // @ts-expect-error estimate を渡していない
  void check(listing, CssList, (part) => part)
})
```

## ほかの方式との違い

| | [001 引数と戻り値](../001-typed-ports/README.md) | [010 トランザクション](../010-transactions/README.md) | [017 検証とマイグレーション](../017-validated-loading/README.md) | 026 この案 |
| --- | --- | --- | --- | --- |
| 確かめるもの | 引数と戻り値の型 | 更新した後の state | 保存データの形 | パーツの動作 |
| いつ | コンパイル時 | 実行時、更新のたび | 実行時、開くとき | つなぐ前のテスト |
| 見つけたとき | 型エラー | 更新を取り消す | 変換するか、分けて残す | テストが失敗する |
| 実行時の負担 | なし | 1回の更新で全件を検証 | 開くとき | `placed` の記録だけ |

Vitest の `describe.each` でも、同じテストを複数のパーツに当てられます。`contract.ts` が足しているのは、**組み立てにつないだパーツのうち、テストを受けていないものを見つけること**と、契約を Vitest の外でも動かせることの2つです。

別々のチームが作るサービスの間では、Pact のような consumer-driven contract のツールがあります。この案は、1つのビルドの中のパーツが相手なので、通信の記録を使わず、パーツを直接動かします。

**使うとよい場合**：同じ役割のパーツを2つ以上持つか、これから差し替える予定があるとき。差し替えないパーツは、そのパーツだけのテストで足ります。

## 弱い点とオーナーの指摘

弱い点：

- **書いていない約束は、破られても分からない。** 13件のうち4件は見つからなかった。新しい不具合を見つけたら、契約に足していく必要がある。
- **レイアウトの不具合は見つからない。** 契約テストは jsdom でも動く範囲で書いた。Chromium で動かしても、スクロールの位置のずれを見る約束はない。
- **速さと再レンダリングの回数は、約束にしていない。** `saved-chunks` を `saved-value` に替えると保存が遅くなるが、テストは通る。
- **契約テストで渡す値と、組み立てで渡す値が違うことがある。** `VirtualList` のテストは `estimate: 64` で、行の一覧の 22 では確かめていない。選んだ枝の保存も、文字列ではなく配列でテストしている。
- **差し替えた後に、元へ戻せるかは確かめていない。** 「前の版のデータを開ける」は、JSON の配列だけ。チャンクに分けたデータを `saved-value` は開けない。
- **`null` と書いた場所は、守られていない。** 7か所は契約がなく、差し替えても何も言われない。
- **選んだ枝を保存できなくても、画面に出ない。** `WithNotice` につないだのは、タスクの `unsaved` だけ。
- **契約の3ファイルは310行で、当てるパーツ6個の330行とほぼ同じ長さ。** 差し替えの候補が1つしかない役割では、割に合わない。
- **Safari と Firefox では動かしていない。**

オーナーの指摘：まだありません。
