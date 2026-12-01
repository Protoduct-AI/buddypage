import { API_KEY_SCOPES, type ApiKeyScope, isApiKeyScope } from '@app/shared'
import { eq, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { Context } from 'hono'
import { isSha256Hex, sha256Hex } from '../db/hash'
import { apiKeys, users } from '../db/schema'
import type { ApiKeyPerson, AppEnv, PersonResult } from '../types'

// API キー（T1-8a3。SPEC 7.3、5.2、9.1、9.3）。スクリプトや CLI が `Authorization: Bearer <キー>` で使う。
//
// 元にしたもの: Glance の packages/api/src/lib/api-key.ts（MIT。NOTICE の 1.1）と、試作D の
// auth/src/lib/api-key.ts（行の全部の欄を確かめる作り）。範囲（control／data）は、権限の言葉
// （@app/shared の ApiKeyScope）に替えた。時刻は、整数のミリ秒。
//
// ログインの門（app.ts）は、`Authorization: Bearer <印>` の印が API キーの形（`looksLikeApiKey`）なら、
// `verifyApiKey` だけを呼び、その答えで終わる。**ここが「通さない」を返したら、セッションの道
// （auth/person.ts）には落ちない。** 形が API キーの要求を、ほかの道で通さないため。
//
// 答えの分け方（門が、状態コードに直す）:
//   - 通す: `{ ok: true, person: { via: 'api_key', userId, scopes, credentialId } }`
//   - キーが無い・取り消し済み・期限切れ・持ち主が無効・欄が読めない: `{ ok: false, reason: 'anonymous' }` → 401
//   - 確かめられない（D1 に聞けない、D1 のつなぎが無い）: `{ ok: false, reason: 'unavailable', detail }` → 503
//
// 決まり:
//   - **D1 にはハッシュだけを置く**（SHA-256 の16進。src/db/hash.ts）。元の値は、作ったときの応答に1回だけ出す。
//   - **元の値を、記録（console）・監査・エラーの本文に出さない。** このファイルは、元の値を1度も記録しない。
//   - **比べ方**: 出された値のハッシュを計算し、D1 の一意の索引（`api_keys_hash_unq`）で引く。元の値どうしを
//     文字で比べない。比べるのは、256ビットのでたらめな値のハッシュなので、かかる時間の差から値を当てる
//     手がかりにならない（試作D の 1.2 の 6 と同じ考え）。
//   - **形が合わない値も、同じように引く**（先に形で 401 にしない）。D1 に聞けない間は、キーの形の要求は、
//     中身によらず全部 503 になる。「このキーは無い」と「今は確かめられない」を、取り違えさせないため。
//   - **保存した行の全部の欄を確かめる**（下の `readApiKeyRow`）。1つでも読めなければ、通さない。
//     読めない期限を「期限なし」と読まない。知らない言葉が混ざった範囲を「読める分だけ」と読まない。
//   - 権限の判定（authz）は、判定のたびに、キーの行を読み直す（2つ目の守り）。ここは1つ目。

/** API キーの接頭辞（SPEC 7.3）。製品の名前が決まっても変えない、技術用の印。 */
export const API_KEY_PREFIX = 'appk_'

/** キーの元の値の、でたらめな部分のバイト数（256ビット）。 */
export const API_KEY_RANDOM_BYTES = 32

/**
 * 一覧で見分けるために D1 に置く、秘密でない頭の部分の長さ（接頭辞 5字 ＋ 6字）。
 * 6字は 36ビットぶん。残りは 220ビットで、当てる手がかりにならない。
 */
export const API_KEY_DISPLAY_PREFIX_LENGTH = API_KEY_PREFIX.length + 6

const DISPLAY_PREFIX_RE = /^appk_[A-Za-z0-9_-]{1,6}$/

export function isApiKeyDisplayPrefix(value: unknown): value is string {
  return typeof value === 'string' && DISPLAY_PREFIX_RE.test(value)
}

export const MAX_KEY_NAME_LENGTH = 200

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * キーを作るときに選べる期限（日）。**期限は必須**で、この中からだけ選べる（SPEC 7.3。Glance と同じ並び）。
 * 最長は1年。既定（画面が最初に選んでおく値）は 90日。
 */
export const KEY_DURATIONS = [1, 7, 30, 90, 180, 365] as const
export type KeyDurationDays = (typeof KEY_DURATIONS)[number]
export const DEFAULT_KEY_DURATION_DAYS = 90 satisfies KeyDurationDays

/** キーが生きていられる、いちばん長い時間（作ってから期限まで）。これより長い行は、読めない行として通さない。 */
export const MAX_KEY_LIFETIME_MS = Math.max(...KEY_DURATIONS) * DAY_MS

/** 「作った時刻」が、今より先にずれていても許す幅（時計のずれ）。これより先の行は、読めない行として通さない。 */
export const CREATED_AT_SKEW_MS = 5 * 60 * 1000

/**
 * `last_used_at` を書き直す間隔。前の値がこれより新しければ、書かない。
 * 1秒に1回たたかれるキーでも、D1 への書き込みは1時間に1回で済む（Glance と同じ値）。
 */
export const LAST_USED_THROTTLE_MS = 60 * 60 * 1000

/** 印が、API キーの形かどうか（中身が正しいかは見ない）。 */
export function looksLikeApiKey(token: string): boolean {
  return token.startsWith(API_KEY_PREFIX)
}

function base64Url(bytes: Uint8Array): string {
  let text = ''
  for (const b of bytes) text += String.fromCharCode(b)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * 新しいキーの元の値を作る: 接頭辞 ＋ 32バイトのでたらめな値（CSPRNG）の base64url（詰め物なし）。全部で48字。
 * **返した値は、作った人に1回だけ見せる。D1 には `hashApiKey` の結果だけを置く。記録に出さない。**
 */
export function generateApiKey(): string {
  return API_KEY_PREFIX + base64Url(crypto.getRandomValues(new Uint8Array(API_KEY_RANDOM_BYTES)))
}

/**
 * D1 に置くハッシュ: 元の値の SHA-256 の16進（塩なし、繰り返しなし）。
 * 元の値は、すでに256ビットのでたらめな値。遅いハッシュ（KDF）にしても、総当たりへの強さは変わらず、
 * 要求のたびの時間だけが増える（Glance の lib/api-key.ts と同じ考え）。
 */
export function hashApiKey(secret: string): Promise<string> {
  return sha256Hex(secret)
}

/** 一覧で見分けるための、秘密でない頭の部分（`appk_` ＋ 6字）。 */
export function apiKeyDisplayPrefix(secret: string): string {
  return secret.slice(0, API_KEY_DISPLAY_PREFIX_LENGTH)
}

// ---------------------------------------------------------------------------------------------
// 保存した行の確かめ（SPEC 7.3「保存した行の全部の欄を確かめ、読めない欄があれば通さない」）
// ---------------------------------------------------------------------------------------------

/** D1 から取ってきたままの行。どの欄も、まだ信じていない（型は unknown）。 */
export interface StoredApiKeyRow {
  id: unknown
  userId: unknown
  name: unknown
  prefix: unknown
  hash: unknown
  /** `scopes` の列の、保存してあるままの文字（JSON）。 */
  scopesText: unknown
  expiresAt: unknown
  createdAt: unknown
  lastUsedAt: unknown
  revokedAt: unknown
  /** 持ち主（users）の `is_active`。持ち主の行が無ければ null。 */
  ownerActive: unknown
}

/** 読めなかった欄。記録に出すのは、この名前だけ（値は出さない）。 */
export type ApiKeyRowField = keyof StoredApiKeyRow

export type ApiKeyRowCheck =
  | {
      readonly ok: true
      readonly id: string
      readonly userId: string
      readonly name: string
      readonly prefix: string
      readonly scopes: readonly ApiKeyScope[]
      readonly expiresAt: number
      readonly createdAt: number
      readonly lastUsedAt: number | null
    }
  /** 欄は全部読めたが、使えない。 */
  | { readonly ok: false; readonly why: 'revoked' | 'expired' | 'owner_inactive' }
  /** 読めない欄がある。 */
  | { readonly ok: false; readonly why: 'unreadable'; readonly field: ApiKeyRowField }

/** 時刻（整数のミリ秒）として読めるか。文字、小数、負の数、NaN、Infinity は読めない。 */
const isTimestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 128

/**
 * 保存してある範囲（JSON の文字）を読む。読めるのは、**空でない並びで、全部が API キーの持てる言葉**のときだけ。
 * 知らない言葉・`offline_access`・並びでない値・壊れた JSON は、読めない（null）。重なりは1つにし、決まった順にする。
 */
export function readStoredScopes(text: unknown): readonly ApiKeyScope[] | null {
  if (typeof text !== 'string') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isApiKeyScope)) return null
  const stored = new Set<ApiKeyScope>(parsed)
  return API_KEY_SCOPES.filter((scope) => stored.has(scope))
}

/**
 * 保存した行を、全部の欄について確かめる。**データベースも時計も読まない**（`now` は渡す）。
 * `presentedHash` は、出された値のハッシュ（一覧のように、行そのものを確かめるだけのときは、行の `hash` を渡す）。
 */
export function readApiKeyRow(row: StoredApiKeyRow, presentedHash: string, now: number): ApiKeyRowCheck {
  const unreadable = (field: ApiKeyRowField): ApiKeyRowCheck => ({ ok: false, why: 'unreadable', field })

  if (!isId(row.id)) return unreadable('id')
  if (!isId(row.userId)) return unreadable('userId')
  if (typeof row.name !== 'string' || !row.name.trim() || row.name.length > MAX_KEY_NAME_LENGTH) {
    return unreadable('name')
  }
  if (!isApiKeyDisplayPrefix(row.prefix)) return unreadable('prefix')
  // 引いたハッシュと同じ行か。索引で引いているので必ず同じはずだが、ここでも確かめる。
  if (!isSha256Hex(row.hash) || row.hash !== presentedHash) return unreadable('hash')
  const scopes = readStoredScopes(row.scopesText)
  if (scopes === null) return unreadable('scopesText')
  if (!isTimestamp(row.createdAt) || row.createdAt > now + CREATED_AT_SKEW_MS) return unreadable('createdAt')
  // 期限は必須。無い・数でない・作った時刻より前・最長（1年）より長い、は読めない行（「期限なし」と読まない）。
  if (!isTimestamp(row.expiresAt)) return unreadable('expiresAt')
  if (row.expiresAt <= row.createdAt || row.expiresAt - row.createdAt > MAX_KEY_LIFETIME_MS) {
    return unreadable('expiresAt')
  }
  if (row.lastUsedAt !== null && !isTimestamp(row.lastUsedAt)) return unreadable('lastUsedAt')
  // 取り消した時刻は、空（生きている）か、時刻。読めない値を「取り消していない」と読まない。
  if (row.revokedAt !== null && !isTimestamp(row.revokedAt)) return unreadable('revokedAt')
  // 持ち主は、有効（1）か無効（0）。行が無い・ほかの値は、読めない。
  if (row.ownerActive !== 1 && row.ownerActive !== 0 && row.ownerActive !== true && row.ownerActive !== false) {
    return unreadable('ownerActive')
  }

  if (row.revokedAt !== null) return { ok: false, why: 'revoked' }
  // 期限ちょうどは、もう切れている。
  if (row.expiresAt <= now) return { ok: false, why: 'expired' }
  if (row.ownerActive === 0 || row.ownerActive === false) return { ok: false, why: 'owner_inactive' }

  return {
    ok: true,
    id: row.id,
    userId: row.userId,
    name: row.name,
    prefix: row.prefix,
    scopes,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
  }
}

/** ハッシュで、キーの行と、持ち主が有効かを引く。問い合わせは1回。列は、保存してあるままの値で取る。 */
async function findRowsByHash(db: DrizzleD1Database, hash: string): Promise<StoredApiKeyRow[]> {
  return db
    .select({
      id: apiKeys.id,
      userId: apiKeys.userId,
      name: apiKeys.name,
      prefix: apiKeys.prefix,
      hash: apiKeys.hash,
      // JSON として読めるかは、こちらで確かめる（読めない行で、問い合わせごと失敗させない）。
      scopesText: sql<unknown>`"api_keys"."scopes"`.as('scopes_text'),
      expiresAt: sql<unknown>`"api_keys"."expires_at"`.as('expires_at_raw'),
      createdAt: sql<unknown>`"api_keys"."created_at"`.as('created_at_raw'),
      lastUsedAt: sql<unknown>`"api_keys"."last_used_at"`.as('last_used_at_raw'),
      revokedAt: sql<unknown>`"api_keys"."revoked_at"`.as('revoked_at_raw'),
      ownerActive: sql<unknown>`"users"."is_active"`.as('owner_active'),
    })
    .from(apiKeys)
    .leftJoin(users, eq(users.id, apiKeys.userId))
    .where(eq(apiKeys.hash, hash))
    .limit(2)
}

// ---------------------------------------------------------------------------------------------
// last_used_at
// ---------------------------------------------------------------------------------------------

/**
 * `last_used_at` を今の時刻にする。**投げない**（失敗しても、通した要求を失敗にしない）。
 * 条件は SQL の中にもある: 取り消していない行で、前の値が無いか、間隔（`LAST_USED_THROTTLE_MS`）より古いとき
 * だけ書く。同時に何本来ても、書き直すのは1回。
 */
export async function touchApiKeyLastUsed(db: DrizzleD1Database, id: string, now: number): Promise<void> {
  try {
    await db
      .update(apiKeys)
      .set({ lastUsedAt: now })
      .where(
        sql`${apiKeys.id} = ${id} AND ${apiKeys.revokedAt} IS NULL AND (${apiKeys.lastUsedAt} IS NULL OR ${apiKeys.lastUsedAt} <= ${now - LAST_USED_THROTTLE_MS})`,
      )
  } catch (error) {
    // 値は出さない。エラーの種類だけ。
    console.warn('api key: last_used_at was not updated:', errorKind(error))
  }
}

// ---------------------------------------------------------------------------------------------
// 確かめ
// ---------------------------------------------------------------------------------------------

export interface ApiKeyCheckOptions {
  /** 今の時刻（ミリ秒）。既定は `Date.now()`。 */
  now?: number
  /**
   * 応答の後に回す仕事の預け先（`ctx.waitUntil`）。`last_used_at` の書き込みを預ける。
   * 無ければ、待たずに始めるだけ（結果は待たない）。どちらでも、要求は書き込みを待たない。
   */
  defer?: (work: Promise<unknown>) => void
  /** 書き込み止め（`WRITE_FREEZE`）の間は true。`last_used_at` を書かない。 */
  writeFrozen?: boolean
}

/**
 * API キーを確かめる（Hono の外でも使える形。`/mcp` の入口は、これを呼ぶ: T1-8a1・T1-8a2）。
 * `db` は、主のデータベースだけを読むクライアント（経路は `c.get('db')`、Hono の外は `primaryDb(env.DB)`）。
 */
export async function checkApiKey(
  db: DrizzleD1Database,
  token: string,
  options: ApiKeyCheckOptions = {},
): Promise<PersonResult> {
  // 門が形を見てから呼ぶが、ここでも見る（ほかの入口から、形の違う印が来ても通さない）。
  if (!looksLikeApiKey(token)) return { ok: false, reason: 'anonymous' }
  let hash: string
  let rows: StoredApiKeyRow[]
  try {
    hash = await hashApiKey(token)
    rows = await findRowsByHash(db, hash)
  } catch (error) {
    // D1 に聞けない。「キーが無い」とは言わない（503）。記録するのは、エラーの種類だけ。
    return { ok: false, reason: 'unavailable', detail: `api_key_lookup_failed:${errorKind(error)}` }
  }
  if (rows.length === 0) return { ok: false, reason: 'anonymous' }
  // ハッシュは一意。2行あるなら、表が壊れている。どちらも通さない。
  if (rows.length > 1) {
    console.warn('api key refused: more than one row for one hash')
    return { ok: false, reason: 'anonymous' }
  }

  const now = options.now ?? Date.now()
  const checked = readApiKeyRow(rows[0], hash, now)
  if (!checked.ok) {
    if (checked.why === 'unreadable') {
      console.warn('api key refused: unreadable row', { field: checked.field })
    }
    return { ok: false, reason: 'anonymous' }
  }

  // 最後に使った時刻。読むだけの要求を遅くしない・失敗させないために、応答の後に回し、間隔を空ける。
  if (!options.writeFrozen && (checked.lastUsedAt === null || now - checked.lastUsedAt >= LAST_USED_THROTTLE_MS)) {
    const work = touchApiKeyLastUsed(db, checked.id, now)
    try {
      options.defer?.(work)
    } catch {
      // 預けられなくても、要求は通す（書き込みは、もう始まっている）。
    }
  }

  const person: ApiKeyPerson = {
    via: 'api_key',
    userId: checked.userId,
    scopes: checked.scopes,
    credentialId: checked.id,
  }
  return { ok: true, person }
}

function errorKind(error: unknown): string {
  // 例外側から渡された名前や本文には、SQL や値が入りうる。
  if (error instanceof TypeError) return 'TypeError'
  return error instanceof Error ? 'Error' : typeof error
}

/** 応答の後に回す仕事の預け先。実行の文脈が無い所（bun のテスト）では、無い。 */
function deferOf(c: Context<AppEnv>): ((work: Promise<unknown>) => void) | undefined {
  try {
    const ctx = c.executionCtx
    return (work) => ctx.waitUntil(work)
  } catch {
    return undefined
  }
}

/**
 * API キーを確かめる（ログインの門が呼ぶ）。D1 は、門の前のミドルウェアが付けた `c.get('db')`
 * （主のデータベースだけを読む。読み取りの複製は読まない。SPEC 5.1）。
 */
export async function verifyApiKey(c: Context<AppEnv>, token: string): Promise<PersonResult> {
  const db = c.get?.('db')
  if (!db) return { ok: false, reason: 'unavailable', detail: 'api_key_database_missing' }
  return checkApiKey(db, token, { defer: deferOf(c), writeFrozen: c.env?.WRITE_FREEZE === '1' })
}
