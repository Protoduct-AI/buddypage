// 部屋の「当たらない待ち」の大きさの上限（TC-10。SPEC v08 2f 章 F7）。
//
// Yjs は、先の項目（まだ届いていない番号・通し番号）に頼る更新を、当てずに待たせる（`store.pendingStructs`・`pendingDs`）。
// 待ちは画面に出ないが、部屋の保存の写し（まとめ）と、同期の返事に入る。TC-9 で、1人が残せる待ちは 64 番号までにしたが、
// 1つの番号の中身の大きさには上限が無く、待ちだけを送り続けると、写しが何 MB にもなった。
//
// 決まり:
//   - 人の更新が待ちを増やし、増えた後の待ちが上限を越えるなら断る（`room.pending-too-large`）。上限は2つ:
//     送った人のものの合計（番号の持ち主が送った人。TC-9 の `client:<番号>`）と、部屋の合計。
//   - 待ちを増やさない更新（ふつうの打鍵、待ちを解く更新、待ちの送り返し）は、待ちが上限の上にあっても断らない。
//   - 大きさは、部屋の保存と版と同じ v1 の形のバイト数で数える。
//   - 部屋が作る更新は数えない（待ちを作らない。作っても断らない＝TC-9 と同じ）。
//
// 版（`encodeState`）と戻すときの更新には、待ちを入れない（`encodeWithoutPending`）。部屋の保存の写しには入れる
// （待ちは、先の分が届けば当たる正しい編集でもある。まとめで捨てると、つなぎ直しの後に戻らない。store.ts の頭の決まり）。

import * as Y from 'yjs'

/** 1人が部屋に残せる待ちの中身の合計（v1 のバイト数）。測った値は TC-10 の報告。 */
export const MAX_PENDING_BYTES_PER_USER = 256 * 1024
/** 部屋の待ちの中身の合計（v1 のバイト数）。 */
export const MAX_PENDING_BYTES_PER_ROOM = 1024 * 1024

export const PENDING_TOO_LARGE = 'room.pending-too-large'

interface PendingStore {
  pendingStructs: { missing: Map<number, number>; update: Uint8Array } | null
  pendingDs: Uint8Array | null
}

/** ある時点の待ち（Yjs は待ちのバイト列を書き換えず、置き換える。だから参照を持てば、その時点の中身になる）。 */
export interface PendingRefs {
  structs: Uint8Array | null
  ds: Uint8Array | null
}

const storeOf = (doc: Y.Doc) => doc.store as unknown as PendingStore

export function pendingRefs(doc: Y.Doc): PendingRefs {
  const store = storeOf(doc)
  return { structs: store.pendingStructs?.update ?? null, ds: store.pendingDs }
}

export const hasPending = (r: PendingRefs) => r.structs !== null || r.ds !== null

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === b) return true
  if (a === null || b === null || a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * 空の v1 の更新（構造の番号 0・消す印の番号 0）のバイト数。Workers では、読み込みの時に Y.Doc を作れない（乱数を使う）ので、
 * 数で持つ（pending.test で、Yjs の空の更新と比べる）。
 */
export const EMPTY_V1 = 2

/** 待ちの合計（v1 のバイト数。空の更新の分は数えない）。 */
export function pendingBytes(r: PendingRefs): number {
  let n = 0
  if (r.structs) n += Math.max(0, Y.convertUpdateFormatV2ToV1(r.structs).byteLength - EMPTY_V1)
  if (r.ds) n += Math.max(0, Y.convertUpdateFormatV2ToV1(r.ds).byteLength - EMPTY_V1)
  return n
}

function varUintLength(n: number): number {
  let len = 1
  while (n > 127) {
    n = Math.floor(n / 128)
    len++
  }
  return len
}

/** `mine` の番号の待ちの合計（v1 のバイト数）。 */
export function pendingBytesOf(r: PendingRefs, mine: (client: number) => boolean): number {
  let n = 0
  if (r.structs) {
    const { to } = Y.parseUpdateMetaV2(r.structs)
    // ほかの人の番号は「全部もう持っている」とした状態ベクトルで差を取ると、自分の番号の構造だけが残る。
    const others = new Map<number, number>()
    let any = false
    for (const [client, end] of to) {
      if (mine(client)) any = true
      else others.set(client, end)
    }
    if (any) {
      const only = Y.diffUpdateV2(r.structs, Y.encodeStateVector(others))
      n += Math.max(0, Y.convertUpdateFormatV2ToV1(only).byteLength - EMPTY_V1)
    }
  }
  if (r.ds) {
    // 消す印の v1 の形: 番号、範囲の数、範囲ごとに（通し番号、長さ）。
    for (const [client, ranges] of Y.decodeUpdateV2(r.ds).ds.clients) {
      if (!mine(client)) continue
      n += varUintLength(client) + varUintLength(ranges.length)
      for (const range of ranges) n += varUintLength(range.clock) + varUintLength(range.len)
    }
  }
  return n
}

/** 待ちの番号（構造と消す印の両方）。 */
export function pendingClients(r: PendingRefs): number[] {
  const out = new Set<number>()
  if (r.structs) for (const client of Y.parseUpdateMetaV2(r.structs).to.keys()) out.add(client)
  if (r.ds) for (const client of Y.decodeUpdateV2(r.ds).ds.clients.keys()) out.add(client)
  return [...out]
}

export interface PendingLimits {
  perUser: number
  perRoom: number
}

/**
 * 人の更新を当てた前後の待ちを比べる。待ちが変わらなければ、数えずに通す（ふつうの打鍵の道を重くしない）。
 * 変わったら、部屋の合計と、送った人のもの（`mine`）の合計を数え、増えて上限を越えたら断る。
 */
export function checkPendingGrowth(
  before: PendingRefs,
  after: PendingRefs,
  mine: (client: number) => boolean,
  limits: PendingLimits,
): typeof PENDING_TOO_LARGE | null {
  if (!hasPending(after)) return null
  if (sameBytes(before.structs, after.structs) && sameBytes(before.ds, after.ds)) return null
  const total = pendingBytes(after)
  if (total > limits.perRoom && total > pendingBytes(before)) return PENDING_TOO_LARGE
  const own = pendingBytesOf(after, mine)
  if (own > limits.perUser && own > pendingBytesOf(before, mine)) return PENDING_TOO_LARGE
  return null
}

/**
 * 待ちを入れない、文書の今の中身（v1）。版の写しと、戻すときの更新に使う。待ちは画面に出ない中身なので、版に入れても
 * 戻しても見た目は変わらない。入れると、待ちだけを送り続けて版を大きくでき、中身が同じ自動の版を見分けられなくなる。
 * 同期の処理の中（ほかの処理が割り込まない）で、待ちを外して写し、すぐ戻す。
 */
export function encodeWithoutPending(doc: Y.Doc, stateVector?: Uint8Array): Uint8Array {
  const store = storeOf(doc)
  const structs = store.pendingStructs
  const ds = store.pendingDs
  if (structs === null && ds === null) return Y.encodeStateAsUpdate(doc, stateVector)
  store.pendingStructs = null
  store.pendingDs = null
  try {
    return Y.encodeStateAsUpdate(doc, stateVector)
  } finally {
    store.pendingStructs = structs
    store.pendingDs = ds
  }
}
