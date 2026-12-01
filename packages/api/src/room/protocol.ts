// 部屋が受け取るメッセージの読み分けと、カーソル（awareness）の守り。純粋な関数だけ（保存も通信もしない）。
//
// メッセージの形は y-protocols（y-websocket と同じ）:
//   [0, 0, 状態ベクトル]   sync step 1（「足りない分をください」。読むだけ）
//   [0, 1, 更新]           sync step 2（step 1 への返事。**本文を変えられる**）
//   [0, 2, 更新]           update（**本文を変える**）
//   [1, カーソルの更新]     awareness
//   [3]                    カーソルの問い合わせ（部屋 → 画面）
//
// 元にしたもの: 段0 試作A の src/room.ts（読み分けと、カーソルの守り）。

import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { decodeUpdate, getState } from 'yjs'
import type * as Y from 'yjs'

export const MESSAGE_SYNC = 0
export const MESSAGE_AWARENESS = 1
export const MESSAGE_QUERY_AWARENESS = 3
export const SYNC_STEP1 = 0
export const SYNC_STEP2 = 1
export const SYNC_UPDATE = 2

export type Parsed =
  | { kind: 'step1' }
  | { kind: 'write'; sub: typeof SYNC_STEP2 | typeof SYNC_UPDATE; update: Uint8Array }
  | { kind: 'awareness'; payload: Uint8Array }
  | { kind: 'other' }

export function toBytes(message: ArrayBuffer | ArrayBufferView): Uint8Array {
  return message instanceof ArrayBuffer
    ? new Uint8Array(message)
    : new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
}

/** メッセージの種類を見分ける。形がおかしければ例外。 */
export function parseMessage(bytes: Uint8Array): Parsed {
  const decoder = decoding.createDecoder(bytes)
  const type = decoding.readVarUint(decoder)
  if (type === MESSAGE_AWARENESS) return { kind: 'awareness', payload: decoding.readVarUint8Array(decoder) }
  if (type !== MESSAGE_SYNC) return { kind: 'other' }
  const sub = decoding.readVarUint(decoder)
  if (sub === SYNC_STEP1) return { kind: 'step1' }
  if (sub === SYNC_STEP2 || sub === SYNC_UPDATE)
    return { kind: 'write', sub, update: decoding.readVarUint8Array(decoder) }
  return { kind: 'other' }
}

/** 空の更新（構造も、消した印も無い）。つないだ直後の決まったやり取りで届く。 */
export const isEmptyUpdate = (update: Uint8Array): boolean =>
  update.byteLength === 2 && update[0] === 0 && update[1] === 0

/** 更新の中に、部屋がまだ持っていない中身（挿入）があるか。削除の履歴だけなら false。形が読めなければ例外。 */
export function hasNewStructs(doc: Y.Doc, update: Uint8Array): boolean {
  const { structs } = decodeUpdate(update)
  for (const struct of structs) {
    const known = getState(doc.store, struct.id.client)
    if (struct.id.clock + struct.length > known) return true
  }
  return false
}

/** 「今のカーソルを教えて」（部屋が、休眠から起きた直後に送る）。 */
export const queryAwarenessMessage = (): Uint8Array => new Uint8Array([MESSAGE_QUERY_AWARENESS])

/** カーソルに入れる名前の長さの上限（文字）。カーソル1つの上限（16 KiB）に、名前で近づかないため。 */
export const CURSOR_NAME_MAX = 80

/**
 * カーソルに入れる表示名を整える（SPEC 6.1「表示名」）。空白だけ・メールの形（`@` を含む）は名前なし（null。
 * 画面は「利用者」と出す。画面の presence.ts の safeName と同じ扱い）。長すぎる名前は切る。
 */
export function cursorName(name: string | null | undefined): string | null {
  const trimmed = typeof name === 'string' ? name.trim() : ''
  if (trimmed === '' || trimmed.includes('@')) return null
  const chars = Array.from(trimmed)
  return chars.length > CURSOR_NAME_MAX ? chars.slice(0, CURSOR_NAME_MAX).join('') : trimmed
}

export interface AwarenessGuard {
  /** この接続が、すでに持っているカーソルの ID。 */
  mine: ReadonlySet<number>
  /** ほかの接続が持っているカーソルの ID。 */
  others: ReadonlySet<number>
  /** この接続の本人（`users.id`）。 */
  userId: string
  /** この接続の本人の表示名（権限の確かめで読んだもの。`cursorName` で整えた後。無ければ null）。 */
  userName?: string | null
  /** 1つの接続が持てるカーソルの数。 */
  max: number
  /** カーソル1つ（JSON）の大きさの上限（バイト）。越えた状態は捨てる。 */
  maxStateBytes?: number
  /**
   * 部屋が今持っている、そのカーソルの clock（知らなければ undefined）。渡すと、この接続のカーソルの clock を、
   * これより大きくして通す（直しの一覧の 53）。部屋が名前を出し直した（clock+1）のと行き違いで画面が送った
   * 同じ clock の状態を、y-protocols が「古い」と捨てないため。1つの接続の中ではメッセージの順は保たれ、
   * 守りが通すのはこの接続のカーソルだけなので、部屋の clock 以下で届くのは、部屋が自分で進めた後だけ。
   */
  knownClock?: (clientID: number) => number | undefined
}

/**
 * カーソル（awareness）の守り。接続の本人のものだけを通す（SPEC 6.2「カーソル」）。
 *   - ほかの接続が持っているカーソルの ID には触れさせない（書き換えも、消すのも）。
 *   - 中身の `user` は、部屋が丸ごと置き換える: `user.id` は接続の本人の ID、`user.name` は権限の確かめで
 *     読んだ表示名（無ければ入れない）。画面が自分で書いた `user` の中身（名前・ID・ほかの値）は捨てる
 *     （名乗れない。T1-9、SPEC v03 の T1-9 (う)）。
 *   - 1つの接続が持てるカーソルは `max` 個まで。
 *   - **ほかの人・エージェントを名乗る状態は、丸ごと捨てる**（T3a-6 のレビュー1回目の軽1・軽2）: `user.kind` が `'agent'`、
 *     または `user.id` があって接続の本人と違う。画面の provider（y-partyserver）は、受け取った相手の状態（部屋が `user` を
 *     入れたもの）も部屋へ送り返す。持ち主の無い番号（部屋が置いたエージェントのカーソル、切れたばかりの人のカーソル）の
 *     送り返しを、送った人の新しいカーソルとして受け取って名前を書き換えないため。部屋のメモリー（`#roomCursorIds`）に頼らない
 *     （部屋が立て直された後でも効く）。画面は自分の `user` を名乗れない決まりなので、正しい送信は捨てない（文書のエディターが
 *     書く `user` は `name` と `color` だけで、`id` を持たない）。
 * 通すものが無ければ null。形がおかしければ例外。
 */
export function guardAwareness(payload: Uint8Array, guard: AwarenessGuard): Uint8Array | null {
  const mine = new Set(guard.mine)
  const decoder = decoding.createDecoder(payload)
  const count = decoding.readVarUint(decoder)
  const kept: { clientID: number; clock: number; json: string }[] = []
  for (let i = 0; i < count; i++) {
    const clientID = decoding.readVarUint(decoder)
    const clock = decoding.readVarUint(decoder)
    const value: unknown = JSON.parse(decoding.readVarString(decoder))
    if (clientID > 0xffffffff || !Number.isSafeInteger(clock) || guard.others.has(clientID)) continue
    if (value === null) {
      if (mine.has(clientID)) kept.push({ clientID, clock: above(guard, clientID, clock), json: 'null' })
      continue
    }
    if (typeof value !== 'object' || Array.isArray(value)) continue
    // ほかの人・エージェントを名乗る状態（送り返し）は捨てる（上の決まり）。
    const claimed = (value as Record<string, unknown>).user
    if (typeof claimed === 'object' && claimed !== null && !Array.isArray(claimed)) {
      const c = claimed as Record<string, unknown>
      if (c.kind === 'agent' || (typeof c.id === 'string' && c.id !== guard.userId)) continue
    }
    if (!mine.has(clientID)) {
      if (mine.size >= guard.max) continue
      mine.add(clientID)
    }
    const obj = value as Record<string, unknown>
    obj.user = guard.userName ? { id: guard.userId, name: guard.userName } : { id: guard.userId }
    const json = JSON.stringify(obj)
    // 1つの状態が大きすぎるものは、受け取らず配らない（接続ごとに部屋のメモリーに残るため。SPEC v03 6.1）。
    if (guard.maxStateBytes !== undefined && new TextEncoder().encode(json).byteLength > guard.maxStateBytes) continue
    kept.push({ clientID, clock: above(guard, clientID, clock), json })
  }
  if (kept.length === 0) return null

  const inner = encoding.createEncoder()
  encoding.writeVarUint(inner, kept.length)
  for (const e of kept) {
    encoding.writeVarUint(inner, e.clientID)
    encoding.writeVarUint(inner, e.clock)
    encoding.writeVarString(inner, e.json)
  }
  return encoding.toUint8Array(inner)
}

/** 部屋が持っている clock より大きい clock（`knownClock` を渡したときだけ。直しの一覧の 53）。 */
function above(guard: AwarenessGuard, clientID: number, clock: number): number {
  const known = guard.knownClock?.(clientID)
  return known !== undefined && clock <= known ? known + 1 : clock
}
