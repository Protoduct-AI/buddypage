// ボードへの更新を、当てる前に、項目（Yjs の Item）1つずつ確かめる（T3a-2。SPEC v06 2.1・2.2・6章、3a 章 R5。
// T3a-2b で配列の形に替えた。3a 章 R15、v07 6.2 の1）。
//
// 置き場所: 値ごとの決まり（`checkElement`。許す種類、リンク、ID、見た目の項目、要素1つの大きさ）は `@app/board` に
// ある（画面のつなぎも同じものを使うため。T3a-1 の申し送り）。持ち方（配列の形）は `@app/ykv`。ここは **Yjs の構造の検査**と、
// その呼び出しを持つ。
//
// 持ち方: 根の配列 `elements`（`ELEMENTS_KEY`）の項目 `{ key: 要素の ID, val: 要素 }`。同じキーが2つ生きていたら並びで
// 後ろが勝つ（`@app/ykv`）。
//
// **何を見るか**（文書の doc/check/items.ts と同じ決め方で、項目ごとに入る場所を求める）:
//   1. 中身の種類は、ふつうの値（ContentAny）と消した印（ContentDeleted）だけ。JSON・文字・書式・埋め込み・入れ子の型・
//      バイナリー・下位の文書は、どこでも断る（**別の種類の値で送って値の検査をすり抜ける道を塞ぐ**。試作C のレビュー）。
//   2. 入る場所は、根 `elements` の**配列の並び**だけ（キーの無い項目）。ほかの根、入れ子の親、キーのある（マップの）
//      項目は断る。場所は、運んでいればそれ、無ければ左の隣（origin）、無ければ右の隣（rightOrigin）と同じ（Yjs の
//      Item.getMissing）。隣は、同じ更新の中から先に探し、無ければ部屋の文書から。隣が片づけられた物（GC）なら、Yjs が
//      その項目も片づける。
//   3. 項目は、全部（ContentAny の並びの全部）が `{ key, val }` だけを持つふつうのオブジェクトで、キーは ID の形
//      （英数字と `_` `-` の1〜64字）、`val` が `checkElement(val, key)` を通る。だから **キーと値の中の ID が違う要素は断る**（R5a）。
//   4. **1つの更新が、自分で同じキーの生きた項目を2つ以上足す**なら断る（R15。正しい画面は、書く前に自分の知っている
//      項目を消す。同時の書き込みで2つ生きるのは正しい動きなので断らない。部屋が当てた後に古い方を消す）。
//   5. 人の更新に、サーバー用のクライアント番号（`BOARD_SERVER_CLIENT`）の項目があれば断る。
//   6. **キーを消させない**（2.1「消すときは、キーを消さず、isDeleted: true の要素を書く」）。人の更新の消す印が、ある
//      キーの生きた項目を消すのに、同じ更新にそのキーの新しい項目（場所が分かり、同じ更新で消していないもの）が無ければ
//      断る。当てた後の写しでも、そのキーに生きた項目が残っているかを見る（`keysStillHeld`）。
//   7. 要素の数（生きた項目のうち、消した印でない要素。重なりも数える。`BOARD_LIMITS.elements`）。今は生きていないキーに
//      生きた値を書く更新だけ、当てた後の写し（probe）で数える（`probeCheck`）。動かす・直す・消すだけの更新は数えない。
// **結果は3通り**（文書と同じ）: 断る（上の決まりに合わない）、保留（隣が更新にも部屋にも無い。当てた後に確かめる）、通す。
// 断る理由の名前には、中身を入れない（記録と知らせ用）。

import { BOARD_LIMITS, ELEMENTS_KEY, boardKv, checkElement, isElementId } from '@app/board'
import type { YKV } from '@app/ykv'
import * as Y from 'yjs'
import { type ClockRange, type HeldRange, heldItems, landed, valuesInRange } from '../room/held-rollback'

/** だれの更新か（room/validate.ts の UpdateSource と同じ）。 */
export type BoardSource = 'person' | 'room'

/**
 * サーバーが作るボードの更新（エージェントの書き込み T3a-3 など）に使うクライアント番号。人の更新がこの番号の項目を
 * 持てば断る（人の画面の番号は 32 ビットのでたらめな値。1 に当たるのは 2^32 分の 1）。
 */
export const BOARD_SERVER_CLIENT = 1

// Yjs の中身の種類の番号（`content.getRef()`）。
const REF = { deleted: 1, json: 2, binary: 3, string: 4, embed: 5, format: 6, type: 7, any: 8, doc: 9 } as const

type Place = { root: string; key: string | null } | 'gc' | 'unknown' | 'nested'

export interface BoardScan {
  /** 断る決まりの名前（最初に当たったもの）。無ければ null。 */
  reject: string | null
  /** 確かめられない項目の番号の範囲（利用者ごと。両端を含む）。 */
  unresolved: Map<number, { from: number; to: number }>
  /** 今は生きていないキーに、生きた値を書くか（要素の数を、当てた後に数える）。 */
  addsLive: boolean
  /** 人の更新の消す印が生きた項目を消し、同じ更新に同じキーの新しい項目があるキー。当てた後の写しで、まだ生きているかを見る。 */
  keysToKeep: string[]
}

/** `checkElement` の理由を、断る決まりの名前にする。 */
export function elementRule(reason: string): string {
  return `board.${reason.replace(/_/g, '-')}`
}

/** 文書にある項目（無い・まだ届いていない番号なら null）。 */
function docStruct(doc: Y.Doc, id: Y.ID): Y.Item | Y.GC | null {
  if (id.clock >= Y.getState(doc.store, id.client)) return null
  try {
    return Y.getItem(doc.store, id) as unknown as Y.Item | Y.GC
  } catch {
    return null
  }
}

/** 部屋の文書の根の名前（型 → 名前）。 */
function rootNameOf(doc: Y.Doc, type: unknown): string | null {
  for (const [name, t] of doc.share) if (t === type) return name
  return null
}

/**
 * 文書の要素の `YKV`。根がまだ無ければ null（**根を作らない**。根があれば、Yjs の型の決まっていない根を配列に決める
 * だけで、中身は変えない）。
 */
export function existingBoardKv(doc: Y.Doc): YKV<unknown> | null {
  return doc.share.has(ELEMENTS_KEY) ? boardKv(doc) : null
}

/** 値が「生きた要素」か（消した印でない、ふつうの値）。 */
function isLiveValue(v: unknown): boolean {
  return typeof v === 'object' && v !== null && (v as { isDeleted?: unknown }).isDeleted !== true
}

/** 生きた要素の数（生きた項目のうち、消した印でない値。重なりも1つずつ数える。v07 6.2 の1「上限は生きた項目の数」）。 */
export function countLiveElements(doc: Y.Doc): number {
  const kv = existingBoardKv(doc)
  if (!kv) return 0
  let n = 0
  for (const v of kv.liveValues()) if (isLiveValue(v)) n++
  return n
}

/** 配列の1項目の形（`{ key, val }` だけ。ふつうのオブジェクト）。合わなければ断る決まりの名前。 */
function checkEntry(entry: unknown): string | null {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return 'board.bad-entry'
  const proto = Object.getPrototypeOf(entry)
  if (proto !== Object.prototype && proto !== null) return 'board.bad-entry'
  const keys = Object.keys(entry)
  if (keys.length !== 2 || !Object.hasOwn(entry, 'key') || !Object.hasOwn(entry, 'val')) return 'board.bad-entry'
  const { key, val } = entry as { key: unknown; val: unknown }
  if (!isElementId(key)) return 'board.bad-key'
  const problems = checkElement(val, key)
  if (problems.length > 0) return elementRule(problems[0]!.reason)
  return null
}

/** 1つの項目の中身を、求めた場所で確かめる（当てる前と、保留の確かめの両方で使う）。 */
export function checkPlacedBoardItem(
  content: Y.Item['content'],
  place: { root: string; key: string | null },
): string | null {
  const ref = content.getRef()
  if (ref !== REF.any && ref !== REF.deleted) return 'board.content-type'
  if (place.root !== ELEMENTS_KEY) return 'board.unknown-root'
  if (place.key !== null) return 'board.not-array-entry'
  if (ref === REF.deleted) return null
  for (const entry of (content as Y.ContentAny).arr) {
    const rule = checkEntry(entry)
    if (rule !== null) return rule
  }
  return null
}

/**
 * 消す印を、利用者ごとに、重ならない [始め, 終わり) の並びにまとめる（並べ替えて、重なりと続きをつなぐ）。悪い更新が
 * 同じ範囲を何万回も書いても、下の確かめの手間が、範囲の数 × 項目の数にならないように。
 */
function mergeDeleteSet(ds: Map<number, { clock: number; len: number }[]>): Map<number, [number, number][]> {
  const out = new Map<number, [number, number][]>()
  for (const [client, ranges] of ds) {
    const sorted = ranges
      .filter((r) => r.len > 0)
      .map((r): [number, number] => [r.clock, r.clock + r.len])
      .sort((a, b) => a[0] - b[0])
    const merged: [number, number][] = []
    for (const r of sorted) {
      const last = merged[merged.length - 1]
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
      else merged.push(r)
    }
    out.set(client, merged)
  }
  return out
}

/** まとめた消す印に、番号が入っているか（二分探索）。 */
function inRanges(merged: Map<number, [number, number][]>, client: number, clock: number): boolean {
  const list = merged.get(client)
  if (!list) return false
  let lo = 0
  let hi = list.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const r = list[mid]!
    if (clock < r[0]) hi = mid - 1
    else if (clock >= r[1]) lo = mid + 1
    else return true
  }
  return false
}

/**
 * 更新を、当てる前に確かめる（部屋の文書は読むだけ。根も作らない）。
 */
export function scanBoardUpdate(
  decoded: { structs: unknown[]; ds: { clients: Map<number, { clock: number; len: number }[]> } },
  doc: Y.Doc,
  source: BoardSource,
): BoardScan {
  const unresolved = new Map<number, { from: number; to: number }>()
  const fail = (rule: string): BoardScan => ({ reject: rule, unresolved, addsLive: false, keysToKeep: [] })
  const items: Y.Item[] = []
  for (const s of decoded.structs) {
    const struct = s as Y.Item | Y.GC
    // 5. サーバー用のクライアント番号（項目でも、片づけた物でも）。
    if (source === 'person' && struct.id?.client === BOARD_SERVER_CLIENT) return fail('board.server-client')
    if (s instanceof Y.Item) items.push(s)
  }

  const byClient = new Map<number, Y.Item[]>()
  for (const it of items) {
    const list = byClient.get(it.id.client)
    if (list) list.push(it)
    else byClient.set(it.id.client, [it])
  }
  for (const list of byClient.values()) list.sort((a, b) => a.id.clock - b.id.clock)
  /** 更新の中の項目（二分探索。項目の数の2乗の手間にしない）。 */
  const inUpdate = (id: Y.ID): Y.Item | null => {
    const list = byClient.get(id.client)
    if (!list) return null
    let lo = 0
    let hi = list.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const it = list[mid]!
      if (id.clock < it.id.clock) hi = mid - 1
      else if (id.clock >= it.id.clock + it.length) lo = mid + 1
      else return it
    }
    return null
  }
  const isGcNeighbor = (id: Y.ID | null): boolean => {
    if (id === null || inUpdate(id)) return false
    return docStruct(doc, id) instanceof Y.GC
  }

  const places = new Map<Y.Item, Place>()
  const resolving = new Set<Y.Item>()
  /**
   * 項目の入る場所。同じ更新の中の隣をたどるのは、くり返しで（呼び出しを重ねない。悪い更新が隣の鎖を何万も長くしても、
   * 呼び出しの深さで落ちないように。T3a-2b レビュー1回目の鎖の形）。たどった項目には、全部同じ場所を覚える。
   */
  const placeOf = (start: Y.Item): Place => {
    const chain: Y.Item[] = []
    let it = start
    let out: Place
    for (;;) {
      const known = places.get(it)
      if (known) {
        out = known
        break
      }
      if (resolving.has(it)) {
        out = 'unknown' // 輪（正しい更新には無い）
        break
      }
      resolving.add(it)
      chain.push(it)
      const parent = it.parent as unknown
      if (isGcNeighbor(it.origin) || isGcNeighbor(it.rightOrigin)) out = 'gc'
      else if (typeof parent === 'string') out = { root: parent, key: it.parentSub }
      else if (parent instanceof Y.ID)
        out = 'nested' // ボードには入れ子の型が無い
      else {
        const neighbor = it.origin ?? it.rightOrigin
        if (neighbor === null) out = 'gc'
        else {
          const local = inUpdate(neighbor)
          if (local) {
            it = local
            continue
          }
          const stored = docStruct(doc, neighbor)
          if (stored === null) out = 'unknown'
          else if (stored instanceof Y.GC) out = 'gc'
          else {
            const p = stored.parent as unknown
            if (!(p instanceof Y.AbstractType)) out = 'gc'
            else if (p._item !== null) out = 'nested'
            else out = { root: rootNameOf(doc, p) ?? '\u0000unknown', key: stored.parentSub }
          }
        }
      }
      break
    }
    for (const c of chain) {
      resolving.delete(c)
      places.set(c, out)
    }
    return out
  }

  const ownDs = mergeDeleteSet(decoded.ds.clients)
  const kv = existingBoardKv(doc)
  /** この更新が足す、場所の分かった生きた項目のキー。 */
  const written = new Set<string>()
  /** この更新が足す生きた項目の数（キーごと。場所の分からない項目も数える）。 */
  const adds = new Map<string, number>()
  let addsLive = false
  for (const it of items) {
    const ref = it.content.getRef()
    if (ref !== REF.any && ref !== REF.deleted) return fail('board.content-type')
    const place = placeOf(it)
    if (place === 'gc') continue
    if (place === 'nested') return fail('board.nested')
    if (place !== 'unknown') {
      const rule = checkPlacedBoardItem(it.content, place)
      if (rule !== null) return fail(rule)
    }
    if (ref !== REF.any) continue
    const entries = (it.content as Y.ContentAny).arr
    for (let i = 0; i < entries.length; i++) {
      if (inRanges(ownDs, it.id.client, it.id.clock + i)) continue
      const entry = entries[i] as { key?: unknown; val?: unknown } | null
      const key = typeof entry?.key === 'string' ? entry.key : null
      if (key === null) continue // 場所の分からない項目の形は、当たった後に確かめる
      // 4. 1つの更新で、同じキーの生きた項目を2つ足さない。
      const n = (adds.get(key) ?? 0) + 1
      if (n > 1) return fail('board.duplicate-key')
      adds.set(key, n)
      if (place === 'unknown') continue
      written.add(key)
      if (!addsLive && isLiveValue(entry?.val) && !isLiveValue(kv?.get(key))) addsLive = true
    }
    if (place === 'unknown') {
      const range = unresolved.get(it.id.client)
      const end = it.id.clock + it.length - 1
      if (range) {
        range.from = Math.min(range.from, it.id.clock)
        range.to = Math.max(range.to, end)
      } else unresolved.set(it.id.client, { from: it.id.clock, to: end })
    }
  }

  // 6. キーを消させない（人の更新だけ。部屋が作る更新は、決まりに合わない値と重なりの古い方を消すことがある）。
  const keysToKeep = new Set<string>()
  if (source === 'person' && kv) {
    // 範囲ごとに、部屋の文書の項目をたどる（まとめた範囲は重ならないので、たどる項目の数は、範囲の数＋項目の数まで）。
    for (const [client, ranges] of ownDs) {
      const structs = doc.store.clients.get(client)
      if (!structs) continue
      const known = Y.getState(doc.store, client)
      for (const [from, to] of ranges) {
        const end = Math.min(to, known)
        if (from >= end) continue
        for (let i = Y.findIndexSS(structs as never, from); i < structs.length; i++) {
          const st = structs[i]
          if (!st || st.id.clock >= end) break
          if (!(st instanceof Y.Item) || st.deleted || (st.parent as unknown) !== kv.arr) continue
          const lo = Math.max(from, st.id.clock)
          const hi = Math.min(end, st.id.clock + st.length)
          for (let c = lo; c < hi; c++) {
            const key = kv.keyOfLive(client, c)
            if (key === undefined) continue
            if (!written.has(key)) return fail('board.key-removed')
            keysToKeep.add(key)
          }
        }
      }
    }
  }
  return { reject: null, unresolved, addsLive, keysToKeep: [...keysToKeep] }
}

/** 当てた後の写しで、キーに生きた項目が残っているか。消えたキーがあれば `board.key-removed`。 */
export function keysStillHeld(probe: Y.Doc, keys: readonly string[]): string | null {
  const kv = existingBoardKv(probe)
  for (const key of keys) if (!kv?.has(key)) return 'board.key-removed'
  return null
}

/**
 * 当たった後の文書で、保留の範囲の項目を確かめる。まだ当たっていなければ null。当たっていれば、決まりに合わない分の、**保留の
 * 範囲の中の番号**を返す（TF-1）。Yjs は同じ利用者の続いた値を1つの項目にまとめるので、ふつうの値は1つずつ見て、悪い値の
 * 番号だけを返す（範囲の外の、もう受けた値も、範囲の中の正しい値も消さない）。
 */
export function checkStoredBoardRange(doc: Y.Doc, client: number, range: HeldRange): ClockRange[] | null {
  if (!landed(doc, client, range)) return null
  const bad: ClockRange[] = []
  for (const { item: s, part } of heldItems(doc, client, range)) {
    const parent = s.parent as unknown
    if (!(parent instanceof Y.AbstractType)) continue
    const place = parent._item !== null ? null : { root: rootNameOf(doc, parent) ?? '\u0000unknown', key: s.parentSub }
    if (place === null) {
      bad.push(part)
      continue
    }
    if (s.content instanceof Y.ContentAny) {
      for (const { clock, value } of valuesInRange(s, range)) {
        if (checkPlacedBoardItem(new Y.ContentAny([value]), place) !== null)
          bad.push({ client, from: clock, to: clock })
      }
    } else if (checkPlacedBoardItem(s.content, place) !== null) bad.push(part)
  }
  return bad
}

/** 上限の確かめに使う、要素の数の上限（数字は `@app/board` の `BOARD_LIMITS`）。 */
export const MAX_LIVE_ELEMENTS = BOARD_LIMITS.elements
