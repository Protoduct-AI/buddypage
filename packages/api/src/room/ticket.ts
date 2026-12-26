// 接続券（SPEC 6.2「つなぐとき」、9.2「接続券の横取り」）。部屋につなぐ前の、短い期限の署名つきの券。
//
// - 形は `本文.署名`。本文は JSON を base64url にしたもの、署名は HMAC-SHA256。
// - 入れるのは「どの文書・ボード」「だれ」「いつまで」「番号（1回きりの印）」「種類」「画面の決まりの版」。
//   **役割は入れない**（部屋が、つなぐたびに権限の関数に聞く）。
// - 期限は60秒（`LIMITS.roomTicketTtlSeconds`）。1回きり（使った番号は、部屋が期限まで覚える。store.ts）。
// - 鍵（`ROOM_TICKET_SECRET`）が無い・短い・置き換え前の値のままなら、券は出さず、確かめもしない（呼ぶ側は 503）。
// - 券そのものは、記録に出さない（SPEC 6.1）。
//
// 元にしたもの: 段0 試作A の src/token.ts。

import { type ArtifactKind, isArtifactKind } from '@app/shared'
import { b64urlDecode, b64urlEncode, hmacSign, hmacVerify } from '../lib/hmac'

export interface RoomTicketClaims {
  v: 1
  /** 文書・ボードの ID（`artifacts.id`）。 */
  art: string
  /** 利用者の ID（`users.id`）。 */
  sub: string
  /** 期限（ミリ秒の時刻）。 */
  exp: number
  /** 毎回変わる番号。部屋が「使った」と覚える。 */
  jti: string
  /** 種類。部屋が、中身の検査を選ぶのに使う。本体が D1 から読んで入れる（変わらない値）。 */
  kind: ArtifactKind
  /** 画面が名乗った、決まりの版。名乗らなければ null（部屋は「違う」として扱う）。 */
  rv: number | null
  /**
   * 画面が名乗った、部屋の世代（TC-2。「軽くする」のたびに進む）。`-1` は「手元の文書が空で、どの世代でもよい」。無ければ
   * 前の版の画面（世代 0 として扱う）。
   */
  g?: number
  /** 画面の文書のクライアント番号（TC-2。世代が古いとき、部屋が「どこまで受け取っていたか」を答えるため）。 */
  c?: number
  /**
   * 画面が「自分の更新をまとめて送る」と名乗った（TY-1 の S9。SPEC_room_writes_v02 6.1）。名乗った時だけ `1`。部屋は接続の
   * 状態に持つだけ（TY-2 が、回数の上限の段を選ぶのに使う）。偽れるので、守りには使わない。
   */
  b?: 1
  /**
   * 画面が「回数の上限の断り（`rate`）を知っていて、言われた時間だけ止めてから送り直せる」と名乗った（TY-2。SPEC_room_writes_v02
   * 9.1）。名乗った時だけ `1`。部屋は、越えたときに、名乗った接続には `rate` で断り（切らない）、名乗らない接続は閉じる。
   * 偽っても、緩い段は選べない（段は `b` と部屋の W で決まる）。
   */
  r?: 1
}

/** 世代の名乗り: `-1`（空の文書）か、0 以上の整数。 */
export const isGenerationClaim = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= -1
/** Yjs のクライアント番号（0 以上、2^53 未満の整数）。 */
export const isClientClaim = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

/** 鍵の最小の長さ（文字）。 */
export const MIN_SECRET_LENGTH = 32

/** 鍵が使えるか。空・短い・置き換え前の値（`REPLACE_WITH_…`）は使えない（SPEC 6.1「確かめられないとき」）。 */
export function isUsableSecret(secret: string | undefined): secret is string {
  return typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH && !secret.startsWith('REPLACE_WITH_')
}

const enc = new TextEncoder()
const dec = new TextDecoder()

const BASE64URL = /^[A-Za-z0-9_-]+$/
const MAX_TICKET_LENGTH = 2048

export interface SignInput {
  artifactId: string
  userId: string
  kind: ArtifactKind
  /** 画面が名乗った、決まりの版。 */
  rulesVersion: number | null
  /** 画面が名乗った世代（TC-2）。名乗らなければ入れない。 */
  generation?: number
  /** 画面の文書のクライアント番号（TC-2）。 */
  clientId?: number
  /** 画面が、まとめて送ると名乗った（TY-1 の S9）。 */
  batches?: boolean
  /** 画面が、回数の上限の断り（`rate`）を知っていると名乗った（TY-2）。 */
  knowsRate?: boolean
}

export async function signRoomTicket(
  secret: string,
  input: SignInput,
  now: number,
  ttlMs: number,
): Promise<{ ticket: string; claims: RoomTicketClaims }> {
  const claims: RoomTicketClaims = {
    v: 1,
    art: input.artifactId,
    sub: input.userId,
    exp: now + ttlMs,
    jti: crypto.randomUUID(),
    kind: input.kind,
    rv: input.rulesVersion,
    ...(isGenerationClaim(input.generation) ? { g: input.generation } : {}),
    ...(isClientClaim(input.clientId) ? { c: input.clientId } : {}),
    ...(input.batches === true ? { b: 1 as const } : {}),
    ...(input.knowsRate === true ? { r: 1 as const } : {}),
  }
  if (!isUsableSecret(secret)) throw new Error('ROOM_TICKET_SECRET is missing or too short')
  const body = b64urlEncode(new Uint8Array(enc.encode(JSON.stringify(claims))).buffer)
  return { ticket: `${body}.${await hmacSign(secret, body)}`, claims }
}

export type TicketFailure = 'malformed' | 'bad-signature' | 'expired' | 'wrong-artifact'

export type VerifyResult = { ok: true; claims: RoomTicketClaims } | { ok: false; reason: TicketFailure }

function readClaims(value: unknown): RoomTicketClaims | null {
  if (typeof value !== 'object' || value === null) return null
  const c = value as Record<string, unknown>
  if (c.v !== 1) return null
  if (typeof c.art !== 'string' || c.art === '') return null
  if (typeof c.sub !== 'string' || c.sub === '') return null
  if (typeof c.exp !== 'number' || !Number.isFinite(c.exp)) return null
  if (typeof c.jti !== 'string' || c.jti === '') return null
  if (!isArtifactKind(c.kind)) return null
  if (c.rv !== null && !(typeof c.rv === 'number' && Number.isInteger(c.rv))) return null
  if (c.g !== undefined && !isGenerationClaim(c.g)) return null
  if (c.c !== undefined && !isClientClaim(c.c)) return null
  if (c.b !== undefined && c.b !== 1) return null
  if (c.r !== undefined && c.r !== 1) return null
  return {
    v: 1,
    art: c.art,
    sub: c.sub,
    exp: c.exp,
    jti: c.jti,
    kind: c.kind,
    rv: c.rv,
    ...(c.g !== undefined ? { g: c.g } : {}),
    ...(c.c !== undefined ? { c: c.c } : {}),
    ...(c.b === 1 ? { b: 1 as const } : {}),
    ...(c.r === 1 ? { r: 1 as const } : {}),
  }
}

/** 券を確かめる。先に署名（`crypto.subtle.verify` は、時間が一定の比べ方をする）、次に中身、期限、文書。 */
export async function verifyRoomTicket(
  secret: string,
  ticket: string,
  expectedArtifactId: string,
  now: number,
): Promise<VerifyResult> {
  if (!isUsableSecret(secret)) throw new Error('ROOM_TICKET_SECRET is missing or too short')
  if (ticket.length > MAX_TICKET_LENGTH) return { ok: false, reason: 'malformed' }
  const [body, signature, extra] = ticket.split('.')
  if (extra !== undefined || !body || !signature || !BASE64URL.test(body) || !BASE64URL.test(signature)) {
    return { ok: false, reason: 'malformed' }
  }
  if (!(await hmacVerify(secret, body, signature))) return { ok: false, reason: 'bad-signature' }
  let claims: RoomTicketClaims | null
  try {
    claims = readClaims(JSON.parse(dec.decode(b64urlDecode(body))))
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (!claims) return { ok: false, reason: 'malformed' }
  if (claims.exp <= now) return { ok: false, reason: 'expired' }
  if (claims.art !== expectedArtifactId) return { ok: false, reason: 'wrong-artifact' }
  return { ok: true, claims }
}
