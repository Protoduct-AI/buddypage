// @app/ykv: キー → 値を、Yjs の配列で持つ形（SPEC v07 6.2 の1、v06 3a 章 R15）。ボードの要素とシートのセルが使う。
//
// 出典: 考え方は Yjs の作者の `y-utility` の `YKeyValue`（https://github.com/yjs/y-utility 、0.1.4、MIT、
// Copyright (c) 2022 Kevin Jahns）。データの形（配列の項目が `{ key, val }`）は同じ。コードは写していない。`YKeyValue` は
// 何人かが交互に書くと、書くたびに消えた項目を全部たどり、回数の2乗で遅くなる（試作 TS-0 の報告 16章）ので、試作の
// 「片づけをしない版」（`proto/ts0/src/kv2.ts`）を元に、自分で書いた。NOTICE の 2章。
//
// **決まり**（v07 6.2 の1。部屋と全部の読み手で同じ）:
//   - 書く: そのキーの、自分が知っている生きた項目を全部 ID で消し、配列の終わりに1つ足す（1つの取引で）。
//   - 読む: 同じキーの生きた項目が2つ以上あれば、**並びで後ろの、生きている方が勝つ**。読む側は片づけ（消す書き込み）を
//     しない。重なりを消すのは、次にそのキーを書く人と、部屋（`cleanupUpdate`）だけ。
//   - 数える: 上限は**生きた項目の数**（重なりも数える。`liveCount`）。
// 同時に同じキーへ書くと、2つ生きる（正しい動き）。どちらが勝つかは、並び（Yjs の決め方）で全員同じ。
//
// **Yjs の内側の口に頼る**（`Item`・`ContentAny`・`getItem`・`getItemCleanStart／End`・`findIndexSS`・`createID`・
// `getState`）。だから **Yjs は 13.6.33 に固定**（`YJS_PINNED_VERSION`。違えばテストが落ちる）。版を上げるときは、
// このパッケージのテスト（遅い読み手との一致、同時の場面）と、ボードの計測を通し直す。
//
// 変更は、取引の前後の状態（`beforeState`／`afterState`）と、取引の消す印から拾う（`YEvent.changes` は、消えた項目を
// 含む配列の全体をたどるので使わない）。`afterTransaction` は、Yjs が片づけ（GC）とまとめをする前に呼ばれる。

import * as encoding from 'lib0/encoding'
import type * as Y from 'yjs'
import { ContentAny, createID, findIndexSS, getItem, getItemCleanEnd, getItemCleanStart, getState, Item } from 'yjs'

/** 配列の1項目の形。 */
export interface Entry<V = unknown> {
  key: string
  val: V
}

/** 頼っている Yjs の版。`yjs` の package.json の版がこれでないと、テストが落ちる（ykv.test.ts）。 */
export const YJS_PINNED_VERSION = '13.6.33'

// 内側の口が無ければ、読み込みで落とす（版を上げて名前が消えたとき、静かに壊れないように）。
for (const [name, v] of Object.entries({
  ContentAny,
  createID,
  findIndexSS,
  getItem,
  getItemCleanEnd,
  getItemCleanStart,
  getState,
  Item,
})) {
  if (typeof v !== 'function')
    throw new Error(`@app/ykv: yjs does not export ${name}; yjs must be ${YJS_PINNED_VERSION}`)
}

/**
 * 項目の形か（読む側の決まり。速い読み手と遅い読み手で同じ）: ふつうのオブジェクトで、`key` が文字、`val` を持つ。
 * 形に合わない項目は、どちらの読み手も読み飛ばす（読む側を落とさない）。厳しい形の検査は部屋（ボードの検査）。
 */
export function isEntry(v: unknown): v is Entry {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  if (proto !== Object.prototype && proto !== null) return false
  return typeof (v as { key?: unknown }).key === 'string' && Object.hasOwn(v, 'val')
}

/**
 * **遅い読み手**（Yjs の公開の口 `toArray` だけ）。並びを後ろから読み、キーごとに最初に会った項目を取る。
 * `YKV` の読みと、どの場面でも同じ結果になること（テストで見る。内側の口が変わったら、ここで落ちる）。
 */
export function slowRead<V = unknown>(arr: Y.Array<unknown>): Map<string, V> {
  const out = new Map<string, V>()
  const all = arr.toArray()
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i]
    if (isEntry(e) && !out.has(e.key)) out.set(e.key, e.val as V)
  }
  return out
}

/** 1回の取引で、勝つ値が変わったキー → 今の値（生きた項目が無くなったら undefined）。 */
export type KVChanges<V> = Map<string, V | undefined>
export type KVListener<V> = (changes: KVChanges<V>, tr: Y.Transaction) => void

/** 見張るキーの、1回の取引で足された値（`watchAdded`。勝ち負け・消えたかを問わない）。 */
export interface AddedEntry<V> {
  key: string
  val: V
  /** 項目の ID（`AddedWatch.isAfter` で、ほかの取引の値と並びを比べる）。 */
  id: Y.ID
  /** 知らせる時点で、もう消えているか（同じ取引で、部屋の片づけや後の書き込みに消された）。 */
  deleted: boolean
}
/** 足された値を、配列の並びの順で（同じキーが2つ以上なら、並びで前のものから）。 */
export type AddedListener<V> = (added: AddedEntry<V>[], tr: Y.Transaction) => void
export interface AddedWatch {
  /** 見張りをやめる。 */
  stop(): void
  /**
   * この配列の並びで、項目 `a` が項目 `b` より後ろか（消えた項目も比べられる）。`b` から右へたどるので、手間は `b` より
   * 後ろの項目の数まで。どちらかが見つからなければ false。
   */
  isAfter(a: Y.ID, b: Y.ID): boolean
}

type IdStr = string
const idStr = (client: number, clock: number): IdStr => `${client}:${clock}`
function parseId(id: IdStr): Y.ID {
  const i = id.indexOf(':')
  return createID(Number(id.slice(0, i)), Number(id.slice(i + 1)))
}

interface ArrayInternals {
  _start: Item | null
  _searchMarker: unknown[] | null
}
const internals = (arr: Y.Array<unknown>) => arr as unknown as ArrayInternals

/** 配列に入っている、数える項目か（`toArray` が読む項目と同じ決め方）。 */
function isListItem(s: unknown, arr: Y.Array<unknown>): s is Item {
  return s instanceof Item && (s.parent as unknown) === arr && s.parentSub === null && s.countable
}

const cache = new WeakMap<Y.Array<unknown>, YKV<unknown>>()

/**
 * キー → 値（Yjs の配列の上）。1つの配列に1つ（`YKV.of` で作る・使い回す）。文書の取引を見張り、索引（キー → 生きた
 * 項目の ID）を少しずつ直す。配列は文書に入っていること。
 */
export class YKV<V = unknown> {
  readonly arr: Y.Array<unknown>
  readonly doc: Y.Doc
  /** キー → 生きた項目の ID。 */
  readonly #live = new Map<string, Set<IdStr>>()
  readonly #keyOf = new Map<IdStr, string>()
  readonly #valOf = new Map<IdStr, V>()
  /** キー → 勝つ項目の ID（並びで後ろの生きた項目）。 */
  readonly #winner = new Map<string, IdStr>()
  /** 生きた項目が2つ以上あるキー。 */
  readonly #dups = new Set<string>()
  /** 利用者（クライアント番号）ごとの生きた項目の数（消す印を、生きた項目の無い利用者の分は見ない）。 */
  readonly #liveByClient = new Map<number, number>()
  /** 終わりの項目を探す手がかり（最後に見た項目）。 */
  #hint: Y.ID | null = null
  /** この取引で、自分の書き込みが変える前の勝つ項目（取引の終わりに、変わったかを比べる）。 */
  #txBefore = new Map<string, IdStr | undefined>()
  readonly #listeners = new Set<KVListener<V>>()
  /** `watchAdded` の見張り（見張るキーを返す関数 → 知らせる先）。無ければ、取引ごとの手間は今までと同じ。 */
  readonly #watchers = new Map<symbol, { keys: (tr: Y.Transaction) => ReadonlySet<string>; fn: AddedListener<V> }>()
  readonly #onTransaction = (tr: Y.Transaction) => this.#afterTransaction(tr)
  #destroyed = false

  /** 配列の `YKV`（無ければ作る。同じ配列には同じもの）。 */
  static of<V = unknown>(arr: Y.Array<unknown>): YKV<V> {
    let kv = cache.get(arr)
    if (!kv || kv.#destroyed) {
      kv = new YKV<unknown>(arr)
      cache.set(arr, kv)
    }
    return kv as YKV<V>
  }

  /** 根の配列の `YKV`。 */
  static root<V = unknown>(doc: Y.Doc, name: string): YKV<V> {
    return YKV.of<V>(doc.getArray<unknown>(name))
  }

  private constructor(arr: Y.Array<unknown>) {
    if (!arr.doc) throw new Error('@app/ykv: the array must be in a document')
    this.arr = arr
    this.doc = arr.doc
    let last: Item | null = null
    for (let it = internals(arr)._start; it; it = it.right as Item | null) {
      last = it
      if (it.deleted || !isListItem(it, arr)) continue
      this.#index(it, it.id.clock)
    }
    // 並びの順に入れたので、最後に入れた項目が勝つ（#index が勝つ項目を上書きする）。
    for (const [key, ids] of this.#live) if (ids.size > 1) this.#dups.add(key)
    this.#hint = last?.id ?? null
    this.doc.on('afterTransaction', this.#onTransaction)
  }

  /** 見張りをやめる（同じ配列で `YKV.of` を呼ぶと作り直す）。 */
  destroy(): void {
    this.doc.off('afterTransaction', this.#onTransaction)
    this.#destroyed = true
    this.#listeners.clear()
    this.#watchers.clear()
  }

  // ------------------------------------------------------------------ 読む

  get(key: string): V | undefined {
    const id = this.#winner.get(key)
    return id === undefined ? undefined : this.#valOf.get(id)
  }

  has(key: string): boolean {
    return this.#winner.has(key)
  }

  /** 生きた項目のあるキーの数。 */
  get size(): number {
    return this.#winner.size
  }

  /** キーと勝つ値（順は決めない）。 */
  *entries(): IterableIterator<[string, V]> {
    for (const [key, id] of this.#winner) yield [key, this.#valOf.get(id) as V]
  }

  keys(): IterableIterator<string> {
    return this.#winner.keys()
  }

  /** 生きた項目の数（重なりも数える。上限はこれで数える）。 */
  liveCount(): number {
    return this.#keyOf.size
  }

  /** 生きた項目の全部の値（重なりも1つずつ。順は決めない）。上限を値ごとに数えるとき用。 */
  *liveValues(): IterableIterator<V> {
    yield* this.#valOf.values()
  }

  /** 生きた項目が2つ以上あるキー。 */
  duplicateKeys(): string[] {
    return [...this.#dups]
  }

  /** キーの生きた項目の ID（部屋の検査が、消す印がどのキーの生きた項目を消すかを見る）。 */
  liveIds(key: string): Y.ID[] {
    return [...(this.#live.get(key) ?? [])].map(parseId)
  }

  /** 生きた項目の番号から、そのキー（生きていなければ undefined）。 */
  keyOfLive(client: number, clock: number): string | undefined {
    return this.#keyOf.get(idStr(client, clock))
  }

  /** キーの勝つ項目の ID。 */
  winnerId(key: string): Y.ID | undefined {
    const id = this.#winner.get(key)
    return id === undefined ? undefined : parseId(id)
  }

  // ------------------------------------------------------------------ 書く

  set(key: string, val: V, origin?: unknown): void {
    this.setMany([[key, val]], origin)
  }

  /**
   * いくつかのキーを1つの取引で書く。同じキーが2つあれば、後ろの値だけを書く（1つの更新で同じキーを2つ足さない。部屋は
   * それを断る）。値は、そのまま入れる（呼ぶ側で写すこと）。外の取引の中で呼んでもよい（同じ取引で同じキーを2回書いても、
   * 前に足した項目を消すので、生きた項目は1つ）。
   */
  setMany(entries: Iterable<readonly [string, V]>, origin?: unknown): void {
    const map = new Map<string, V>()
    for (const [k, v] of entries) map.set(k, v)
    if (map.size === 0) return
    this.doc.transact((tr) => {
      for (const key of map.keys()) this.#deleteLive(tr, key)
      this.#append(
        tr,
        [...map].map(([key, val]) => ({ key, val })),
      )
    }, origin)
  }

  /** キーの生きた項目を全部消す（足さない）。ボードはキーを消さない（消した印の値を書く）。シートのセルを空にするとき用。 */
  deleteMany(keys: Iterable<string>, origin?: unknown): void {
    const list = [...new Set(keys)].filter((k) => this.#live.has(k))
    if (list.length === 0) return
    this.doc.transact((tr) => {
      for (const key of list) this.#deleteLive(tr, key)
    }, origin)
  }

  // ------------------------------------------------------------------ 片づけ（部屋だけが使う）

  /**
   * 重なりの古い方（勝たない生きた項目）を消す更新（消す印だけ。新しい項目を作らないので、クライアント番号は要らない）。
   * `keys` を渡せばそのキーだけ。消すものが無ければ null。**この文書には当てない**（呼ぶ側が当てる）。
   */
  cleanupUpdate(keys?: Iterable<string>): Uint8Array | null {
    const byClient = new Map<number, number[]>()
    for (const key of keys ?? this.#dups) {
      const ids = this.#live.get(key)
      const winner = this.#winner.get(key)
      if (!ids || ids.size < 2) continue
      for (const id of ids) {
        if (id === winner) continue
        const { client, clock } = parseId(id)
        const list = byClient.get(client)
        if (list) list.push(clock)
        else byClient.set(client, [clock])
      }
    }
    if (byClient.size === 0) return null
    return deleteSetUpdate(byClient)
  }

  // ------------------------------------------------------------------ 変更の知らせ

  /** 取引ごとに、勝つ値が変わったキーを知らせる（Yjs の取引の終わり、片づけの前）。 */
  observe(fn: KVListener<V>): void {
    this.#listeners.add(fn)
  }

  unobserve(fn: KVListener<V>): void {
    this.#listeners.delete(fn)
  }

  /**
   * **読む口（T3a-5b。SPEC v06 R18 のレビューの足し）**: 取引ごとに、その取引で足された項目のうち、`keys(tr)` が返すキーの
   * 値を、**勝ち負け・消えたかを問わず**、配列の並びの順で知らせる（部屋は、負けた書き込みを消す片づけを同じ1通で配るので、
   * 届いた時にはもう消えている値も読む）。`afterTransaction` の中（Yjs の片づけ GC の前）で読むので、消えた項目の中身も読める。
   * 知らせるのは、索引を直した後、`observe` の知らせの前。見張るキーが無い取引では何もしない。
   * 見張るキーを探す手間は、その取引で足された項目の数まで（消えた項目の全部はたどらない）。ただし、同じキーが1つの取引で
   * 2つ以上足されたときだけ、並びを決めるために、その項目から配列の右の端までたどる（`isAfter` と同じ。足された項目は
   * ふつう配列の終わりの近くにあるので短い。最悪は、そのキーの数 × 配列の長さ）。
   * 索引・持ち方・ほかの口の動きは変えない（見張りが無ければ、取引ごとの手間も今までと同じ）。
   */
  watchAdded(keys: (tr: Y.Transaction) => ReadonlySet<string>, fn: AddedListener<V>): AddedWatch {
    const token = Symbol('watch')
    this.#watchers.set(token, { keys, fn })
    return {
      stop: () => {
        this.#watchers.delete(token)
      },
      isAfter: (a, b) => this.#isAfter(a, b),
    }
  }

  // ------------------------------------------------------------------ 中

  /** 項目の `from` 以降の値を索引に入れる（並びの順に呼べば、後ろが勝つ）。 */
  #index(it: Item, from: number): string[] {
    const keys: string[] = []
    const vals = it.content.getContent()
    for (let i = Math.max(0, from - it.id.clock); i < vals.length; i++) {
      const e = vals[i]
      if (!isEntry(e)) continue
      const id = idStr(it.id.client, it.id.clock + i)
      if (this.#keyOf.has(id)) continue
      this.#keyOf.set(id, e.key)
      this.#liveByClient.set(it.id.client, (this.#liveByClient.get(it.id.client) ?? 0) + 1)
      this.#valOf.set(id, e.val as V)
      let s = this.#live.get(e.key)
      if (!s) {
        s = new Set()
        this.#live.set(e.key, s)
      }
      s.add(id)
      this.#winner.set(e.key, id)
      keys.push(e.key)
    }
    return keys
  }

  #unindex(id: IdStr): string | undefined {
    const key = this.#keyOf.get(id)
    if (key === undefined) return undefined
    this.#keyOf.delete(id)
    this.#valOf.delete(id)
    const client = Number(id.slice(0, id.indexOf(':')))
    const left = (this.#liveByClient.get(client) ?? 1) - 1
    if (left > 0) this.#liveByClient.set(client, left)
    else this.#liveByClient.delete(client)
    const s = this.#live.get(key)
    s?.delete(id)
    if (s && s.size === 0) this.#live.delete(key)
    return key
  }

  #noteBefore(key: string): void {
    if (!this.#txBefore.has(key)) this.#txBefore.set(key, this.#winner.get(key))
  }

  /** 配列の終わりの項目（消えた項目も含めて、いちばん右）。 */
  #lastItem(): Item | null {
    let it: Item | null = null
    if (this.#hint) {
      try {
        const s = getItem(this.doc.store, this.#hint)
        if (s instanceof Item && (s.parent as unknown) === this.arr) it = s
      } catch {
        it = null
      }
    }
    if (!it) it = internals(this.arr)._start
    if (!it) return null
    while (it.right) it = it.right as Item
    this.#hint = it.id
    return it
  }

  #deleteLive(tr: Y.Transaction, key: string): void {
    const ids = this.#live.get(key)
    if (!ids || ids.size === 0) return
    this.#noteBefore(key)
    for (const id of [...ids]) {
      const cid = parseId(id)
      const item = getItemCleanStart(tr, cid)
      getItemCleanEnd(tr, this.doc.store, cid)
      if (!item.deleted) item.delete(tr)
      this.#unindex(id)
    }
    this.#winner.delete(key)
    this.#dups.delete(key)
    this.#dropSearchMarkers()
  }

  #append(tr: Y.Transaction, entries: Entry<V>[]): void {
    const left = this.#lastItem()
    const client = this.doc.clientID
    const item = new Item(
      createID(client, getState(this.doc.store, client)),
      left,
      left?.lastId ?? null,
      null,
      null,
      this.arr as unknown as Y.AbstractType<unknown>,
      null,
      new ContentAny(entries),
    )
    item.integrate(tr, 0)
    for (const e of entries) this.#noteBefore(e.key)
    this.#index(item, item.id.clock)
    for (const e of entries) if ((this.#live.get(e.key)?.size ?? 0) > 1) this.#dups.add(e.key)
    this.#hint = item.id
    this.#dropSearchMarkers()
  }

  /** 番号で位置を覚える Yjs の印を捨てる（項目を直接足し・消したので、印がずれる）。 */
  #dropSearchMarkers(): void {
    const m = internals(this.arr)._searchMarker
    if (m) m.length = 0
  }

  /** 生きた項目の中で、並びでいちばん後ろのもの。`start` から右へたどる（`start` は後ろにありそうなもの）。 */
  #rightmost(ids: Set<IdStr>, start: IdStr): IdStr {
    const members = [...ids].map(parseId)
    let best = start
    let it: Item | null = null
    try {
      const s = getItem(this.doc.store, parseId(start))
      it = s instanceof Item ? s : null
    } catch {
      it = null
    }
    for (; it; it = it.right as Item | null) {
      if (it.deleted) continue
      const end = it.id.clock + it.length
      let inItem = -1
      for (const m of members) {
        if (m.client === it.id.client && m.clock >= it.id.clock && m.clock < end && m.clock > inItem) inItem = m.clock
      }
      if (inItem >= 0) best = idStr(it.id.client, inItem)
    }
    return best
  }

  /** いくつかのキーの勝つ項目（配列を先頭から1回たどり、キーごとに最後に会った生きた項目）。 */
  #rightmostAll(keys: Set<string>): Map<string, IdStr> {
    const out = new Map<string, IdStr>()
    for (let it = internals(this.arr)._start; it; it = it.right as Item | null) {
      if (it.deleted || !isListItem(it, this.arr)) continue
      for (let i = 0; i < it.length; i++) {
        const id = idStr(it.id.client, it.id.clock + i)
        const key = this.#keyOf.get(id)
        if (key !== undefined && keys.has(key)) out.set(key, id)
      }
    }
    return out
  }

  /** `watchAdded` の見張りごとに、この取引で足された、見張るキーの項目（消えたものも）。見張りが無ければ null。 */
  #collectAdded(tr: Y.Transaction): { fn: AddedListener<V>; added: AddedEntry<V>[] }[] | null {
    if (this.#watchers.size === 0) return null
    const wanted: { fn: AddedListener<V>; keys: ReadonlySet<string> }[] = []
    for (const { keys, fn } of this.#watchers.values()) {
      const k = keys(tr)
      if (k.size > 0) wanted.push({ fn, keys: k })
    }
    if (wanted.length === 0) return null
    const found: AddedEntry<V>[] = []
    for (const [client, after] of tr.afterState) {
      const before = tr.beforeState.get(client) ?? 0
      if (after <= before) continue
      const structs = this.doc.store.clients.get(client)
      if (!structs) continue
      for (let i = findIndexSS(structs, before); i < structs.length; i++) {
        const s = structs[i]!
        if (s.id.clock >= after) break
        if (!isListItem(s, this.arr)) continue
        const vals = s.content.getContent()
        const lo = Math.max(0, before - s.id.clock)
        const hi = Math.min(vals.length, after - s.id.clock)
        for (let j = lo; j < hi; j++) {
          const e = vals[j]
          if (!isEntry(e) || !wanted.some((w) => w.keys.has(e.key))) continue
          found.push({ key: e.key, val: e.val as V, id: createID(client, s.id.clock + j), deleted: s.deleted })
        }
      }
    }
    if (found.length === 0) return null
    // 並びの順に（同じキーが2つ以上のときだけ、右へたどって比べる）。
    const byKey = new Map<string, AddedEntry<V>[]>()
    for (const e of found) {
      const list = byKey.get(e.key)
      if (list) list.push(e)
      else byKey.set(e.key, [e])
    }
    // 同じ配列の項目どうしなので、どちらかが必ず後ろ（見つからない 0 は、配列の外の項目だけ。ここには来ない）。
    for (const list of byKey.values())
      if (list.length > 1) list.sort((x, y) => (this.#isAfter(x.id, y.id) ? 1 : this.#isAfter(y.id, x.id) ? -1 : 0))
    const ordered = [...byKey.values()].flat()
    const out: { fn: AddedListener<V>; added: AddedEntry<V>[] }[] = []
    for (const w of wanted) {
      const added = ordered.filter((e) => w.keys.has(e.key))
      if (added.length > 0) out.push({ fn: w.fn, added })
    }
    return out.length > 0 ? out : null
  }

  /** 並びで `a` が `b` より後ろか（`b` から右へ、消えた項目も含めてたどる）。 */
  #isAfter(a: Y.ID, b: Y.ID): boolean {
    let it: Item | null = null
    try {
      const s = getItem(this.doc.store, b)
      it = s instanceof Item && (s.parent as unknown) === this.arr ? s : null
    } catch {
      it = null
    }
    if (!it) return false
    const inItem = (x: Item) => a.client === x.id.client && a.clock >= x.id.clock && a.clock < x.id.clock + x.length
    if (inItem(it)) return a.clock > b.clock
    for (it = it.right as Item | null; it; it = it.right as Item | null) if (inItem(it)) return true
    return false
  }

  #afterTransaction(tr: Y.Transaction): void {
    // 見張り（`watchAdded`）の分を先に読む（索引を直す前でも後でも、Yjs の項目は同じ）。知らせるのは索引を直した後。
    const watched = this.#collectAdded(tr)
    const fire = () => {
      if (watched) for (const { fn, added } of watched) fn(added, tr)
    }
    const touched = this.#txBefore
    this.#txBefore = new Map()
    const note = (key: string) => {
      if (!touched.has(key)) touched.set(key, this.#winner.get(key))
    }
    /** この取引で足された、生きた項目（キー → いちばん新しく見た ID。勝つ項目を探す起点）。 */
    const added = new Map<string, IdStr>()

    // 足された項目（番号が [前の状態, 後の状態) の項目）。
    for (const [client, after] of tr.afterState) {
      const before = tr.beforeState.get(client) ?? 0
      if (after <= before) continue
      const structs = this.doc.store.clients.get(client)
      if (!structs) continue
      for (let i = findIndexSS(structs, before); i < structs.length; i++) {
        const s = structs[i]!
        if (s.id.clock >= after) break
        if (s.deleted || !isListItem(s, this.arr)) continue
        this.#hint = s.id
        const vals = s.content.getContent()
        for (let j = Math.max(0, before - s.id.clock); j < vals.length; j++) {
          const e = vals[j]
          if (!isEntry(e)) continue
          note(e.key)
          added.set(e.key, idStr(s.id.client, s.id.clock + j))
        }
        // 先に勝つ項目を記録してから索引に入れる（#index は勝つ項目を上書きする。下で決め直す）。
        this.#index(s, before)
      }
    }

    // 消された項目。範囲を番号1つずつではなく、項目ごとにたどる（消した印の項目は長さを自由に名乗れ、Yjs は当てるときに
    // その長さを消す印に足す。利用者を替えた消した印をたくさん並べた悪い更新で、番号をたどらせないため。T3a-2b レビュー1回目）。
    // 生きた項目の無い利用者の範囲は見ない。見るのは、配列の数える項目（消えたばかりで、まだ片づけられていない）だけ。
    // 消した印（ContentDeleted）は数えない項目なので、名乗った長さをたどらない。
    for (const [client, ranges] of tr.deleteSet.clients) {
      if (!this.#liveByClient.has(client)) continue
      const structs = this.doc.store.clients.get(client)
      if (!structs) continue
      for (const { clock, len } of ranges) {
        if (!this.#liveByClient.has(client)) break
        const end = clock + len
        for (let i = findIndexSS(structs, clock); i < structs.length; i++) {
          const st = structs[i]!
          if (st.id.clock >= end) break
          // 索引に入れたのと同じ決め方（数える項目なら何でも。#index と対）。消した印（数えない）は飛ばす。
          if (!isListItem(st, this.arr)) continue
          const lo = Math.max(clock, st.id.clock)
          const hi = Math.min(end, st.id.clock + st.length)
          for (let c = lo; c < hi; c++) {
            const id = idStr(client, c)
            const key = this.#keyOf.get(id)
            if (key === undefined) continue
            note(key)
            this.#unindex(id)
          }
        }
      }
    }

    if (touched.size === 0) {
      fire()
      return
    }
    // 生きた項目が2つ以上のキーは、並びをたどって勝つ方を決める。2つ以上のキーなら、配列を1回だけたどる（悪い更新が、
    // 重なりをキーの数だけ左の方に作っても、キーの数 × 配列の長さの手間にならないように）。
    const many = [...touched.keys()].filter((k) => (this.#live.get(k)?.size ?? 0) > 1)
    const scanned = many.length > 1 ? this.#rightmostAll(new Set(many)) : null
    const changes: KVChanges<V> = new Map()
    for (const [key, before] of touched) {
      const ids = this.#live.get(key)
      let now: IdStr | undefined
      if (!ids || ids.size === 0) now = undefined
      else if (ids.size === 1) now = ids.values().next().value as IdStr
      else if (scanned) now = scanned.get(key)
      else {
        const cur = this.#winner.get(key)
        const start = added.get(key) ?? (cur !== undefined && ids.has(cur) ? cur : (ids.values().next().value as IdStr))
        now = this.#rightmost(ids, start)
      }
      if (now === undefined) this.#winner.delete(key)
      else this.#winner.set(key, now)
      if ((ids?.size ?? 0) > 1) this.#dups.add(key)
      else this.#dups.delete(key)
      if (now !== before) changes.set(key, now === undefined ? undefined : this.#valOf.get(now))
    }
    fire()
    if (changes.size > 0) for (const fn of this.#listeners) fn(changes, tr)
  }
}

/** 消す印だけの Yjs の更新（update v1。項目は無し）。`byClient` はクライアント番号 → 消す番号。 */
export function deleteSetUpdate(byClient: Map<number, number[]>): Uint8Array {
  const enc = encoding.createEncoder()
  encoding.writeVarUint(enc, 0) // 項目を持つクライアントの数
  encoding.writeVarUint(enc, byClient.size)
  for (const [client, clocks] of byClient) {
    const sorted = [...new Set(clocks)].sort((a, b) => a - b)
    const ranges: [number, number][] = []
    for (const c of sorted) {
      const last = ranges[ranges.length - 1]
      if (last && last[0] + last[1] === c) last[1]++
      else ranges.push([c, 1])
    }
    encoding.writeVarUint(enc, client)
    encoding.writeVarUint(enc, ranges.length)
    for (const [clock, len] of ranges) {
      encoding.writeVarUint(enc, clock)
      encoding.writeVarUint(enc, len)
    }
  }
  return encoding.toUint8Array(enc)
}

/** 構造の数（利用者ごとの構造の並びの長さの合計。部屋の上限と同じ数え方）。 */
export function countStructs(doc: Y.Doc): number {
  let n = 0
  for (const structs of doc.store.clients.values()) n += structs.length
  return n
}
