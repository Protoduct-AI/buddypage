// 保留の打ち消しの共通の形（TF-1。SPEC v06 R17）。文書・ボード・スライド（と、後で作るシート）の部屋の検査が使う。
//
// 部屋は、確かめられない項目を持つ更新を保留にして当て、当たった後に確かめ、決まりに合わない分を消す更新（打ち消し）を作る。
// **Yjs は、同じ利用者の続いた項目（同じ親の続いた文字・続いた値）を1つにまとめる**ので、文書の中の項目は、保留の範囲の前や
// 後の、もう確かめて受け、全員に見えていた分を含むことがある。項目を丸ごと消すと、その分まで消える（ボードで再現。TL-2 の
// レビュー）。ここの道具は、**保留の範囲の中の番号だけ**を扱う:
//   heldItems     範囲に掛かる、文書の生きた項目（丸ごとでなく、範囲の中の番号の切れ端として返す）
//   valuesInRange ふつうの値（ContentAny）の項目の、範囲の中の値（番号ごと）
//   takeBackUpdate 番号の範囲を消す更新（消す印だけ）。まだ生きている番号だけ。消すものが無ければ null
// TL-2 のスライドの直し（`79d5460` の `clip`・`rangesUpdate`）を、ここに移した。

import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'

/** 保留の範囲（1人の利用者の番号。両端を含む）。保留の印に書く形。 */
export interface HeldRange {
  from: number
  to: number
}

/** 利用者の番号の範囲（両端を含む）。 */
export interface ClockRange {
  client: number
  from: number
  to: number
}

/** 保留の範囲が、文書に当たったか（範囲の最後の番号まで、文書が持っているか）。 */
export function landed(doc: Y.Doc, client: number, range: HeldRange): boolean {
  return Y.getState(doc.store, client) > range.to
}

/** 項目の番号のうち、範囲に入る所（重ならなければ null）。 */
export function clip(item: Y.Item | Y.GC | Y.Skip, range: HeldRange): ClockRange | null {
  const from = Math.max(item.id.clock, range.from)
  const to = Math.min(item.id.clock + item.length - 1, range.to)
  return from > to ? null : { client: item.id.client, from, to }
}

/** 範囲に掛かる、文書の生きた（消していない）項目と、その範囲の中の番号。まとめられた項目は、範囲の中だけを返す。 */
export function* heldItems(
  doc: Y.Doc,
  client: number,
  range: HeldRange,
): Generator<{ item: Y.Item; part: ClockRange }> {
  const structs = doc.store.clients.get(client) ?? []
  if (structs.length === 0) return
  // 範囲の始まりを含む構造から（まとめられた項目は、始まりが範囲の前にある）。
  let i = Math.max(0, Y.findIndexSS(structs as never, Math.min(range.from, Y.getState(doc.store, client) - 1)))
  for (; i < structs.length; i++) {
    const s = structs[i]
    if (!s || s.id.clock > range.to) break
    if (!(s instanceof Y.Item) || s.deleted) continue
    const part = clip(s, range)
    if (part) yield { item: s, part }
  }
}

/** ふつうの値の項目の、範囲の中の値（番号つき）。ほかの中身なら空。 */
export function valuesInRange(item: Y.Item, range: HeldRange): { clock: number; value: unknown }[] {
  if (!(item.content instanceof Y.ContentAny)) return []
  const out: { clock: number; value: unknown }[] = []
  const arr = item.content.arr
  for (let j = 0; j < arr.length; j++) {
    const clock = item.id.clock + j
    if (clock >= range.from && clock <= range.to) out.push({ clock, value: arr[j] })
  }
  return out
}

/**
 * 番号の範囲を消す更新（消す印だけ。項目は持たない）。文書でまだ生きている番号だけを入れる（もう消えた分は入れない。
 * 何も変わらない更新を部屋に入れない）。消すものが無ければ null。
 */
export function takeBackUpdate(doc: Y.Doc, ranges: readonly ClockRange[]): Uint8Array | null {
  const byClient = new Map<number, [number, number][]>()
  for (const r of ranges) {
    if (r.to < r.from) continue
    for (const { part } of heldItems(doc, r.client, r)) {
      let list = byClient.get(r.client)
      if (!list) {
        list = []
        byClient.set(r.client, list)
      }
      list.push([part.from, part.to + 1])
    }
  }
  if (byClient.size === 0) return null
  // update v1 の形: 項目を持つ利用者の数 0、消す印（利用者ごとに、並べてつないだ [番号, 長さ]）。番号を1つずつ並べないので、
  // 長い範囲（多くの文字）でも手間は範囲の数だけ。
  const enc = encoding.createEncoder()
  encoding.writeVarUint(enc, 0)
  encoding.writeVarUint(enc, byClient.size)
  for (const [client, list] of byClient) {
    list.sort((a, b) => a[0] - b[0])
    const merged: [number, number][] = []
    for (const r of list) {
      const last = merged[merged.length - 1]
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
      else merged.push([r[0], r[1]])
    }
    encoding.writeVarUint(enc, client)
    encoding.writeVarUint(enc, merged.length)
    for (const [from, end] of merged) {
      encoding.writeVarUint(enc, from)
      encoding.writeVarUint(enc, end - from)
    }
  }
  return encoding.toUint8Array(enc)
}

/** 番号の範囲の集まりに、番号が入っているかを引く（利用者ごとに、並べてつないだ範囲を二分探索）。 */
export function clockLookup(ranges: readonly ClockRange[]): (client: number, clock: number) => boolean {
  const byClient = new Map<number, [number, number][]>()
  for (const r of ranges) {
    if (r.to < r.from) continue
    let list = byClient.get(r.client)
    if (!list) {
      list = []
      byClient.set(r.client, list)
    }
    list.push([r.from, r.to])
  }
  const joined = new Map<number, [number, number][]>()
  for (const [client, list] of byClient) {
    list.sort((a, b) => a[0] - b[0])
    const out: [number, number][] = []
    for (const r of list) {
      const last = out[out.length - 1]
      if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1])
      else out.push([r[0], r[1]])
    }
    joined.set(client, out)
  }
  return (client, clock) => {
    const list = joined.get(client)
    if (!list) return false
    let lo = 0
    let hi = list.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const r = list[mid]!
      if (clock < r[0]) hi = mid - 1
      else if (clock > r[1]) lo = mid + 1
      else return true
    }
    return false
  }
}
