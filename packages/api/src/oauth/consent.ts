// OAuth の、人が開く道（同意の画面の入口）（T1-8a1。SPEC 7.3）。
//
// app.ts が、このファイルを **`/oauth` の下**に付ける（`/api` の外。ログインの門を通らない）。付ける道は
// `GET・POST /oauth/authorize` の2つだけ（ほかの道を足さない。oauth.test.ts の一覧のテストが見張る）。
// CSRF の守り（POST は Origin が本体と同じ）・書き込み止め（POST）・D1・安全のヘッダー（frame-ancestors 'none'）は、
// app.ts が `/oauth/*` に付けてある。機械用の道（token・register・revoke）は provider.ts が先に答える。
//
// 元にしたもの: 試作D の auth/src/worker.ts の `/authorize`（社内）。
//
// 守ること（SPEC 7.3「同意」）:
// - 開くとき（GET）も、許可を押すとき（POST）も、ログインを確かめる（auth/person.ts の currentPerson）。
// - 同意を、ブラウザー（ライブラリの `__Host-` の Cookie）・見せた相手（ログインの方式＋利用者＋組織）・画面に
//   出した権限に固定する。照合と消費は1文（ledger.takeConsent）。別のブラウザーからの POST は、何も消さない。
//   押した人が違えば、何も許可せず、今の人に画面を出し直す（303）。出した範囲の外の権限は断る。
// - PKCE（S256）は、全クライアントに必須（ライブラリは、秘密を持つクライアントには省かせるため、ここで止める）。
// - 画面に、クライアントの名前、送り先のホスト、権限、ログイン中の人を出す。クライアントが言ってきた文字は
//   無害にして出す（consent-view.ts の displayText。画面は React の文字として出す）。
// - 同意し直し: 新しい許可の記録と、同じ人・同じクライアント・同じ宛先の古い許可の取り消しを、D1 の1つの
//   取引で。ライブラリには古い許可を消させない（`revokeExistingGrants: false`）。KV の古い許可は、D1 で止めたと
//   確定した ID だけを、後から消す。D1 に書けなければ、何も許可しない（古い許可は、そのまま使える）。
// - 書き込み止めの間は、開くこと（同意の記録を書く）も断る（503）。

import { type OAuthScope, isOAuthScope } from '@app/shared'
import { type Context, Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { currentPerson as realCurrentPerson } from '../auth/person'
import { primaryOnly } from '../db/client'
import { sha256Hex } from '../db/hash'
import { orgModeFor } from '../db/ensure-user'
import type { AppEnv, LoginProvider, PersonResult } from '../types'
import { CONSENT_TTL_MS, DEFAULT_REQUESTED_SCOPES, GRANTABLE_SCOPES, SCOPE_OFFLINE, SCOPE_READ } from './constants'
import {
  CONSENT_DATA_ELEMENT_ID,
  type ConsentErrorCode,
  type ConsentView,
  displayText,
  embedJson,
} from './consent-view'
import { makeIssuer, publicOrigin, resourceOf } from './issuer'
import { formActionSourceFor } from '../middleware/security-headers'
import { oauthLibrary } from './library'
import { allow } from './rate-limit'
import { forgetGrantsInKv, grantIdOfIssued, ledgerFor } from './provider'
import { sqlOf } from './sql'
import { pendingTerms } from '../lib/terms'
import { type TermsSlot, termsSlot } from '../slots'

export interface OAuthPagesOptions {
  /** 「今ログインしているのは誰か」。既定は auth/person.ts の currentPerson（テストが差し替える）。 */
  currentPerson?: (c: Context<AppEnv>) => Promise<PersonResult>
  now?: () => number
  /** 規約などへの同意の差し込み（TK-6）。既定は slots.ts の `termsSlot`（テストが差し替える）。 */
  terms?: () => TermsSlot | null
}

const STATUS: Record<ConsentErrorCode, 400 | 403 | 429 | 503> = {
  invalid_request: 400,
  expired: 400,
  scope_not_shown: 400,
  unavailable: 503,
  maintenance: 503,
  rate_limited: 429,
  signup_closed: 403,
  signup_limited: 429,
  deletion_pending: 403,
  terms_required: 403,
}

/** 画面の HTML（静的ファイルの index.html）に、中身を埋めて返す。 */
async function page(c: Context<AppEnv>, view: ConsentView, status: number, extra?: Headers): Promise<Response> {
  const data = `<script type="application/json" id="${CONSENT_DATA_ELEMENT_ID}">${embedJson(view)}</script>`
  let html: string | null = null
  try {
    const origin = publicOrigin(c.env) ?? new URL(c.req.url).origin
    const asset = await c.env.ASSETS.fetch(new Request(`${origin}/`, { method: 'GET' }))
    if (asset.ok) html = await asset.text()
  } catch {
    html = null
  }
  const body = html
    ? html.includes('</head>')
      ? html.replace('</head>', `${data}</head>`)
      : `${data}${html}`
    : `<!doctype html><meta charset="utf-8"><title>OAuth</title>${data}<p>The page could not be loaded. Try again.</p>`
  const headers = new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  // 保守の間は、本体の書き込み止めと同じ `Retry-After`。
  if (view.kind === 'error' && view.code === 'maintenance') headers.set('Retry-After', '300')
  if (view.kind === 'error' && view.code === 'signup_limited') headers.set('Retry-After', '3600')
  for (const cookie of extra?.getSetCookie() ?? []) headers.append('Set-Cookie', cookie)
  return new Response(body, { status, headers })
}

const errorPage = (c: Context<AppEnv>, code: ConsentErrorCode, extra?: Headers) =>
  page(c, { kind: 'error', code }, STATUS[code], extra)

/** 同意の結びつきに入れる組織（その人の組織。セルフホストは配置の組織、クラウド版は本人の組織）。 */
async function homeOrgOf(c: Context<AppEnv>, userId: string, loginProvider: LoginProvider): Promise<string | null> {
  // 組織の作り方（db/ensure-user.ts の orgModeFor）と同じ分け方で引く。
  const rows = await sqlOf(primaryOnly(c.env.DB)).all<{ id: unknown }>(
    `SELECT id FROM orgs WHERE (?1 = 'single' AND kind = 'instance') OR (?1 = 'personal' AND personal_owner_id = ?2) LIMIT 2`,
    orgModeFor(loginProvider),
    userId,
  )
  return rows.length === 1 && typeof rows[0].id === 'string' ? rows[0].id : null
}

async function personDisplay(
  c: Context<AppEnv>,
  userId: string,
): Promise<{ name: string | null; email: string | null }> {
  const rows = await sqlOf(primaryOnly(c.env.DB)).all<{ name: unknown; email: unknown }>(
    'SELECT name, email FROM users WHERE id = ?1',
    userId,
  )
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? displayText(v, 120) : null)
  return { name: text(rows[0]?.name), email: text(rows[0]?.email) }
}

/** ライブラリが Set-Cookie に入れた、ブラウザーの印（名前と値）。 */
function bindingCookie(headers: Headers): { name: string; value: string } | null {
  const first = (headers.getSetCookie()[0] ?? '').split(';')[0] ?? ''
  const eq = first.indexOf('=')
  if (eq <= 0 || eq === first.length - 1) return null
  return { name: first.slice(0, eq), value: first.slice(eq + 1) }
}

/** クライアントが、更新の方式（refresh_token）を名乗っているか（登録か、client_id の説明の文書で）。 */
async function refreshCapable(
  api: { lookupClient(clientId: string): Promise<{ grantTypes?: string[] } | null> },
  clientId: string,
): Promise<boolean> {
  // 調べられない（client_id の文書が取れないなど）ときは、足さないだけにする（画面は今までどおり出す）。
  try {
    const client = await api.lookupClient(clientId)
    return client?.grantTypes?.includes('refresh_token') ?? false
  } catch {
    return false
  }
}

export function createOAuthPages(options: OAuthPagesOptions = {}): Hono<AppEnv> {
  const currentPerson = options.currentPerson ?? realCurrentPerson
  const now = options.now ?? (() => Date.now())
  const termsOf = options.terms ?? termsSlot
  const pages = new Hono<AppEnv>()

  /** ログインと頻度の制限（GET・POST の両方で、最初に）。通れば、その人。 */
  async function signedIn(c: Context<AppEnv>, clientId: string) {
    const checked = await currentPerson(c)
    if (!checked.ok) {
      if (checked.reason === 'maintenance') return { refusal: await errorPage(c, 'maintenance') }
      if (checked.reason === 'not_admitted') return { refusal: await errorPage(c, 'signup_closed') }
      if (checked.reason === 'signup_limited') return { refusal: await errorPage(c, 'signup_limited') }
      // 退会の猶予の間（TK-5）。ログインの画面へ返すと、提供元ではログインしたままなので、行き来が続く。
      if (checked.reason === 'deletion_pending') return { refusal: await errorPage(c, 'deletion_pending') }
      if (checked.reason === 'unavailable') {
        console.warn('consent: login check unavailable:', checked.detail)
        return { refusal: await errorPage(c, 'unavailable') }
      }
      return { refusal: await page(c, { kind: 'signin' }, 401) }
    }
    // 同意の画面は、ブラウザーのセッションの人だけ（API キーや OAuth の券では開けない）。
    if (checked.person.via !== 'session') return { refusal: await page(c, { kind: 'signin' }, 401) }
    // 規約などへの同意（TK-6）。まだ同意していない文（初めて・版が上がった）があれば、新しい許可を出さない。
    // 先に画面で同意してもらう（同意の画面は本体の殻の起動にある）。確かめられなければ閉じる側。
    const terms = termsOf()
    if (terms && checked.person.loginProvider !== 'access') {
      const checkedTerms = await pendingTerms(c, terms, checked.person.userId)
      if (!checkedTerms.ok) return { refusal: await errorPage(c, 'unavailable') }
      if (checkedTerms.pending.length > 0) return { refusal: await errorPage(c, 'terms_required') }
    }
    const limited = await allow(c.env.RL_AUTHORIZE, `authorize:${checked.person.userId}:${clientId}`)
    if (limited !== 'ok') return { refusal: await errorPage(c, limited === 'limited' ? 'rate_limited' : 'unavailable') }
    return { person: checked.person }
  }

  pages.get('/authorize', async (c) => {
    if (c.env.WRITE_FREEZE === '1') return errorPage(c, 'maintenance')
    const origin = publicOrigin(c.env)
    if (!origin) return errorPage(c, 'unavailable')
    const who = await signedIn(c, c.req.query('client_id') ?? '-')
    if (who.refusal) return who.refusal
    const person = who.person

    const api = (await makeIssuer(origin)).getOAuthApi(c.env)
    const { authorizationErrorRedirect } = await oauthLibrary()
    try {
      const request = await api.parseAuthRequest(c.req.raw)
      // PKCE（S256）は全クライアントに必須（ライブラリは S256 以外を断る。無いときは、ここで断る）。
      if (!request.codeChallenge || request.codeChallengeMethod !== 'S256') {
        return c.redirect(authorizationErrorRedirect(request, 'invalid_request', 'PKCE with S256 is required'), 302)
      }
      const details = await api.describeConsent(request)
      // 画面に出すのは、この配置が出せる言葉だけ（その並びの外は、POST で送られても断る）。何も頼まなければ、読む権限。
      const requested = details.scope.length === 0 ? [...DEFAULT_REQUESTED_SCOPES] : details.scope
      const shown = GRANTABLE_SCOPES.filter((s) => requested.includes(s))
      if (shown.length === 0) {
        return c.redirect(authorizationErrorRedirect(request, 'invalid_scope', 'No supported scope requested'), 302)
      }
      // 「離れている間も使う」（offline_access）を頼まないクライアントにも、更新の方式（refresh_token）を名乗って
      // いれば、画面で選べるようにする。ChatGPT は資源の説明（RFC 9728）の scopes_supported をそのまま頼み、
      // ライブラリはそこから offline_access を外す（資源の要件ではないため）。頼まれないと更新券が出ず、1時間で
      // 切れて、つなぎ直しになる。印は外せる（外せば、今までと同じ）。足すのは、扱える範囲を1つ以上頼んだときだけ
      // （何も頼まないクライアントは読む権限だけ、扱えない範囲だけなら、今までどおり断る）。
      if (details.scope.length > 0 && !shown.includes(SCOPE_OFFLINE) && (await refreshCapable(api, request.clientId))) {
        shown.push(SCOPE_OFFLINE)
      }
      // 読む権限は外せない（`/mcp` は、読む権限の無い券を通さない）。頼まれていなければ、足して見せる。
      if (!shown.includes(SCOPE_READ)) shown.unshift(SCOPE_READ)

      const orgId = await homeOrgOf(c, person.userId, person.loginProvider)
      const consent = await api.beginConsent(request)
      const browser = bindingCookie(consent.headers)
      if (!browser) throw new Error('consent page has no browser binding') // 断る側に倒す
      const at = now()
      const url = new URL(c.req.url)
      await ledgerFor(c.env).putConsent({
        handleHash: await sha256Hex(consent.handle),
        browserCookie: browser.name,
        browserValueHash: await sha256Hex(browser.value),
        userId: person.userId,
        loginProvider: person.loginProvider,
        orgId,
        clientId: request.clientId,
        shownScopes: shown,
        authorizeUrl: `${url.pathname}${url.search}`,
        now: at,
      })
      const view: ConsentView = {
        kind: 'consent',
        handle: consent.handle,
        client: {
          name: displayText(details.clientName) || displayText(details.clientId),
          domain: details.clientDomain ? displayText(details.clientDomain, 253) : null,
        },
        redirectHost: displayText(details.redirectHost, 253),
        redirectIsLoopback: details.redirectIsLoopback,
        scopes: shown,
        person: await personDisplay(c, person.userId),
        expiresAt: at + CONSENT_TTL_MS,
      }
      // 「許可する」「断る」の後の、クライアントの戻り先への転送を、ブラウザーが止めないように（直し J）。
      const formAction = formActionSourceFor(request.redirectUri)
      if (formAction) c.set('oauth.formAction', formAction)
      return page(c, view, 200, consent.headers)
    } catch (error) {
      return refusalFor(c, error)
    }
  })

  pages.post('/authorize', async (c) => {
    const origin = publicOrigin(c.env)
    if (!origin) return errorPage(c, 'unavailable')
    const who = await signedIn(c, '-')
    if (who.refusal) return who.refusal
    const person = who.person

    let form: FormData
    try {
      form = await c.req.raw.clone().formData()
    } catch {
      return errorPage(c, 'expired')
    }
    const handle = form.get('handle')
    if (typeof handle !== 'string' || handle.length === 0 || handle.length > 200) return errorPage(c, 'expired')

    const book = ledgerFor(c.env)
    const api = (await makeIssuer(origin)).getOAuthApi(c.env)
    try {
      const handleHash = await sha256Hex(handle)
      const cookieName = await book.consentCookieName(handleHash)
      const cookieValue = cookieName ? getCookie(c, cookieName) : undefined
      // 1つの文で、ブラウザーを照らして、記録を使い切る。この Cookie の無い要求は、何も消さない。
      const shown = cookieName && cookieValue ? await book.takeConsent(handleHash, await sha256Hex(cookieValue)) : null
      if (!shown || shown.expiresAt < now()) return errorPage(c, 'expired')

      // 結びつき: ログインの方式＋利用者＋組織。違えば、何も許可せず、今の人に画面を出し直す。
      const orgId = await homeOrgOf(c, person.userId, person.loginProvider)
      if (shown.userId !== person.userId || shown.loginProvider !== person.loginProvider || shown.orgId !== orgId) {
        return new Response(null, {
          status: 303,
          headers: { Location: shown.authorizeUrl, 'Cache-Control': 'no-store' },
        })
      }

      if (form.get('decision') !== 'approve') {
        const denied = await api.denyConsent(c.req.raw, handle)
        return new Response(null, { status: 302, headers: denied.headers })
      }
      const ticked = [...new Set(form.getAll('scope').map(String))]
      if (!ticked.every((s): s is OAuthScope => isOAuthScope(s) && shown.shownScopes.includes(s))) {
        return errorPage(c, 'scope_not_shown')
      }
      // 読む権限は外せない（画面にも、外せないと書いてある）。
      const approvedScopes = shown.shownScopes.filter((s) => s === SCOPE_READ || ticked.includes(s))

      const approved = await api.approveConsent(c.req.raw, handle, { scope: approvedScopes })
      // ライブラリの記録（KV）の依頼が、画面を出したクライアントと同じであること。
      if (approved.request.clientId !== shown.clientId) return errorPage(c, 'expired')
      const client = await api.lookupClient(approved.request.clientId)
      const { redirectTo } = await api.completeAuthorization({
        request: approved.request, // フォームではなく、保存してあった依頼
        userId: person.userId,
        metadata: { loginProvider: person.loginProvider },
        scope: approvedScopes,
        props: { userId: person.userId },
        // 古い許可は、D1 の取引で止めてから、その ID だけを KV から消す（下）。
        revokeExistingGrants: false,
      })
      const code = new URL(redirectTo).searchParams.get('code') ?? ''
      const grantId = grantIdOfIssued(code)
      if (!grantId) throw new Error('unexpected authorization code format')
      // 許可、そのコード、置き換える古い許可の終わりを、1つの取引で。失敗したら転送しない（KV にだけある
      // コードは、台帳が知らないので、交換できない）。
      const { replacedGrantIds } = await book.recordGrant({
        grantId,
        userId: person.userId,
        orgId: null,
        clientId: approved.request.clientId,
        clientName: client?.clientName ? displayText(client.clientName) : null,
        scopes: approvedScopes,
        resource: resourceOf(origin),
        redirectUri: approved.request.redirectUri,
        codeHash: await sha256Hex(code),
        now: now(),
      })
      await forgetGrantsInKv(c.env, origin, replacedGrantIds, person.userId)
      const headers = new Headers(approved.headers)
      headers.set('Location', redirectTo)
      return new Response(null, { status: 302, headers })
    } catch (error) {
      return refusalFor(c, error)
    }
  })

  return pages
}

/** ライブラリの断り・保存の失敗を、画面の答えにする。転送してよい断り（送り先を確かめ済み）だけ転送する。 */
async function refusalFor(c: Context<AppEnv>, error: unknown): Promise<Response> {
  const { AuthorizationError, CimdFetchError } = await oauthLibrary()
  if (error instanceof AuthorizationError && error.redirectTo) return c.redirect(error.redirectTo, 302)
  if (error instanceof AuthorizationError || error instanceof CimdFetchError) return errorPage(c, 'invalid_request')
  console.warn('consent failed:', error instanceof Error ? error.name : typeof error)
  return errorPage(c, 'unavailable')
}

/** 本体が使う、人が開く道。 */
export const oauthPages = createOAuthPages()
