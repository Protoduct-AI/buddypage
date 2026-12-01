// Cloudflare Access の JWT の確かめ（セルフホストのログイン。SPEC 6.1、試作D の 8章の 21・22）。
//
// 元にしたもの: Glance の packages/api/src/lib/cf-access.ts（MIT。著作権と許諾は NOTICE の 1.1）と、
// それを写して直した試作D（auth/src/lib/cf-access.ts。本体からは読み込まない。作りを書き写した）。
//
// Access の「セルフホスト」のアプリが、本体の前に立つ。人が Access の決まり（許可したメールに届く番号など）を
// 通ると、Cloudflare は、署名つきの JWT を `Cf-Access-Jwt-Assertion` ヘッダーに付けて要求を渡す
// （ブラウザーには `CF_Authorization` の Cookie も渡す）。ここでは、その JWT を**毎回**確かめる:
// 署名（チームの公開鍵。RS256 だけ）、発行元（iss）、宛先（aud。アプリの AUD）、期限（exp・nbf）、メール。
// **ヘッダーがあるだけでは信じない。** ほかの道で届いた要求（Access を通らない URL など）は、正しい JWT を
// 持たないので、断る。
//
// 公式の資料（2026-11-24 に確かめた）:
//   https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
//   https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/
//   - 署名は RS256。公開鍵は `https://<チーム>.cloudflareaccess.com/cdn-cgi/access/certs`（`keys` に、今と前の鍵）。
//   - 鍵は、既定で6週間ごとに替わる。前の鍵は、替わってから7日間は有効。
//   - `iss` はチームの URL、`aud` はアプリの AUD（並び）、`sub` は利用者の ID、`email` は確かめ済みのメール。
//   - サービストークンの JWT は、`email` が無く、`sub` が空（`common_name` を持つ）。
//
// Glance から変えた所:
//   - 断った理由を返す（`checkAccessJwt`。トークンやメールは返さない）。記録と、テストの「正しい理由で断った」に使う。
//   - トークンから取り出したものは、使う前に型を確かめる（形のおかしいトークンは、例外ではなく「断る」）。
//   - 公開鍵の取り直しに、間隔の制限を付けた（知らない鍵の番号では1分に1回まで。失敗の後は5秒待つ）。
//     外への取得は同時に1つ。その最中に来た要求は、同じ取得を待つ（上限 5秒。越えたら 503）。取得には時間切れを付ける。
//   - メールの許可リスト（`ACCESS_ALLOWED_EMAILS`）は持ってこなかった（許可リストは Access の側で決める。SPEC 9.1）。
//   - 設定は、確かめ済みのもの（auth/config.ts）を受け取る。設定が無いときの扱いは、そちら（503）。
//   - 公開鍵の場所は、発行元から作る1つだけ。テスト用に場所を差し替える設定は、持たない。

import { normalizeEmail } from '../db/bootstrap-owner'
import { b64urlDecode } from '../lib/hmac'
import type { AccessConfig } from './config'

/** Access の JWT の中の、使う項目。 */
export interface AccessClaims {
  /** 利用者の ID（Access の `sub`）。メールごと・アカウントごとに決まる。 */
  sub: string
  /** Access が確かめたメール（小文字）。 */
  email: string
  name?: string
}

/** 断った理由。記録に出してよい短い印（トークンやメールは入らない）。 */
export type AccessRefusal =
  | 'no_token'
  | 'malformed'
  | 'unsupported_alg'
  | 'missing_kid'
  | 'keys_unavailable'
  | 'unknown_key'
  | 'bad_signature'
  | 'wrong_issuer'
  | 'wrong_audience'
  | 'expired'
  | 'not_yet_valid'
  | 'not_a_person'

export type AccessCheck = { ok: true; claims: AccessClaims } | { ok: false; reason: AccessRefusal }

/** 確かめに使う設定（auth/config.ts の `AccessConfig` の一部）。 */
export type AccessVerifyConfig = Pick<AccessConfig, 'issuer' | 'certsUrl' | 'audience'>

interface Jwk {
  kid: string
  kty: string
  n: string
  e: string
}

/** 取った公開鍵を覚えておく時間。過ぎたら取り直す。取り直せなければ、誰も確かめられない（断る）。 */
export const CERTS_TTL_MS = 60 * 60 * 1000
/** 知らない鍵の番号（kid）で公開鍵を取り直すのは、この間隔に1回まで（鍵の場所ごと）。 */
export const KID_REFRESH_MIN_MS = 60 * 1000
/** 取得に失敗した後、次に試すまで待つ時間。その間は、確かめられない（断る）。 */
export const FAILURE_RETRY_MIN_MS = 5 * 1000
/** 公開鍵の取得の時間切れ。 */
export const CERTS_FETCH_TIMEOUT_MS = 5 * 1000
/** ほかの要求が始めた取得を待つ上限。越えたら、確かめられない（断る）。 */
export const CERTS_WAIT_MAX_MS = CERTS_FETCH_TIMEOUT_MS
/**
 * 始めてから、これより長く終わらない取得は、捨てられたものとみなす（始めた要求が取り消されると、その取得が
 * 終わらないことがある）。次に取りに行けるかは、ふだんの間隔の制限で決める。
 */
export const CERTS_REFRESH_STALE_MS = 2 * CERTS_FETCH_TIMEOUT_MS

/** これより長いトークン・公開鍵の応答は、読まずに断る。 */
const MAX_TOKEN_LENGTH = 16 * 1024
const MAX_CERTS_LENGTH = 256 * 1024
const MAX_KEYS = 16

interface CertsEntry {
  keys: Jwk[] | null
  fetchedAt: number
  /** いちばん新しい取得（成功でも失敗でも）を始めた時刻。 */
  lastAttemptAt: number
  lastAttemptFailed: boolean
  /** 進行中の取得（1つだけ）。同時に来た要求は、外へ取りに行かず、これを待つ（single-flight）。 */
  refreshing: Promise<void> | null
  /** 読み込み済みの鍵（kid ごと）。取り直したら、作り直す。 */
  imported: Map<string, Promise<CryptoKey>>
}

// 鍵の記憶と、取り直しの制限は、実行環境（isolate）ごと。Worker 全体で1つではない。
const certsCache = new Map<string, CertsEntry>()

function b64urlJson(s: string): unknown {
  return JSON.parse(new TextDecoder().decode(b64urlDecode(s)))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 公開鍵の応答から、使える鍵（RSA、署名用、番号つき）だけを取り出す。 */
function readKeys(body: unknown): Jwk[] {
  if (!isRecord(body) || !Array.isArray(body.keys)) return []
  const keys: Jwk[] = []
  for (const k of body.keys) {
    if (!isRecord(k)) continue
    if (typeof k.kid !== 'string' || k.kid === '' || k.kty !== 'RSA') continue
    if (typeof k.n !== 'string' || typeof k.e !== 'string') continue
    if (k.alg !== undefined && k.alg !== 'RS256') continue
    if (k.use !== undefined && k.use !== 'sig') continue
    keys.push({ kid: k.kid, kty: 'RSA', n: k.n, e: k.e })
    if (keys.length >= MAX_KEYS) break
  }
  return keys
}

async function readCertsBody(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('access certs: empty body')
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      bytes += next.value.byteLength
      if (bytes > MAX_CERTS_LENGTH) {
        await reader.cancel()
        throw new Error('access certs: body too large')
      }
      text += decoder.decode(next.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    reader.releaseLock()
  }
}

/**
 * 公開鍵を取りに行く（外への取得は、鍵の場所ごとに同時に1つ）。結果（鍵の並び。ただの値）は、記憶（`entry`）に
 * 書く。応答の本文は、始めた要求の中で読み切る（ほかの要求には、通信の部品を渡さない）。
 * 捨てられた取得（`CERTS_REFRESH_STALE_MS`）が後から終わっても、記憶は書き換えない。
 */
function startRefresh(url: string, entry: CertsEntry): Promise<void> {
  entry.lastAttemptAt = Date.now()
  // 中身は1つ後の順番で始める（`flight` を記憶に置いてから。中で `flight` を読むため）。
  const flight: Promise<void> = Promise.resolve().then(async () => {
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(CERTS_FETCH_TIMEOUT_MS),
      })
      if (res.status !== 200) {
        await res.body?.cancel()
        throw new Error('access certs: unexpected status')
      }
      const keys = readKeys(await readCertsBody(res))
      if (keys.length === 0) throw new Error('access certs: no usable keys')
      if (entry.refreshing !== flight) return
      entry.keys = keys
      entry.imported = new Map()
      entry.fetchedAt = Date.now()
      entry.lastAttemptFailed = false
    } catch (err) {
      if (entry.refreshing === flight) entry.lastAttemptFailed = true
      throw err
    } finally {
      if (entry.refreshing === flight) entry.refreshing = null
    }
  })
  entry.refreshing = flight
  return flight
}

/** 待つ所（テストが、時刻に頼らずに「待ち切れなかった」を作るために差し替える）。 */
export const certsWait = {
  /** `ms` たったら解ける約束と、それを止める関数。 */
  limit(ms: number): { elapsed: Promise<void>; cancel: () => void } {
    let timer: ReturnType<typeof setTimeout> | null = null
    const elapsed = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms)
    })
    return {
      elapsed,
      cancel: () => {
        if (timer !== null) clearTimeout(timer)
      },
    }
  },
}

/** ほかの要求が始めた取得を、上限まで待つ。待ち切れない・取得が失敗したら例外（呼ぶ側は「確かめられない」）。 */
async function joinRefresh(flight: Promise<void>): Promise<void> {
  const limit = certsWait.limit(CERTS_WAIT_MAX_MS)
  try {
    const outcome = await Promise.race([flight.then(() => 'done' as const), limit.elapsed.then(() => 'late' as const)])
    if (outcome === 'late') throw new Error('access certs: waited too long for the refresh in progress')
  } finally {
    limit.cancel()
  }
}

async function loadKeys(url: string, kid: string): Promise<CertsEntry> {
  let entry = certsCache.get(url)
  if (!entry) {
    entry = {
      keys: null,
      fetchedAt: 0,
      lastAttemptAt: 0,
      lastAttemptFailed: false,
      refreshing: null,
      imported: new Map(),
    }
    certsCache.set(url, entry)
  }
  const now = Date.now()
  const fresh = entry.keys !== null && now - entry.fetchedAt < CERTS_TTL_MS
  if (fresh && entry.keys?.some((key) => key.kid === kid)) return entry

  // 取得の最中: もう1つ取りに行かず、その取得を待つ（直しG）。終わったら、取れた鍵で確かめる（無い番号は
  // unknown_key。待った要求は、取り直さない）。
  if (entry.refreshing) {
    if (now - entry.lastAttemptAt < CERTS_REFRESH_STALE_MS) {
      await joinRefresh(entry.refreshing)
      return entry
    }
    // 長すぎる取得は捨てる。取り直すかは、下の間隔の制限で決める（間隔は、捨てた取得を始めた時刻から数える。
    // 捨てるのは始めて 10秒の後なので、失敗の後の5秒・知らない鍵の番号の1分は、どちらも弱まらない）。
    entry.refreshing = null
  }
  const age = now - entry.lastAttemptAt
  if (entry.lastAttemptFailed && age < (fresh ? KID_REFRESH_MIN_MS : FAILURE_RETRY_MIN_MS)) {
    throw new Error('access certs: refresh unavailable')
  }
  if (!fresh || age >= KID_REFRESH_MIN_MS) await startRefresh(url, entry)
  return entry
}

function importKey(entry: CertsEntry, jwk: Jwk): Promise<CryptoKey> {
  let key = entry.imported.get(jwk.kid)
  if (!key) {
    key = crypto.subtle.importKey(
      'jwk',
      { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    entry.imported.set(jwk.kid, key)
  }
  return key
}

/**
 * Access の JWT を確かめて、断ったときは理由を返す。確かめられないもの（公開鍵を取れない、を含む）は、全部「断る」。
 * `keys_unavailable` だけは「確かめられない」（呼ぶ側は 503）。ほかは「印が正しくない」（401）。
 */
export async function checkAccessJwt(
  config: AccessVerifyConfig,
  token: string | undefined | null,
): Promise<AccessCheck> {
  const no = (reason: AccessRefusal): AccessCheck => ({ ok: false, reason })
  if (typeof token !== 'string' || token === '') return no('no_token')
  if (token.length > MAX_TOKEN_LENGTH) return no('malformed')
  const parts = token.split('.')
  if (parts.length !== 3) return no('malformed')
  const [h, p, s] = parts as [string, string, string]
  if (!/^[\w-]+$/.test(h) || !/^[\w-]+$/.test(p)) return no('malformed')

  // トークンから取り出したものは、信用できない入力。使う前に形を確かめる。
  let header: unknown
  let payload: unknown
  try {
    header = b64urlJson(h)
    payload = b64urlJson(p)
  } catch {
    return no('malformed')
  }
  if (!isRecord(header) || !isRecord(payload)) return no('malformed')
  // RS256 だけ。`none` も、共有鍵の HS256 も、ほかの方式も受けない（鍵を方式に合わせて選ばせない）。
  if (header.alg !== 'RS256') return no('unsupported_alg')
  if (typeof header.kid !== 'string' || header.kid === '') return no('missing_kid')
  const kid = header.kid

  let entry: CertsEntry
  try {
    entry = await loadKeys(config.certsUrl, kid)
  } catch {
    return no('keys_unavailable')
  }
  const jwk = entry.keys?.find((k) => k.kid === kid)
  if (!jwk) return no('unknown_key')

  let key: CryptoKey
  try {
    key = await importKey(entry, jwk)
  } catch {
    return no('keys_unavailable')
  }
  let ok = false
  try {
    ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      b64urlDecode(s) as BufferSource,
      new TextEncoder().encode(`${h}.${p}`),
    )
  } catch {
    return no('bad_signature')
  }
  if (!ok) return no('bad_signature')

  // ここから下は、署名が正しいトークンだけ。
  const now = Math.floor(Date.now() / 1000)
  if (payload.iss !== config.issuer) return no('wrong_issuer')
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  if (!aud.every((entry) => typeof entry === 'string') || !aud.includes(config.audience)) return no('wrong_audience')
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= now) {
    return no('expired')
  }
  if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf))) {
    return no('malformed')
  }
  if (typeof payload.nbf === 'number' && payload.nbf > now) return no('not_yet_valid')
  // サービストークンには、メールが無く、sub が空。入れるのは人だけ。
  if (typeof payload.email !== 'string' || typeof payload.sub !== 'string') return no('not_a_person')
  const email = normalizeEmail(payload.email)
  const sub = payload.sub.trim()
  if (email === null || email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email)) return no('not_a_person')
  if (sub === '' || sub.length > 255) return no('not_a_person')
  const name =
    typeof payload.name === 'string' && payload.name.trim() !== '' ? payload.name.trim().slice(0, 200) : undefined

  return { ok: true, claims: name === undefined ? { sub, email } : { sub, email, name } }
}

/**
 * Access の JWT を確かめる。通れば中身、だめなら null（形がおかしい、知らない鍵、署名が違う、発行元・宛先が違う、
 * 期限切れ、メールが無い、のどれでも）。Glance の元の約束のまま。
 */
export async function verifyAccessJwt(
  config: AccessVerifyConfig,
  token: string | undefined | null,
): Promise<AccessClaims | null> {
  const result = await checkAccessJwt(config, token)
  return result.ok ? result.claims : null
}
