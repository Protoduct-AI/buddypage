// Yjs のクライアント番号を、書いた人に結び付ける（TC-9）。
//
// Yjs の項目の ID は「クライアント番号＋その番号の通し番号（clock）」。部屋は同じ ID の項目を「もう持っている」として捨てる。
// だから、ほかの人の番号と次の通し番号で先に書くと、その人の本物の書き込みが、部屋とほかの全員から、知らせのないまま落ちる
// （つながっていない間の編集を、つなぎ直しで送ったとき・送っている途中のとき）。同じ穴は、ほかの人の、部屋にまだ無い番号を
// 消す印（届いた時に消える）と、隣・親に指す項目（届いた時に、キーの今の値を消せる）にもある。
//
// 決まり（全部の種類に効く。中身の検査の前に見る）:
//   1. 番号の持ち主は、その番号で部屋に最初に新しい項目を入れた人か、そのカーソルを最初に見せた人（利用者の ID）。
//      部屋が作る更新の番号は記録しない（1回きり。番号 1 は決まりで部屋だけのもの）。
//      持ち主は部屋の保存（kv の `client:<番号>`）に、更新と同じ取引で書く。休眠・立て直しの後も残る。
//   2. 人の更新が、部屋にまだ無い分（その番号の部屋の通し番号から先）を持つ番号は、その人のものか、まだだれのものでもない
//      （この更新で、その人のものになる）か、でなければならない。サーバー用の番号（1）は部屋だけのもの。
//      同じ利用者なら、つなぎ直し・別のタブ・前の画面の番号（手元に残った、つながっていない間の編集）も通す。
//   3. 人の更新は、ほかの人の番号の、部屋にまだ無い通し番号を消さない（消す印）・指さない（隣・右の隣・親）。この更新の中の
//      項目と、自分の番号の先（自分の前の更新を待つ正しい保留）は通す。
// 前からある中身の番号（持ち主の記録が無い）は、まだだれのものでもない番号として扱う（最初に続きを書いた人のものになる）。
// 部屋が作る更新は断らない。

import * as Y from 'yjs'

/** 部屋が作った更新の番号の持ち主。利用者の ID とは重ならない。 */
export const ROOM_CLIENT_OWNER = '#room'
/** サーバー用のクライアント番号（ボード・シートの部屋が作る更新）。人には使わせない。 */
export const RESERVED_ROOM_CLIENT = 1
/** 部屋の保存（kv）のキーの頭。 */
export const KV_CLIENT_OWNER = 'client:'
/** 利用者ごとの、カーソルで覚えた番号と最後に見えた時刻の並び。キーは `client-cursors:<利用者>`。 */
export const KV_CURSOR_CLAIMS = 'client-cursors:'
/** 覚えた番号がこの数を越えたら、古くて使っていない番号から外す（開き直しで表を育てない）。 */
export const MAX_CURSOR_CLAIMS = 20
/** 使っていない番号でも、最後に見えてからこの間は外さない（切れて、まだ送っていない編集を持つ画面のため）。 */
export const CURSOR_CLAIM_KEEP_MS = 30 * 24 * 60 * 60 * 1000
/** 最後に見えた時刻を書き直す間（カーソルが動くたびに書かない）。 */
export const CURSOR_CLAIM_TOUCH_MS = 24 * 60 * 60 * 1000
/** 1人が 30 日の間に開いた画面がこれを越えたら、使っていない番号を古い順に外す（表の大きさの歯止め）。 */
export const MAX_CURSOR_CLAIMS_HARD = 1000

export interface CursorClaim {
  id: number
  at: number
}

/** 覚えた番号の並びを読む（壊れていれば空。TC-9 の最初の形の、番号だけの並びも読む）。 */
export function parseClaims(raw: string | null): CursorClaim[] {
  if (raw === null) return []
  try {
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v)) return []
    const out: CursorClaim[] = []
    for (const x of v) {
      if (Number.isSafeInteger(x)) out.push({ id: x as number, at: 0 })
      else if (
        typeof x === 'object' &&
        x !== null &&
        Number.isSafeInteger((x as CursorClaim).id) &&
        Number.isFinite((x as CursorClaim).at)
      )
        out.push({ id: (x as CursorClaim).id, at: (x as CursorClaim).at })
    }
    return out
  } catch {
    return []
  }
}

/** 部屋が作る更新の新しい番号（1回きり）: 0 と 1、文書にある番号を避ける。 */
export function freshClientId(doc: Y.Doc): number {
  for (;;) {
    const id = (crypto.getRandomValues(new Uint32Array(1))[0] as number) >>> 0
    if (id > RESERVED_ROOM_CLIENT && !doc.store.clients.has(id)) return id
  }
}

/** その番号の項目が、部屋の文書にあるか（当てた分か、Yjs が待たせている分）。 */
export function clientInRoom(doc: Y.Doc, client: number): boolean {
  return roomHas(doc)(client)
}

/** 番号の項目が部屋の文書にあるかを答える口（待たせている分は、1度だけ読む）。 */
export function roomHas(doc: Y.Doc): (client: number) => boolean {
  const pending = lazyPending(doc)
  return (client) => Y.getState(doc.store, client) > 0 || pending().structs.has(client)
}

type Decoded = ReturnType<typeof Y.decodeUpdate>

interface IdLike {
  client: number
  clock: number
}

const isId = (v: unknown): v is IdLike =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as IdLike).client === 'number' &&
  typeof (v as IdLike).clock === 'number'

/**
 * 人の1つの更新が持ってよい、部屋にまだ無い番号の数。正しい画面は、自分の今の番号と、手元に残った前の画面の番号だけを送る
 * （多くて数十）。番号ごとに確かめ・持ち主を書くので、何万もの番号を持つ1通は、確かめる前に断る（部屋を止めないため）。
 */
export const MAX_NEW_CLIENTS_PER_UPDATE = 256
/**
 * 1人が部屋に残せる「当たらない待ち」（Yjs が待たせたままの、部屋にまだ無い番号）の数。待ちは同期の返事で全員に送られ、
 * 正しい画面が送り返す。待ちを増やし続けて、部屋と全員の同期を重くさせない（TC-9 レビュー 3往復めの重い1）。
 */
export const MAX_WAITING_CLIENTS_PER_USER = 64

export type ClientIdVerdict =
  /** 通す。`claims` は、この更新で持ち主を書く番号（取引の中で書く）。 */
  | { ok: true; claims: number[]; owner: string }
  | {
      ok: false
      rule:
        | 'room.client-taken'
        | 'room.future-origin'
        | 'room.future-delete'
        | 'room.too-many-clients'
        | 'room.too-many-waiting'
    }

/**
 * 更新の番号を確かめる。`ownerOf` は番号の今の持ち主（無ければ null）。`sender` は人の更新を送った利用者の ID
 * （部屋が作る更新なら null）。部屋の文書は読むだけ。
 */
export function checkClientIds(
  decoded: Decoded,
  doc: Y.Doc,
  sender: string | null,
  ownerOf: (client: number) => string | null,
): ClientIdVerdict {
  const owner = sender ?? ROOM_CLIENT_OWNER
  const claims: number[] = []
  const own = new Set<number>()
  const known = (client: number) => Y.getState(doc.store, client)
  const pending = lazyPending(doc)
  /** 部屋が持っている（当てたか、Yjs が待たせている）分か。部屋は待たせている項目と消す印も同期の返事で画面に送るので、
   * 正しい画面は、ほかの人の待たされた項目・消す印を、そのまま送り返すことがある（中身は部屋の今の分が勝つ）。 */
  const held = (client: number, from: number, to: number) => {
    const k = known(client)
    return to <= k || covered(client, from, to, k, pending().structs)
  }
  // 持ち主は、番号ごとに1度だけ引く。
  const owners = new Map<number, string | null>()
  const ownerOfOnce = (client: number) => {
    if (owners.has(client)) return owners.get(client)!
    const v = ownerOf(client)
    owners.set(client, v)
    return v
  }
  /** この更新の中の、部屋が待たせている分の送り直しの項目（番号も隣も確かめない）。 */
  const relayed = new Set<unknown>()
  /** この更新の項目の、番号ごとの [始め, 終わり)（後で並べてまとめ、二分探しで引く）。 */
  const ranges: Ranges = new Map()
  /** 部屋に無い分（held で覆われない分）を持つ番号。 */
  const fresh = new Set<number>()

  for (const struct of decoded.structs as unknown[]) {
    if (struct instanceof Y.Skip) continue // 何も足さない（間の空き）
    const s = struct as { id: IdLike; length: number }
    if (!isId(s.id) || typeof s.length !== 'number') continue
    const client = s.id.client
    const end = s.id.clock + s.length
    addRange(ranges, client, s.id.clock, end)
    // 部屋がもう持っている分だけの構造は、何も足さない（だれの番号でもよい。正しい送り直し）。数にも入れない。
    if (held(client, s.id.clock, end)) {
      relayed.add(struct)
      continue
    }
    if (!fresh.has(client)) {
      fresh.add(client)
      // 人の1通の新しい番号の上限（安い。越えたら、ほかを確かめずに断る）。
      if (sender !== null && fresh.size > MAX_NEW_CLIENTS_PER_UPDATE)
        return { ok: false, rule: 'room.too-many-clients' }
    }
    if (own.has(client)) continue
    // 部屋が作る更新は断らず、持ち主も書かない（エージェントの書き込み・手当ては毎回新しい1回きりの番号か、番号 1 を使う。
    // もう書かない番号の持ち主は要らない。レビュー 1往復めの軽い2）。
    if (sender === null) continue
    if (client === RESERVED_ROOM_CLIENT) return { ok: false, rule: 'room.client-taken' }
    const current = ownerOfOnce(client)
    if (current === null) claims.push(client)
    else if (current !== sender) return { ok: false, rule: 'room.client-taken' }
    own.add(client)
  }
  if (sender === null) return { ok: true, claims, owner }
  sortRanges(ranges)

  const mine = (client: number) => own.has(client) || ownerOfOnce(client) === sender
  const inUpdate = (id: IdLike) => inRanges(ranges.get(id.client), id.clock)
  // 安い順に確かめる: 自分の番号なら、それで終わり（1人の長い鎖は、全部ここで済む）。
  const foreignFuture = (ref: unknown) =>
    isId(ref) && !mine(ref.client) && !held(ref.client, ref.clock, ref.clock + 1) && !inUpdate(ref)

  for (const struct of decoded.structs as unknown[]) {
    if (!(struct instanceof Y.Item) || relayed.has(struct)) continue
    if (foreignFuture(struct.origin) || foreignFuture(struct.rightOrigin) || foreignFuture(struct.parent)) {
      return { ok: false, rule: 'room.future-origin' }
    }
  }
  for (const [client, list] of decoded.ds.clients) {
    if (mine(client)) continue
    const limit = known(client)
    for (const r of list) {
      if (r.len <= 0 || r.clock + r.len <= limit) continue
      if (!covered(client, r.clock, r.clock + r.len, limit, pending().ds))
        return { ok: false, rule: 'room.future-delete' }
    }
  }
  // 1人が部屋に残せる「当たらない待ち」（Yjs が待たせている、部屋にまだ当たっていない分）の番号の数。この更新が新しい番号を
  // 持つ時だけ数える（待ちを、ほかの人の画面が送り返すたびに上限へ近づけない。数えるのは、送った人のものだけ）。
  if (fresh.size > 0) {
    const waiting = new Set<number>()
    for (const client of pending().structs.keys()) if (known(client) === 0 && mine(client)) waiting.add(client)
    let added = 0
    for (const client of fresh) if (known(client) === 0 && !waiting.has(client)) added++
    if (waiting.size > 0 && waiting.size + added > MAX_WAITING_CLIENTS_PER_USER)
      return { ok: false, rule: 'room.too-many-waiting' }
  }
  return { ok: true, claims, owner }
}

type Ranges = Map<number, [number, number][]>

function addRange(m: Ranges, client: number, from: number, to: number): void {
  const list = m.get(client)
  if (list) list.push([from, to])
  else m.set(client, [[from, to]])
}

/** 番号ごとの範囲を並べ、重なり・つながりをまとめる（二分探しのため）。 */
function sortRanges(m: Ranges): void {
  for (const [client, list] of m) {
    list.sort((a, b) => a[0] - b[0])
    const merged: [number, number][] = []
    for (const r of list) {
      const last = merged[merged.length - 1]
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
      else merged.push([r[0], r[1]])
    }
    m.set(client, merged)
  }
}

/** まとめた範囲の並びに、clock が入っているか（二分探し）。 */
function inRanges(list: [number, number][] | undefined, clock: number): boolean {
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

/** 部屋が待たせている項目と消す印の範囲（要るときだけ、1回読む）。 */
function lazyPending(doc: Y.Doc): () => { structs: Ranges; ds: Ranges } {
  let out: { structs: Ranges; ds: Ranges } | null = null
  return () => {
    if (out) return out
    const structs: Ranges = new Map()
    const ds: Ranges = new Map()
    const add = (m: Ranges, client: number, from: number, to: number) => {
      const list = m.get(client)
      if (list) list.push([from, to])
      else m.set(client, [[from, to]])
    }
    const store = doc.store as unknown as {
      pendingStructs: { update: Uint8Array } | null
      pendingDs: Uint8Array | null
    }
    for (const update of [store.pendingStructs?.update, store.pendingDs]) {
      if (!update) continue
      const d = Y.decodeUpdateV2(update) // Yjs は待たせている分を v2 の形で持つ
      for (const st of d.structs as unknown[]) {
        if (st instanceof Y.Skip) continue
        const x = st as { id: IdLike; length: number }
        if (isId(x.id)) add(structs, x.id.client, x.id.clock, x.id.clock + x.length)
      }
      for (const [client, list] of d.ds.clients) for (const r of list) add(ds, client, r.clock, r.clock + r.len)
    }
    sortRanges(structs)
    sortRanges(ds)
    out = { structs, ds }
    return out
  }
}

/** [from, to) が、[0, base) と `extra`（まとめた範囲）の和に、全部入っているか。 */
function covered(client: number, from: number, to: number, base: number, extra: Ranges): boolean {
  let at = Math.max(from, base, 0)
  if (at >= to) return true
  const list = extra.get(client)
  if (!list) return false
  // at を含む（か、その後の最初の）範囲を二分探しで見つける。まとめてあるので、つながった範囲は1つ。
  let lo = 0
  let hi = list.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (list[mid]![1] <= at) lo = mid + 1
    else hi = mid - 1
  }
  const r = list[lo]
  if (!r || r[0] > at) return false
  at = r[1]
  return at >= to
}
